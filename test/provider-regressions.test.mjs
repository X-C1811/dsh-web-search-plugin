import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { REST_PROVIDERS } from "../lib/providers.js";
import { SUPPLIER_CONFIG_ALIASES, resolveSupplierConfig } from "../lib/config.js";

const root = new URL("../", import.meta.url);

test("prefixed fields preserve legacy values and respect explicit empty/false overrides", () => {
	const old = { apiKey: "old-key", baseURL: "https://old.test", includeAnswer: true, country: "us", maxTokens: 100 };
	const legacy = resolveSupplierConfig(old);
	assert.equal(legacy.tavilyApiKey, "old-key");
	assert.equal(legacy.tavilyBaseURL, "https://old.test");
	assert.equal(legacy.deepseekMaxTokens, 100);
	assert.equal(legacy.braveCountry, "us");
	assert.equal(legacy.scavioCountry, "us");
	const current = resolveSupplierConfig({ ...old, tavilyApiKey: "", tavilyIncludeAnswer: false, braveCountry: "gb", scavioCountry: "cn" });
	assert.equal(current.tavilyApiKey, "");
	assert.equal(current.tavilyIncludeAnswer, false);
	assert.equal(current.braveCountry, "gb");
	assert.equal(current.scavioCountry, "cn");
});

async function loadModule(file, fetchImpl, environment = {}, now = () => Date.now(), extraMocks = {}, processEnvironment = {}, globals = {}) {
	class WebError extends Error {
		constructor(message, code, options) { super(message, options); this.code = code; }
	}
	const context = vm.createContext({
		URL,
		URLSearchParams,
		AbortSignal,
		TextDecoderStream,
		fetch: fetchImpl,
		Date: class extends Date { static now() { return now(); } },
		process: { env: processEnvironment },
		setTimeout: () => 1,
		...globals
	});
	const shared = {
		apiKeyReady: async (options) => (options.apiKey?.length ?? 0) > 0 || await options.apiKeyReady?.() === true,
		MAX_RESULTS_CAP: 20,
		USER_AGENT: "test",
		abortable: (operation, signal) => signal === undefined ? operation : new Promise((resolve, reject) => {
			if (signal.aborted) return reject(new WebError("Search aborted", "WEB_ABORTED"));
			const onAbort = () => reject(new WebError("Search aborted", "WEB_ABORTED"));
			signal.addEventListener("abort", onAbort, { once: true });
			operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
		}),
		isAbortError: () => false,
		isPositiveInteger: (value) => Number.isInteger(value) && value > 0,
		resolveApiKey: async (options) => options.apiKey,
		resolveSecret: () => ({}),
		searchAborted: () => new WebError("Search aborted", "WEB_ABORTED"),
		throwIfSearchAborted: (signal) => { if (signal?.aborted) throw new WebError("Search aborted", "WEB_ABORTED"); }
	};
	const mocks = {
		"@deepseek-ai/dsh-credentials": { credentialRef: (name) => name },
		"./config.js": { SUPPLIER_CONFIG_ALIASES, resolveSupplierConfig },
		"./parallel.js": { ParallelSearchProvider: class {} },
		"@deepseek-ai/dsh-web": { WebError },
		"@deepseek-ai/dsh-launch-environment": { launchEnvironmentOf: () => ({ get: (key) => environment[key] === undefined ? undefined : { value: environment[key] } }) },
		"undici": { ProxyAgent: class ProxyAgent {} },
		"node:os": { homedir: () => "/tmp" },
		"node:crypto": { createHash },
		"node:path": { dirname: () => "/tmp", join: (...parts) => parts.join("/") },
		"node:fs/promises": { mkdir: async () => {}, readFile: async () => "{}", writeFile: async () => {} },
		"./usage.js": { parseTavilySearchCredits: () => null },
		"./shared.js": shared,
		...extraMocks,
		"./shared.js": { ...shared, ...extraMocks["./shared.js"] }
	};
	const module = new vm.SourceTextModule(readFileSync(new URL(file, root), "utf8"), { context });
	await module.link(async (specifier) => {
		const exports = mocks[specifier];
		assert.ok(exports, `unexpected import ${specifier}`);
		return new vm.SyntheticModule(Object.keys(exports), function () {
			for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
		}, { context });
	});
	await module.evaluate();
	return module.namespace;
}

/**
 * Fake Parallel MCP endpoint over Streamable HTTP. Each handler may return
 * undefined to fall back to the stock lifecycle reply.
 */
function mcpServer({ initialize, notification, call, sessionId } = {}) {
	const requests = [];
	const fetchImpl = async (url, init) => {
		const message = JSON.parse(init.body);
		requests.push({ url, init, message, headers: new Headers(init.headers) });
		if (message.method === "initialize") {
			return initialize?.(message) ?? Response.json({
				jsonrpc: "2.0",
				id: message.id,
				result: { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "parallel-mcp", version: "1.0.0" } }
			}, sessionId === undefined ? undefined : { headers: { "mcp-session-id": sessionId } });
		}
		if (message.method === "notifications/initialized") return notification?.(message) ?? new Response(null, { status: 202 });
		return call?.(message) ?? Response.json({ jsonrpc: "2.0", id: message.id, result: { structuredContent: { results: [] } } });
	};
	return { requests, fetch: fetchImpl, methods: () => requests.map(({ message }) => message.method) };
}

/** Event-stream response whose chunks arrive exactly as listed. */
function eventStream(chunks) {
	const encoder = new TextEncoder();
	const stream = new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		}
	});
	return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

const LIFECYCLE = ["initialize", "notifications/initialized", "tools/call"];

test("Parallel sends one anonymous, attributed MCP tool call and caps deduplicated sources", async () => {
	const results = [
		{ url: "https://source.test/1", title: "One", excerpts: ["first", null, "second"], publish_date: "2026-10-01" },
		{ url: "https://source.test/1" },
		{ url: "file:///tmp/local" },
		{ url: "https://source.test/2", excerpts: ["third"] },
		{ url: "https://source.test/3" }
	];
	const server = mcpServer({ call: (message) => Response.json({ jsonrpc: "2.0", id: message.id, result: { structuredContent: { results } } }) });
	const { ParallelSearchProvider } = await loadModule("lib/parallel.js", server.fetch, {}, () => Date.now(), {}, { PARALLEL_API_KEY: "ignored-fixture-key" });
	let limit = 2;
	const provider = new ParallelSearchProvider(() => limit);
	assert.equal(provider.available(), true);
	assert.equal(await provider.ready(), true);
	assert.equal(server.requests.length, 0);
	const result = await provider.search({ query: "public documentation", maxResults: 10, llmProvider: "deepseek-account" });
	assert.deepEqual(server.methods(), LIFECYCLE);
	const { url, init, message, headers } = server.requests[2];
	assert.equal(url, "https://mcp.parallel.ai/mcp");
	assert.equal(init.method, "POST");
	assert.equal(init.redirect, "error");
	assert.deepEqual([...headers], [
		["accept", "application/json, text/event-stream"],
		["content-type", "application/json"],
		["mcp-protocol-version", "2025-11-25"],
		["user-agent", "dsh-web-search-plugin (+https://github.com/X-C1811/dsh-web-search-plugin)"]
	]);
	assert.equal(message.params.name, "web_search");
	assert.deepEqual(Object.keys(message.params.arguments).sort(), ["objective", "search_queries"]);
	assert.deepEqual(message.params.arguments.search_queries, ["public documentation"]);
	assert.deepEqual(JSON.parse(JSON.stringify(result)), {
		sources: [
			{ url: "https://source.test/1", title: "One", snippet: "first\n\nsecond", publishedAt: "2026-10-01" },
			{ url: "https://source.test/2", snippet: "third" }
		],
		truncated: true
	});
	limit = 4;
	assert.equal((await provider.search({ query: "public documentation", maxResults: 1 })).sources.length, 1);
	assert.equal((await provider.search({ query: "public documentation" })).truncated, false);
});

test("Parallel completes the MCP initialize lifecycle and carries the negotiated session", async () => {
	const negotiated = mcpServer({
		sessionId: "session-42",
		initialize: (message) => Response.json(
			{ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2026-07-28", capabilities: {} } },
			{ headers: { "mcp-session-id": "session-42" } }
		),
		call: (message) => Response.json({ jsonrpc: "2.0", id: message.id, result: { structuredContent: { results: [{ url: "https://source.test/" }] } } })
	});
	const { ParallelSearchProvider } = await loadModule("lib/parallel.js", negotiated.fetch);
	assert.equal((await new ParallelSearchProvider(() => 8).search({ query: "public documentation" })).sources.length, 1);
	assert.deepEqual(negotiated.methods(), LIFECYCLE);
	const [handshake, acknowledgement, call] = negotiated.requests;
	assert.equal(handshake.message.id, 1);
	assert.deepEqual(handshake.message.params, {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "dsh-web-search-plugin", version: "0.8.1-rc.2" }
	});
	assert.equal(handshake.headers.get("accept"), "application/json, text/event-stream");
	assert.equal(handshake.headers.get("mcp-protocol-version"), null);
	assert.equal(handshake.headers.get("mcp-session-id"), null);
	assert.equal(handshake.headers.get("authorization"), null);
	assert.equal(Object.hasOwn(acknowledgement.message, "id"), false, "a notification carries no id");
	assert.equal(Object.hasOwn(acknowledgement.message, "params"), false);
	for (const request of [acknowledgement, call]) {
		assert.equal(request.headers.get("mcp-protocol-version"), "2026-07-28");
		assert.equal(request.headers.get("mcp-session-id"), "session-42");
	}
	assert.equal(call.message.id, 2);

	// Without a negotiated version or session the client keeps its own version
	// and sends no session header.
	const bare = mcpServer({ initialize: (message) => Response.json({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } }) });
	const { ParallelSearchProvider: BareClient } = await loadModule("lib/parallel.js", bare.fetch);
	await new BareClient(() => 8).search({ query: "public documentation" });
	assert.deepEqual(bare.methods(), LIFECYCLE);
	for (const request of bare.requests.slice(1)) {
		assert.equal(request.headers.get("mcp-protocol-version"), "2025-11-25");
		assert.equal(request.headers.get("mcp-session-id"), null);
	}
});

test("Parallel reports a refused handshake and never reaches the tool call", async () => {
	const refusals = [
		[{ initialize: () => new Response("unavailable", { status: 503 }) }, /HTTP 503/],
		[{ initialize: (message) => Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32600, message: "unsupported" } }) }, /rejected the MCP handshake/],
		[{ initialize: () => Response.json({ jsonrpc: "2.0", id: 99, result: {} }) }, /invalid MCP handshake/],
		[{ initialize: () => new Response("not JSON") }, /invalid JSON/],
		[{ notification: () => new Response(null, { status: 429 }) }, /free rate limit/],
		[{ notification: () => new Response(null, { status: 201 }) }, /did not accept the MCP handshake \(HTTP 201\)/]
	];
	for (const [refusal, message] of refusals) {
		const server = mcpServer({ call: () => assert.fail("the tool was called before the handshake completed"), ...refusal });
		const { ParallelSearchProvider } = await loadModule("lib/parallel.js", server.fetch);
		await assert.rejects(new ParallelSearchProvider(() => 8).search({ query: "public documentation" }), { code: "WEB_PROVIDER_ERROR", message });
		assert.equal(server.methods().includes("tools/call"), false);
	}
});

test("Parallel reads a multiline SSE reply after notifications and releases the open stream", async () => {
	const reply = JSON.stringify({ jsonrpc: "2.0", id: 2, result: {
		content: [{ type: "text", text: JSON.stringify({ results: [{ url: "https://source.test/" }] }) }]
	} }, null, 2);
	const frames = ': keepalive\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\r\n\r\n'
		+ 'data: {"jsonrpc":"2.0","id":7,"result":{}}\r\n\r\n'
		+ reply.split("\n").map(line => `data: ${line}\r\n`).join("") + "\r\n";
	let cancelled = false;
	const server = mcpServer({ call: () => {
		const bytes = new TextEncoder().encode(frames);
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(bytes.slice(0, 17));
				controller.enqueue(bytes.slice(17, -1));
				controller.enqueue(bytes.slice(-1));
			},
			cancel() { cancelled = true; }
		});
		return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
	} });
	const { ParallelSearchProvider } = await loadModule("lib/parallel.js", server.fetch);
	const provider = new ParallelSearchProvider(() => 8);
	const result = await provider.search({ query: "public documentation" });
	assert.equal(result.sources[0].url, "https://source.test/");
	assert.equal(cancelled, true);
});

test("Parallel dispatches SSE events on every line ending, including ones split across chunks", async () => {
	const reply = JSON.stringify({ jsonrpc: "2.0", id: 2, result: { structuredContent: { results: [{ url: "https://sse.test/" }] } } });
	const layouts = {
		"LF then CR": [`data: ${reply}\n\r`],
		"CR then CR": [`data: ${reply}\r\r`],
		"CRLF then CR": [`data: ${reply}\r\n\r`],
		"CR ending a chunk completed by LF": [`data: ${reply}\r`, "\n\r\n"],
		"CR ending a chunk followed by CR": [`: keepalive\r\r\ndata: ${reply}\r`, "\rignored trailing bytes"],
		"data split across chunks": [`data: ${reply.slice(0, 20)}`, `${reply.slice(20)}\n\n`]
	};
	for (const [layout, chunks] of Object.entries(layouts)) {
		const server = mcpServer({ call: () => eventStream(chunks) });
		const { ParallelSearchProvider } = await loadModule("lib/parallel.js", server.fetch);
		const result = await new ParallelSearchProvider(() => 8).search({ query: "public documentation" });
		assert.equal(result.sources[0]?.url, "https://sse.test/", layout);
	}
});

test("Parallel surfaces HTTP, RPC, tool and malformed replies without retry or failover", async () => {
	const replies = [
		[() => new Response("unavailable", { status: 503 }), /HTTP 503/],
		[(message) => Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "invalid params" } }), /rejected/],
		[(message) => Response.json({ jsonrpc: "2.0", id: message.id, result: { isError: true } }), /rejected/],
		[() => Response.json({ jsonrpc: "2.0", id: 9, result: {} }), /invalid MCP reply/],
		[(message) => Response.json({ jsonrpc: "2.0", id: message.id, result: {} }), /invalid results/],
		[() => new Response("not JSON"), /invalid JSON/],
		[() => eventStream(['data: {"jsonrpc":"2.0","id":2,"result":{}}']), /invalid MCP reply/]
	];
	for (const [call, message] of replies) {
		const server = mcpServer({ call });
		const { ParallelSearchProvider } = await loadModule("lib/parallel.js", server.fetch);
		await assert.rejects(new ParallelSearchProvider(() => 8).search({ query: "public documentation" }), { code: "WEB_PROVIDER_ERROR", message });
		assert.deepEqual(server.methods(), LIFECYCLE);
	}
});

test("Parallel honors Retry-After seconds and HTTP dates without automatic retries", async () => {
	let now = Date.UTC(2026, 11, 17);
	const later = new Date(now + 5_000).toUTCString();
	const refusals = [
		() => new Response(null, { status: 429, headers: { "retry-after": "2" } }),
		() => new Response(null, { status: 503, headers: { "retry-after": later } })
	];
	const server = mcpServer({ initialize: () => refusals.shift()?.() });
	const { ParallelSearchProvider } = await loadModule("lib/parallel.js", server.fetch, {}, () => now);
	const provider = new ParallelSearchProvider(() => 8);
	const request = { query: "public documentation" };
	const handshakes = () => server.methods().filter((method) => method === "initialize").length;
	await assert.rejects(provider.search(request), { code: "WEB_PROVIDER_ERROR", message: /free rate limit.*2s/ });
	await assert.rejects(provider.search(request), { code: "WEB_PROVIDER_ERROR", message: /Try again in 2s/ });
	assert.equal(handshakes(), 1);
	now += 2_000;
	await assert.rejects(provider.search(request), { code: "WEB_PROVIDER_ERROR", message: /HTTP 503.*3s/ });
	await assert.rejects(provider.search(request), { code: "WEB_PROVIDER_ERROR", message: /Try again in 3s/ });
	assert.equal(handshakes(), 2);
	now += 3_000;
	assert.equal((await provider.search(request)).sources.length, 0);
	assert.deepEqual(server.methods().slice(2), LIFECYCLE);
});

test("Parallel cancellation and timeout cover the body as well as dispatch", async () => {
	const caller = new AbortController();
	const timeout = new AbortController();
	let calls = 0;
	const { ParallelSearchProvider } = await loadModule("lib/parallel.js", async (_url, { signal }) => {
		calls++;
		return new Response(new ReadableStream({
			start(controller) {
				signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
			}
		}));
	}, {}, () => Date.now(), {}, {}, {
		AbortSignal: {
			any: AbortSignal.any,
			timeout(ms) {
				assert.equal(ms, 25_000);
				return timeout.signal;
			}
		}
	});
	const provider = new ParallelSearchProvider(() => 8);
	const request = { query: "public documentation" };
	const pending = provider.search(request, caller.signal);
	await new Promise(setImmediate);
	caller.abort();
	await assert.rejects(pending, { code: "WEB_ABORTED" });
	await assert.rejects(provider.search(request, caller.signal), { code: "WEB_ABORTED" });
	assert.equal(calls, 1);
	const stalled = provider.search(request);
	await new Promise(setImmediate);
	timeout.abort(new DOMException("expired", "TimeoutError"));
	await assert.rejects(stalled, { code: "WEB_PROVIDER_ERROR", message: /timed out/ });
});

test("an inactive engine's invalid credential reference cannot break the selected engine", async () => {
	const field = { default() { return this; }, volatile() { return this; }, role() { return this; }, step() { return this; }, min() { return this; }, max() { return this; } };
	const schema = { object: () => ({}), string: () => field, number: () => field, boolean: () => field };
	const unused = () => { throw new Error("inactive engine was resolved"); };
	const { apply } = await loadModule("lib/index.js", () => {}, {}, () => Date.now(), {
		"@deepseek-ai/schemastery": { default: schema },
		"./tavily.js": { TAVILY_DEFAULT_API_KEY_ENV: "TAVILY_API_KEY", TAVILY_DEFAULT_BASE_URL: "https://tavily.test", TavilySearchProvider: class {}, resolveTavilyOptions: unused },
		"./brave.js": { BRAVE_DEFAULT_API_KEY_ENV: "BRAVE_API_KEY", BRAVE_DEFAULT_BASE_URL: "https://brave.test", BraveSearchProvider: class {}, resolveBraveOptions: unused },
		"./deepseek.js": { DEEPSEEK_DEFAULT_API_KEY_ENV: "DEEPSEEK_API_KEY", DEEPSEEK_DEFAULT_BASE_URL: "https://deepseek.test", DeepSeekSearchProvider: class { available() { return true; } ready(route) { return route === "deepseek-account"; } }, resolveDeepseekOptions: () => ({}) },
		"./usage.js": { TAVILY_USAGE_POLL_MS: 600_000, UsageTracker: class {} },
		"./rest.js": { RestSearchProvider: class {}, resolveRestProvider: unused },
		"./providers.js": { BUILTIN_REST_IDS: ["tavily", "serper"], REST_PROVIDERS: [], findProvider: unused }
	});
	const values = { provider: "deepseek-official", serperApiKeyEnv: "BAD-KEY" };
	const config = new Proxy({}, { get: (_target, fieldName) => ({ get: () => values[fieldName] }) });
	let selected;
	apply({ effect: () => {}, inject: () => {}, web: { registerSearchProvider: (provider) => { selected = provider; } } }, config);
	assert.equal(selected.available(), true);
	assert.equal(await selected.ready("deepseek-account"), true);
	assert.equal(await selected.ready("other"), false);
});

test("supplier option resolvers prefer prefixed fields over legacy configuration", async () => {
	const secretMock = { resolveSecret: (_ctx, source) => ({ apiKey: source.literal, apiKeyEnv: source.envName }) };
	const extra = { "./shared.js": secretMock };
	const ctx = { get: () => undefined };
	const { resolveTavilyOptions } = await loadModule("lib/tavily.js", () => {}, { TAVILY_BASE_URL: "https://env.test" }, undefined, extra);
	const tavily = resolveTavilyOptions(ctx, { apiKey: "old", tavilyApiKey: "", baseURL: "https://old.test", tavilyBaseURL: "", mode: "keyless", tavilyMode: "keyed", tavilyIncludeAnswer: false, includeAnswer: true });
	assert.equal(tavily.apiKey, "");
	assert.equal(tavily.baseURL, "https://env.test");
	assert.equal(tavily.mode, "keyed");
	assert.equal(tavily.includeAnswer, false);
	const { resolveDeepseekOptions } = await loadModule("lib/deepseek.js", () => {}, {}, undefined, extra);
	const deepseek = resolveDeepseekOptions(ctx, { model: "old", deepseekModel: "new", apiVersion: "old-version", deepseekApiVersion: "new-version", maxTokens: 100, deepseekMaxTokens: 200, maxUses: 1, deepseekMaxUses: 2 });
	assert.equal(deepseek.model, "new");
	assert.equal(deepseek.apiVersion, "new-version");
	assert.equal(deepseek.maxTokens, 200);
	assert.equal(deepseek.maxUses, 2);
	const { resolveBraveOptions } = await loadModule("lib/brave.js", () => {}, {}, undefined, extra);
	const brave = resolveBraveOptions(ctx, { country: "us", braveCountry: "cn", searchLang: "en", braveSearchLang: "zh-hans", proxy: "http://old.test", braveProxy: "" });
	assert.equal(brave.country, "cn");
	assert.equal(brave.searchLang, "zh-hans");
	assert.equal(brave.proxy, "");
});

test("Host dispatch uses isolated prefixed Brave and Scavio settings", async () => {
	const schemaField = { default() { return this; }, volatile() { return this; }, role() { return this; }, step() { return this; }, min() { return this; }, max() { return this; } };
	const schema = { object: () => ({}), string: () => schemaField, number: () => schemaField, boolean: () => schemaField };
	const providers = await loadModule("lib/providers.js", () => {});
	const { resolveRestProvider } = await loadModule("lib/rest.js", () => {});
	const { apply } = await loadModule("lib/index.js", () => {}, {}, undefined, {
		"@deepseek-ai/schemastery": { default: schema },
		"./tavily.js": { TAVILY_DEFAULT_API_KEY_ENV: "TAVILY_API_KEY", TAVILY_DEFAULT_BASE_URL: "https://api.tavily.com", TavilySearchProvider: class {}, resolveTavilyOptions: () => ({}) },
		"./brave.js": { BRAVE_DEFAULT_API_KEY_ENV: "BRAVE_API_KEY", BRAVE_DEFAULT_BASE_URL: "https://brave.test", BraveSearchProvider: class {}, resolveBraveOptions: () => ({}) },
		"./deepseek.js": { DEEPSEEK_DEFAULT_API_KEY_ENV: "DEEPSEEK_API_KEY", DEEPSEEK_DEFAULT_BASE_URL: "https://deepseek.test", DeepSeekSearchProvider: class {}, resolveDeepseekOptions: () => ({}) },
		"./usage.js": { TAVILY_USAGE_POLL_MS: 600_000, UsageTracker: class {} },
		"./rest.js": { resolveRestProvider, RestSearchProvider: class { constructor(_id, resolve) { this.resolve = resolve; } search() { return this.resolve(); } } },
		"./providers.js": { BUILTIN_REST_IDS: ["brave", "scavio"], REST_PROVIDERS: providers.REST_PROVIDERS, findProvider: providers.findProvider }
	});
	const values = { provider: "brave", country: "us", searchLang: "en", braveCountry: "gb", braveSearchLang: "en-gb", scavioCountry: "cn", scavioSearchLang: "zh-CN" };
	const config = new Proxy({}, { get: (_target, field) => ({ get: () => values[field] }) });
	let selected;
	apply({ effect: () => {}, inject: () => {}, web: { registerSearchProvider: (provider) => { selected = provider; } } }, config);
	const brave = await selected.search({ query: "test" });
	assert.equal(brave.settings.country, "gb");
	assert.equal(brave.settings.searchLang, "en-gb");
	values.provider = "scavio";
	const scavio = await selected.search({ query: "test" });
	assert.equal(scavio.settings.country, "cn");
	assert.equal(scavio.settings.searchLang, "zh-CN");
	delete values.scavioCountry;
	assert.equal((await selected.search({ query: "test" })).settings.country, "us");
});

test("Firecrawl sends array sources and caps an overlong response", async () => {
	let requestBody;
	const { RestSearchProvider } = await loadModule("lib/rest.js", async (_url, init) => {
		requestBody = JSON.parse(init.body);
		return {
			ok: true,
			headers: new Headers(),
			json: async () => ({ data: { web: [
				{ url: "https://a.test" },
				{ url: "https://b.test" },
				{ url: "https://c.test" }
			] } })
		};
	});
	const { REST_PROVIDERS } = await loadModule("lib/providers.js", () => {});
	const row = REST_PROVIDERS.find(({ id }) => id === "firecrawl");
	const provider = new RestSearchProvider("firecrawl", () => ({
		...row,
		apiKey: "test-key",
		maxResults: 2
	}));
	const result = await provider.search({ query: "test" });
	assert.deepEqual(Array.from(requestBody.sources), ["web"]);
	assert.equal(requestBody.limit, 2);
	assert.equal(result.sources.length, 2);
	assert.equal(result.truncated, true);
});

test("empty countParam does not add a count field", async () => {
	let requestBody;
	const { RestSearchProvider } = await loadModule("lib/rest.js", async (_url, init) => {
		requestBody = JSON.parse(init.body);
		return { ok: true, headers: new Headers(), json: async () => ({ organic: [] }) };
	});
	const { REST_PROVIDERS } = await loadModule("lib/providers.js", () => {});
	const row = REST_PROVIDERS.find(({ id }) => id === "scavio");
	const provider = new RestSearchProvider("scavio", () => ({ ...row, apiKey: "test-key", maxResults: 2 }));
	await provider.search({ query: "test" });
	assert.equal(Object.hasOwn(requestBody, "max_results"), false);
});

test("Exa sends documented request fields and honors the configured result cap", async () => {
	let requestBody;
	const { RestSearchProvider } = await loadModule("lib/rest.js", async (_url, init) => {
		requestBody = JSON.parse(init.body);
		return { ok: true, headers: new Headers(), json: async () => ({ results: [
			{ url: "https://a.test", highlights: ["First"] },
			{ url: "https://b.test", highlights: ["Second"] },
			{ url: "https://c.test", highlights: ["Third"] }
		] }) };
	});
	const { REST_PROVIDERS } = await loadModule("lib/providers.js", () => {});
	const row = REST_PROVIDERS.find(({ id }) => id === "exa");
	const provider = new RestSearchProvider("exa", () => ({ ...row, apiKey: "test-key", maxResults: 2 }));
	const result = await provider.search({ query: "test", maxResults: 8 });
	assert.equal(requestBody.numResults, 2);
	assert.deepEqual(requestBody.contents, { highlights: true });
	assert.equal(Object.hasOwn(requestBody, "num_results"), false);
	assert.equal(result.sources.length, 2);
	assert.equal(result.truncated, true);
});

test("SearXNG omits an unsupported count parameter and caps locally", async () => {
	let endpoint;
	const { RestSearchProvider } = await loadModule("lib/rest.js", async (url) => {
		endpoint = new URL(url);
		return { ok: true, headers: new Headers(), json: async () => ({ results: [
			{ url: "https://a.test" }, { url: "https://b.test" }
		] }) };
	});
	const { REST_PROVIDERS } = await loadModule("lib/providers.js", () => {});
	const row = REST_PROVIDERS.find(({ id }) => id === "searxng");
	const provider = new RestSearchProvider("searxng", () => ({ ...row, maxResults: 1 }));
	const result = await provider.search({ query: "test", maxResults: 8 });
	assert.equal(endpoint.searchParams.get("format"), "json");
	assert.equal(endpoint.searchParams.has("count"), false);
	assert.equal(result.sources.length, 1);
	assert.equal(result.truncated, true);
});

test("DeepSeek honors configured maxResults", async () => {
	const { DeepSeekSearchProvider } = await loadModule("lib/deepseek.js", async () => ({
		ok: true,
		json: async () => ({ content: [{
			type: "web_search_tool_result",
			content: [
				{ type: "web_search_result", url: "https://a.test" },
				{ type: "web_search_result", url: "https://b.test" }
			]
		}] })
	}));
	const provider = new DeepSeekSearchProvider(() => ({
		apiKey: "test-key",
		baseURL: "https://example.test/anthropic/v1",
		model: "test-model",
		apiVersion: "2023-06-01",
		maxTokens: 100,
		maxUses: 1,
		maxResults: 1
	}));
	const result = await provider.search({ query: "test", maxResults: 8 });
	assert.equal(result.sources.length, 1);
	assert.equal(result.truncated, true);
});

test("blank endpoint configuration uses launch environment before the built-in URL", async () => {
	const environment = { TAVILY_BASE_URL: "https://tavily.test", DEEPSEEK_SEARCH_BASE_URL: "https://deepseek.test" };
	const { resolveTavilyOptions } = await loadModule("lib/tavily.js", () => {}, environment);
	const { resolveDeepseekOptions } = await loadModule("lib/deepseek.js", () => {}, environment);
	const ctx = { get: () => undefined };
	assert.equal(resolveTavilyOptions(ctx, { baseURL: "" }).baseURL, environment.TAVILY_BASE_URL);
	assert.equal(resolveDeepseekOptions(ctx, { deepseekBaseURL: "" }).baseURL, environment.DEEPSEEK_SEARCH_BASE_URL);
	assert.equal(resolveTavilyOptions(ctx, { baseURL: "https://custom.test" }).baseURL, "https://custom.test");
});

test("DeepSeek account token preflight maps failures and responds to cancellation", async () => {
	let dispatched = false;
	const { DeepSeekSearchProvider } = await loadModule("lib/deepseek.js", async () => { dispatched = true; });
	const base = { baseURL: "https://example.test", apiKey: "test-key" };
	const failed = new DeepSeekSearchProvider(() => ({ ...base, resolveAccountToken: async () => { throw new Error("token unavailable"); } }));
	await assert.rejects(failed.search({ query: "test" }), (error) => error.code === "WEB_PROVIDER_ERROR");
	const controller = new AbortController();
	const pending = new DeepSeekSearchProvider(() => ({ ...base, resolveAccountToken: () => new Promise(() => {}) }));
	const search = pending.search({ query: "test" }, controller.signal);
	controller.abort();
	await assert.rejects(search, (error) => error.code === "WEB_ABORTED");
	assert.equal(dispatched, false);
});

test("a search resolves the account token with the route the request serves", async () => {
	const { DeepSeekSearchProvider } = await loadModule("lib/deepseek.js", async () => ({
		ok: true,
		json: async () => ({ content: [{ type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://route.test" }] }] })
	}));
	const routes = [];
	const provider = new DeepSeekSearchProvider(() => ({
		apiKey: "test-key",
		baseURL: "https://example.test",
		resolveAccountToken: async (_endpoint, llmProvider) => {
			routes.push(llmProvider);
			return llmProvider === "deepseek-account" ? "account-token" : undefined;
		}
	}));
	await provider.search({ query: "test", llmProvider: "deepseek-account" });
	await provider.search({ query: "test" });
	assert.deepEqual(routes, ["deepseek-account", undefined]);
});

test("a result item's own snippet wins over its citation excerpt", async () => {
	const { DeepSeekSearchProvider } = await loadModule("lib/deepseek.js", async () => ({
		ok: true,
		json: async () => ({
			content: [
				{ type: "web_search_tool_result", content: [
					{ type: "web_search_result", url: "https://own.test", title: "Own", snippet: "Item excerpt" },
					{ type: "web_search_result", url: "https://cited.test", title: "Cited" }
				] },
				{ type: "text", text: "body", citations: [
					{ url: "https://own.test", cited_text: "Ignored excerpt" },
					{ url: "https://cited.test", cited_text: "Citation excerpt" }
				] }
			]
		})
	}));
	const provider = new DeepSeekSearchProvider(() => ({ apiKey: "test-key", baseURL: "https://example.test", maxResults: 8 }));
	const result = await provider.search({ query: "test" });
	assert.equal(result.sources.find((source) => source.url === "https://own.test").snippet, "Item excerpt");
	assert.equal(result.sources.find((source) => source.url === "https://cited.test").snippet, "Citation excerpt");
});

test("manual Tavily refresh is limited to one upstream request per ten seconds", async () => {
	let requests = 0;
	let now = 100_000;
	const { UsageTracker } = await loadModule("lib/usage.js", async () => {
		requests++;
		return { ok: true, json: async () => ({ account: { current_plan: "free", plan_limit: 100, plan_usage: 2 } }) };
	}, {}, () => now);
	const usage = new UsageTracker({ getTavilyOptions: () => ({ mode: "keyed", baseURL: "https://tavily.test", apiKey: "test-key" }) });
	await usage.refreshTavily(undefined, true);
	await usage.refreshTavily(undefined, true);
	assert.equal(requests, 1);
	now += 9_999;
	await usage.refreshTavily(undefined, true);
	assert.equal(requests, 1);
	now += 1;
	await usage.refreshTavily(undefined, true);
	assert.equal(requests, 2);
});

test("Tavily account changes replace prior usage and bypass the prior manual interval", async () => {
	let now = 100_000;
	let key = "first-key";
	const requests = [];
	const { UsageTracker } = await loadModule("lib/usage.js", async (_url, init) => {
		requests.push(init.headers.authorization);
		const used = init.headers.authorization === "Bearer first-key" ? 40 : 3;
		return { ok: true, json: async () => ({ account: { current_plan: "free", plan_limit: 100, plan_usage: used } }) };
	}, {}, () => now);
	const usage = new UsageTracker({ getTavilyOptions: () => ({ mode: "keyed", baseURL: "https://tavily.test", apiKey: key }) });
	await usage.refreshTavily(undefined, true);
	assert.equal(usage.snapshot().tavily.used, 40);
	key = "second-key";
	await usage.refreshTavily();
	assert.deepEqual(requests, ["Bearer first-key", "Bearer second-key"]);
	assert.equal(usage.snapshot().tavily.used, 3);
	await usage.recordTavilyCredits(2, "second-key");
	assert.equal(usage.snapshot().tavily.used, 5);
	await usage.recordTavilyCredits(8, "first-key");
	assert.equal(usage.snapshot().tavily.used, 5);
});

test("Tavily ignores persisted usage and an old account's late response", async () => {
	let key = "first-key";
	let releaseOld;
	let oldStarted;
	const started = new Promise((resolve) => { oldStarted = resolve; });
	const { UsageTracker } = await loadModule("lib/usage.js", async (_url, init) => {
		if (init.headers.authorization === "Bearer first-key") {
			oldStarted();
			return { ok: true, json: () => new Promise((resolve) => { releaseOld = resolve; }) };
		}
		return { ok: true, json: async () => ({ account: { current_plan: "free", plan_limit: 100, plan_usage: 3 } }) };
	}, {}, () => 100_000, {
		"node:fs/promises": { mkdir: async () => {}, readFile: async () => JSON.stringify({ tavily: { used: 80, localUsed: 80 }, brave: {} }), writeFile: async () => {} }
	});
	const usage = new UsageTracker({ getTavilyOptions: () => ({ mode: "keyed", baseURL: "https://tavily.test", apiKey: key }) });
	await usage.hydrate();
	assert.equal(usage.snapshot().tavily.used, 0);
	const oldRefresh = usage.refreshTavily();
	await started;
	key = "second-key";
	await usage.refreshTavily();
	assert.equal(usage.snapshot().tavily.used, 3);
	releaseOld({ account: { current_plan: "free", plan_limit: 100, plan_usage: 80 } });
	await oldRefresh;
	assert.equal(usage.snapshot().tavily.used, 3);
});

async function readinessModules(environment = {}, processEnvironment = {}) {
	const noNetwork = () => { throw new Error("readiness must not contact an endpoint"); };
	const shared = await loadModule("lib/shared.js", noNetwork, environment, undefined, {}, processEnvironment);
	const extra = { "./shared.js": shared };
	const rest = await loadModule("lib/rest.js", noNetwork, environment, undefined, extra);
	const deepseek = await loadModule("lib/deepseek.js", noNetwork, environment, undefined, extra);
	return { ...shared, ...rest, ...deepseek };
}

test("readiness inspects credential presence without resolving stored secrets or caching it", async () => {
	const { resolveSecret, apiKeyReady } = await readinessModules();
	let configured = false;
	let descriptions = 0;
	const credentials = {
		describe: async (ref) => { assert.equal(ref, "TEST_KEY"); descriptions++; return { configured }; },
		resolve: () => { throw new Error("readiness read a secret"); }
	};
	const ctx = { get: (name) => name === "credentials" ? credentials : undefined };
	const options = resolveSecret(ctx, { envName: "TEST_KEY" });
	assert.equal(await apiKeyReady(options), false);
	configured = true;
	assert.equal(await apiKeyReady(options), true);
	configured = false;
	assert.equal(await apiKeyReady(options), false);
	assert.equal(descriptions, 3);
	assert.equal(await apiKeyReady(resolveSecret(ctx, { envName: "TEST_KEY", literal: "literal" })), true);
	assert.equal(descriptions, 3, "a literal key takes priority over an unreadable credential store");
});

test("readiness follows launch/process fallbacks and treats unreadable stores as unavailable", async () => {
	const env = { LAUNCH_KEY: "launch-value", EMPTY_KEY: "" };
	const processEnv = { PROCESS_KEY: "process-value" };
	const { resolveSecret, apiKeyReady } = await readinessModules(env, processEnv);
	for (const credentials of [undefined, { describe: async () => ({ configured: false }) }]) {
		const ctx = { get: () => credentials };
		for (const [ref, expected] of [["LAUNCH_KEY", true], ["PROCESS_KEY", true], ["EMPTY_KEY", false], ["ABSENT_KEY", false]]) {
			assert.equal(await apiKeyReady(resolveSecret(ctx, { envName: ref })), expected, ref);
		}
	}
	const broken = { get: () => ({ describe: async () => { throw new Error("unreadable store"); } }) };
	assert.equal(await apiKeyReady(resolveSecret(broken, { envName: "LAUNCH_KEY" })), false);
	assert.equal(await apiKeyReady({ resolveApiKey: async () => "direct-provider-key" }), true);
	assert.equal(await apiKeyReady({ resolveApiKey: async () => { throw new Error("unreadable"); } }), false);
});

test("all REST engines gate keyed modes and preserve Tavily keyless and SearXNG", async () => {
	const { RestSearchProvider, resolveRestProvider } = await readinessModules();
	let configured = false;
	let descriptions = 0;
	const ctx = { get: () => ({ describe: async () => { descriptions++; return { configured }; } }) };
	for (const row of REST_PROVIDERS) {
		const keyedModes = row.id === "tavily" ? [false, true] : [false];
		for (const keyed of keyedModes) {
			const provider = new RestSearchProvider(row.id, () => resolveRestProvider(ctx, row, { config: {}, settings: {}, keyed }));
			configured = false;
			const anonymous = row.id === "searxng" || (row.id === "tavily" && !keyed);
			const before = descriptions;
			assert.equal(await provider.ready(), anonymous, `${row.id}, keyed=${keyed}`);
			if (anonymous) assert.equal(descriptions, before, "keyless engines must not inspect unrelated credentials");
			configured = true;
			assert.equal(await provider.ready(), true, row.id);
		}
	}
});

test("DeepSeek readiness uses the pending account route and the exact search endpoint", async () => {
	const { DeepSeekSearchProvider, resolveDeepseekOptions } = await readinessModules();
	let token;
	let keyConfigured = false;
	let accountReads = 0;
	let accountError = false;
	let keyError = false;
	let previousRoute = "deepseek-account";
	const ctx = { get: (name) => ({
		agents: { currentInitiator: () => ({ session: { requestContext: () => ({ provider: previousRoute }) } }) },
		deepseekAccount: { resolveToken: async (endpoint) => {
			accountReads++;
			assert.equal(endpoint, "https://trusted.test/anthropic/v1/messages");
			if (accountError) throw new Error("unreadable grant");
			return token;
		} },
		credentials: { describe: async () => { if (keyError) throw new Error("unreadable key"); return { configured: keyConfigured }; } }
	})[name] };
	let config = { deepseekBaseURL: "https://trusted.test/anthropic/v1/", deepseekApiKeyEnv: "TEST_KEY" };
	const provider = new DeepSeekSearchProvider(() => resolveDeepseekOptions(ctx, config));
	token = "account-token";
	assert.equal(await provider.ready("other"), false);
	assert.equal(await provider.ready(undefined), false);
	assert.equal(accountReads, 0, "a previous account request must not authorize another route");
	previousRoute = "other";
	assert.equal(await provider.ready("deepseek-account"), true, "the pending route can use its account without a previous account request");
	token = undefined;
	assert.equal(await provider.ready("deepseek-account"), false);
	keyConfigured = true;
	assert.equal(await provider.ready("deepseek-account"), true, "an absent account grant falls back to a key");
	assert.equal(await provider.ready("other"), true);
	accountError = true;
	config = { ...config, deepseekApiKey: "literal-key" };
	assert.equal(await provider.ready("deepseek-account"), false, "a failed account read cannot be bypassed with a key");
	assert.equal(await provider.ready("other"), true);
	accountError = false;
	keyError = true;
	config = { ...config, deepseekApiKey: "" };
	assert.equal(await provider.ready("other"), false);
	token = "account-token";
	assert.equal(await provider.ready("deepseek-account"), true, "an account token does not require reading the API key store");
});

test("DeepSeek delegates to ctx.deepseekAuth only for the stock deployment and reference", async () => {
	const { resolveDeepseekOptions } = await loadModule("lib/deepseek.js", () => {});
	const calls = [];
	const auth = {
		authorize: async (request, signal) => {
			calls.push({ request, signal });
			return { kind: "api-key", endpoint: request.destination.url, headers: { authorization: "Bearer serviced", "x-api-key": "serviced" } };
		}
	};
	const ctx = { get: (name) => (name === "deepseekAuth" ? auth : undefined) };

	// 官方端点 + 默认引用：服务接管。
	const serviced = resolveDeepseekOptions(ctx, { deepseekApiKey: "", deepseekApiKeyEnv: "DEEPSEEK_API_KEY", deepseekBaseURL: "" });
	assert.equal(typeof serviced.authorize, "function");
	const headers = await serviced.authorize("https://api.deepseek.com/anthropic/v1/messages", "deepseek-account");
	// Objects created inside the vm context carry that realm's prototypes, so
	// compare the wire shape field by field rather than by reference identity.
	assert.equal(headers.authorization, "Bearer serviced");
	assert.equal(headers["x-api-key"], "serviced");
	assert.equal(calls[0].request.consumer, "dsh-web-search-plugin");
	assert.equal(calls[0].request.billing, "auto");
	assert.equal(calls[0].request.route, "deepseek-account");
	assert.equal(JSON.stringify(calls[0].request.accepts), '["account","api-key"]');
	assert.equal(JSON.stringify(calls[0].request.apiKeyHeaders), '["authorization","x-api-key"]');

	// 自定义端点 / 自定义引用 / 字面量 key：本地解析继续负责。
	assert.equal(resolveDeepseekOptions(ctx, { deepseekApiKey: "", deepseekApiKeyEnv: "DEEPSEEK_API_KEY", deepseekBaseURL: "https://proxy.test/anthropic/v1" }).authorize, undefined);
	assert.equal(resolveDeepseekOptions(ctx, { deepseekApiKey: "", deepseekApiKeyEnv: "MY_DS_KEY", deepseekBaseURL: "" }).authorize, undefined);
	assert.equal(resolveDeepseekOptions(ctx, { deepseekApiKey: "literal", deepseekApiKeyEnv: "DEEPSEEK_API_KEY", deepseekBaseURL: "" }).authorize, undefined);
});

test("DeepSeek without the authorization service falls back to the local credential path", async () => {
	const { resolveDeepseekOptions } = await loadModule("lib/deepseek.js", () => {});
	const ctx = { get: () => undefined };
	const options = resolveDeepseekOptions(ctx, { deepseekApiKey: "", deepseekApiKeyEnv: "DEEPSEEK_API_KEY", deepseekBaseURL: "" });
	assert.equal(typeof options.authorize, "function", "the callback exists so a late-mounted service is still honored");
	assert.equal(await options.authorize("https://api.deepseek.com/anthropic/v1/messages", "deepseek-official"), undefined);
});

test("a serviced authorization supplies the request headers and failures stay provider errors", async () => {
	const { DeepSeekSearchProvider } = await loadModule("lib/deepseek.js", async (url, init) => {
		captured = init.headers;
		return {
			ok: true,
			json: async () => ({ content: [{ type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://serviced.test" }] }] })
		};
	});
	let captured;
	const base = {
		baseURL: "https://api.deepseek.com/anthropic/v1",
		model: "test-model",
		apiVersion: "2023-06-01",
		maxTokens: 100,
		maxUses: 1,
		maxResults: 8
	};
	const serviced = new DeepSeekSearchProvider(() => ({ ...base, authorize: async () => ({ authorization: "Bearer serviced" }) }));
	const result = await serviced.search({ query: "test" });
	assert.equal(result.sources.length, 1);
	assert.equal(captured.authorization, "Bearer serviced");
	assert.equal(captured["x-api-key"], undefined, "the local key must not be sent once the service authorized");

	const rejected = new DeepSeekSearchProvider(() => ({ ...base, authorize: async () => { throw new Error("INVALID_CREDENTIAL"); } }));
	await assert.rejects(rejected.search({ query: "test" }), (error) => error.code === "WEB_PROVIDER_ERROR" && /INVALID_CREDENTIAL/u.test(error.message));
});
