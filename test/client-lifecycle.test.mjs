import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { loadModule } from "./vm-module.mjs";

function setupClient(options = {}) {
	let bundle;
	const draft = new Map();
	const sandbox = {
		window: { __ModuleLoader__: { load: (value) => { bundle = value; } } },
		sessionStorage: {
			getItem: (key) => draft.get(key) ?? null,
			setItem: (key, value) => draft.set(key, value),
			removeItem: (key) => draft.delete(key)
		},
		fetch: async () => ({ json: async () => ({}) }),
		setInterval: () => 1,
		clearInterval: () => {},
		setTimeout: () => 1,
		clearTimeout: () => {}
	};
	vm.runInNewContext(readFileSync(new URL("../lib/client.js", import.meta.url), "utf8"), sandbox);
	const react = {
		createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length ? children : props?.children } }),
		useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot()
	};
	const store = {
		createSnapshotStore(initial) {
			let current = initial;
			return {
				set: (next) => { current = next; },
				getSnapshot: () => current,
				subscribe: () => () => {}
			};
		}
	};
	const { apply } = bundle.factory((name) => {
		if (name === "react") return react;
		if (name === "@deepseek-ai/dsh-client-store") return store;
		throw new Error(`unexpected require: ${name}`);
	});
	const registrations = new Set();
	const values = { provider: options.provider ?? "deepseek-official", deepseekApiKeyEnv: "DEEPSEEK_API_KEY", serperApiKeyEnv: "SERPER_API_KEY", maxResults: 8, ...options.values };
	const mutations = [];
	const scope = {
		getSnapshot: () => ({
			status: "ready",
			writable: true,
			value: values,
			base: options.base ?? {},
			user: options.user ?? {},
			revision: options.revision ?? 1
		}),
		subscribe: () => () => {},
		mutate: async (ops, revision) => {
			mutations.push({ ops, revision });
			if (options.mutate) return options.mutate(ops, revision);
			for (const op of ops) {
				if (op.op === "set") values[op.path[0]] = op.value;
				else delete values[op.path[0]];
			}
			return true;
		}
	};
	const writes = [];
	const external = (ns, initial) => {
		const spec = options.scopes?.[ns] ?? {};
		const current = { ...initial, ...spec.value };
		const user = { ...spec.user };
		let revision = spec.revision ?? 7;
		const listeners = new Set();
		return {
			value: current, user,
			getSnapshot: () => ({ status: spec.status ?? "ready", writable: spec.writable ?? true, value: current, user, base: spec.base ?? initial, revision }),
			subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
			async mutate(ops, expected) {
				writes.push({ ns, ops, revision: expected });
				if (spec.mutate && await spec.mutate(ops, expected) !== true) return false;
				assert.equal(expected, revision);
				for (const op of ops) {
					if (op.op === "set") { current[op.path[0]] = op.value; user[op.path[0]] = op.value; }
					else { delete user[op.path[0]]; current[op.path[0]] = (spec.base ?? initial)[op.path[0]]; }
				}
				revision++;
				listeners.forEach(listener => listener());
				return true;
			}
		};
	};
	const web = external("web", { searchProvider: "dsh-web-search", fetchProvider: "http" });
	const api = external("web-deepseek-api", { apiKeyEnv: "DEEPSEEK_API_KEY", baseURL: "https://api.deepseek.com/v1/tools", count: 10 });
	const legacy = external("web-search-deepseek", { apiKeyEnv: "DEEPSEEK_API_KEY", baseURL: "", apiVersion: "2023-06-01", model: "deepseek-v4-flash", maxTokens: 4096, maxUses: 5 });
	let serve;
	const context = {
		effect: (start) => start(),
		locale: { bind: () => options.translate ?? ((key) => key), register: () => () => {} },
		configForms: {
			get: ns => ns === "web" ? web : ns === "web-deepseek-api" ? api : ns === "web-search-deepseek" ? legacy : scope,
			whileServed: (_namespaces, register) => { serve = register; return () => {}; }
		},
		remote: {
			$on: () => () => {},
			credentials: {
				describe: options.credentialDescribe ?? (async () => ({ ok: true, value: { DEEPSEEK_API_KEY: { configured: true, writable: true } } })),
				set: options.credentialSet ?? (async () => { throw new Error("write rejected"); })
			}
		},
		slots: {
			inject: (_name, register) => {
				register();
				return { dispose: async () => {} };
			},
			register: (_options, component) => {
				registrations.add(component);
				return () => registrations.delete(component);
			}
		}
	};
	apply(context);
	return { registrations, serve, mutations, values, web, api, legacy, writes, draft };
}

function flatten(node) {
	if (node == null || node === false) return [];
	if (Array.isArray(node)) return node.flatMap(flatten);
	if (typeof node !== "object") return [node];
	if (typeof node.type === "function") return flatten(node.type(node.props));
	return [node, ...flatten(node.props?.children)];
}

function card(options = {}) {
	const env = setupClient(options);
	const stop = env.serve();
	const section = [...env.registrations][0];
	const nodes = () => flatten(section({}));
	const edit = (id, value) => nodes().find(node => node.props?.id === id).props.onChange({ target: { value } });
	const save = async () => {
		nodes().find(node => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
		await new Promise(setImmediate);
	};
	return { ...env, nodes, edit, save, stop };
}

test("following the conversation model leaves searchProvider unset and carries DeepSeek fields into the in-box namespace", async () => {
	const preference = { deepseekBaseURL: "https://messages.test/anthropic/v1", deepseekModel: "deepseek-flash", deepseekMaxUses: 7 };
	const c = card({ values: { ...preference }, user: { ...preference }, scopes: { web: { base: { fetchProvider: "http" } } } });
	c.edit("ws-provider", "__auto__");
	await c.save();
	assert.equal(c.web.value.searchProvider, undefined);
	assert.equal(c.values.provider, "deepseek-official");
	assert.equal(c.legacy.value.model, "deepseek-flash");
	assert.equal(c.legacy.value.maxUses, 7);
	assert.equal(c.legacy.value.baseURL, "https://messages.test/anthropic/v1");
	assert.equal(c.legacy.value.apiKeyEnv, "DEEPSEEK_API_KEY");
	c.stop();
});

test("Parallel with local fetch skips credential lookups until API fetch is selected", () => {
	const lookups = [];
	const c = card({
		provider: "parallel",
		credentialDescribe: async refs => { lookups.push([...refs]); return { ok: true, value: {} }; }
	});
	assert.deepEqual(lookups, []);
	c.edit("ws-fetch-provider", "deepseek-fetch-api");
	assert.deepEqual(lookups, [["DEEPSEEK_API_KEY"]]);
	c.stop();
});

test("Parallel can be pinned and switched back to follow mode without saving keys or fetch settings", async () => {
	const credentials = [];
	const c = card({
		scopes: { web: {
			value: { searchProvider: undefined, fetchProvider: "deepseek-fetch-api" },
			base: { fetchProvider: "http" }
		} },
		credentialSet: async (...args) => { credentials.push(args); return { ok: true }; }
	});
	const provider = () => c.nodes().find(node => node.props?.id === "ws-provider");
	assert.equal(provider().props.value, "__auto__");
	assert.ok(c.nodes().some(node => node.type === "option" && node.props.value === "parallel"));
	c.edit("ws-provider", "parallel");
	assert.equal(provider().props.value, "parallel");
	assert.ok(c.nodes().includes("providerParallelHint"));
	assert.ok(c.nodes().some(node => node.props?.id === "ws-max"));
	assert.ok(!c.nodes().some(node => node.props?.id?.startsWith("ws-parallel-")));
	assert.equal(c.web.value.searchProvider, undefined);
	await c.save();
	assert.equal(c.values.provider, "parallel");
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.web.value.fetchProvider, "deepseek-fetch-api");
	c.edit("ws-provider", "__auto__");
	await c.save();
	assert.equal(c.web.value.searchProvider, undefined);
	assert.equal(c.web.value.fetchProvider, "deepseek-fetch-api");
	assert.deepEqual(credentials, []);
	c.stop();
});

test("editing a DeepSeek field while following writes the in-box namespace", async () => {
	const c = card({ scopes: { web: { value: { searchProvider: undefined, fetchProvider: "http" } } } });
	c.edit("ws-model", "deepseek-v4-pro");
	await c.save();
	assert.equal(c.web.value.searchProvider, undefined);
	assert.equal(c.legacy.value.model, "deepseek-v4-pro");
	assert.equal(c.values.deepseekModel, undefined);
	c.stop();
});

test("picking an engine from follow mode pins the seam again", async () => {
	const c = card({ scopes: { web: { value: { searchProvider: undefined, fetchProvider: "http" } } } });
	c.edit("ws-provider", "serper");
	await c.save();
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.values.provider, "serper");
	c.stop();
});

test("follow mode is offered only while the in-box provider is composed", () => {
	const c = card({ scopes: { "web-search-deepseek": { status: "unavailable", writable: false } } });
	const options = c.nodes().filter(node => node.type === "option").map(node => node.props.value);
	assert.equal(options.includes("__auto__"), false);
	c.stop();
	const offered = card();
	const offeredOptions = offered.nodes().filter(node => node.type === "option").map(node => node.props.value);
	assert.equal(offeredOptions.includes("__auto__"), true);
	offered.stop();
});

test("Search API selection uses official namespace and leaves HTTP fetch and Messages configuration intact", async () => {
	const c = card({ values: { deepseekBaseURL: "https://messages.test/anthropic/v1", deepseekModel: "legacy" } });
	c.edit("ws-provider", "deepseek-search-api");
	c.edit("ws-api-base", "https://search.test/v1/tools");
	c.edit("ws-api-count", "6");
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.nodes().filter(node => node.props?.id === "ws-api-key").length, 1);
	await c.save();
	assert.equal(c.web.value.searchProvider, "deepseek-search-api");
	assert.equal(c.web.value.fetchProvider, "http");
	assert.equal(c.api.value.baseURL, "https://search.test/v1/tools");
	assert.equal(c.api.value.count, 6);
	assert.equal(c.values.deepseekBaseURL, "https://messages.test/anthropic/v1");
	assert.equal(c.values.deepseekModel, "legacy");
	assert.deepEqual(c.writes.map(write => write.ns), ["web-deepseek-api", "web"]);
	assert.equal(c.nodes().find(node => node.props?.id === "ws-provider").props.value, "deepseek-search-api");
	c.stop();
});

test("Fetch API can be combined with Serper; returning to HTTP preserves Search API and its shared configuration", async () => {
	const c = card({ provider: "serper" });
	c.edit("ws-fetch-provider", "deepseek-fetch-api");
	c.edit("ws-api-base", "https://fetch.test/api/v1/tools");
	await c.save();
	assert.equal(c.values.provider, "serper");
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.web.value.fetchProvider, "deepseek-fetch-api");
	c.edit("ws-provider", "deepseek-search-api");
	assert.equal(c.nodes().filter(node => node.props?.id === "ws-api-key").length, 1);
	assert.ok(c.nodes().includes("apiShared"));
	await c.save();
	c.edit("ws-fetch-provider", "http");
	await c.save();
	assert.equal(c.web.value.searchProvider, "deepseek-search-api");
	assert.equal(c.web.value.fetchProvider, "http");
	assert.equal(c.api.value.baseURL, "https://fetch.test/api/v1/tools");
	c.edit("ws-provider", "serper");
	await c.save();
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.values.provider, "serper");
	c.stop();
});

test("API key uses the staged reference, clears only the official literal and never persists a secret draft", async () => {
	const credentials = [];
	const c = card({ provider: "serper", values: { deepseekApiKey: "old-messages-key" },
		scopes: { "web-deepseek-api": { value: { apiKey: "old-api-literal" } } },
		credentialSet: async (ref, value) => { credentials.push({ ref, value }); return { ok: true }; }
	});
	c.edit("ws-fetch-provider", "deepseek-fetch-api");
	c.edit("ws-api-keyref", "NEW_API_KEY");
	c.edit("ws-api-key", "secret-api-value");
	assert.equal(JSON.stringify([...c.draft.values()]).includes("secret-api-value"), false);
	await c.save();
	assert.deepEqual(credentials, [{ ref: "NEW_API_KEY", value: "secret-api-value" }]);
	assert.equal(c.api.value.apiKey, "");
	assert.equal(c.api.value.apiKeyEnv, "NEW_API_KEY");
	assert.equal(c.values.deepseekApiKey, "old-messages-key");
	c.stop();
});

test("refused API configuration never switches providers and retains the draft for retry", async () => {
	let allow = false;
	const c = card({ scopes: { "web-deepseek-api": { mutate: async () => allow } } });
	c.edit("ws-provider", "deepseek-search-api");
	c.edit("ws-api-base", "https://retry.test/v1/tools");
	await c.save();
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.ok(c.nodes().includes("partialFailed"));
	assert.equal(c.nodes().find(node => node.props?.id === "ws-api-base").props.value, "https://retry.test/v1/tools");
	allow = true;
	await c.save();
	assert.equal(c.web.value.searchProvider, "deepseek-search-api");
	assert.equal(c.api.value.baseURL, "https://retry.test/v1/tools");
	c.stop();
});

test("refused provider selection after accepted API settings can be retried without overwriting that namespace", async () => {
	let allow = false;
	const c = card({ scopes: { web: { mutate: async () => allow } } });
	c.edit("ws-provider", "deepseek-search-api");
	c.edit("ws-fetch-provider", "deepseek-fetch-api");
	c.edit("ws-api-base", "https://partial.test/v1/tools");
	await c.save();
	assert.equal(c.api.value.baseURL, "https://partial.test/v1/tools");
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.ok(c.nodes().includes("partialFailed"));
	allow = true;
	await c.save();
	assert.equal(c.writes.filter(write => write.ns === "web-deepseek-api").length, 1);
	assert.equal(c.web.value.searchProvider, "deepseek-search-api");
	assert.equal(c.web.value.fetchProvider, "deepseek-fetch-api");
	c.stop();
});

/**
 * The backend a search actually reaches for one saved plugin section, through
 * the host half of the plugin.
 * @param values - the `dsh-web-search-plugin` namespace as the card left it.
 * @returns the id of the backend the registered provider dispatched to.
 */
async function selectedBackend(values) {
	const schemaField = { default() { return this; }, volatile() { return this; }, role() { return this; }, step() { return this; }, min() { return this; }, max() { return this; } };
	const schema = { object: () => ({}), string: () => schemaField, number: () => schemaField, boolean: () => schemaField };
	const backend = (id) => class { available() { return true; } async ready() { return true; } async search() { return { id }; } };
	const { apply } = await loadModule("lib/index.js", () => {}, {}, undefined, {
		"@deepseek-ai/schemastery": { default: schema },
		"./parallel.js": { ParallelSearchProvider: backend("parallel") },
		"./tavily.js": { TAVILY_DEFAULT_API_KEY_ENV: "TAVILY_API_KEY", TAVILY_DEFAULT_BASE_URL: "https://tavily.test", TavilySearchProvider: class {}, resolveTavilyOptions: () => ({}) },
		"./brave.js": { BRAVE_DEFAULT_API_KEY_ENV: "BRAVE_API_KEY", BRAVE_DEFAULT_BASE_URL: "https://brave.test", BraveSearchProvider: class {}, resolveBraveOptions: () => ({}) },
		"./deepseek.js": { DEEPSEEK_DEFAULT_API_KEY_ENV: "DEEPSEEK_API_KEY", DEEPSEEK_DEFAULT_BASE_URL: "https://deepseek.test", DeepSeekSearchProvider: backend("deepseek-official"), resolveDeepseekOptions: () => ({}) },
		"./usage.js": { TAVILY_USAGE_POLL_MS: 600_000, UsageTracker: class {} },
		"./rest.js": { RestSearchProvider: class { constructor(id) { this.id = id; } async search() { return { id: this.id }; } }, resolveRestProvider: () => ({}) },
		"./providers.js": { BUILTIN_REST_IDS: ["tavily", "serper"], REST_PROVIDERS: [], findProvider: (id) => ({ id }) }
	});
	const config = new Proxy({}, { get: (_target, field) => ({ get: () => values[field] }) });
	let selected;
	apply({ effect: () => {}, inject: () => {}, web: { registerSearchProvider: (provider) => { selected = provider; } } }, config);
	return (await selected.search({ query: "after a failed save" })).id;
}

test("a refused web write rolls the engine back, so the next search keeps the saved backend", async () => {
	let allow = false;
	const c = card({
		provider: "tavily",
		values: { provider: "tavily" },
		user: { provider: "tavily" },
		scopes: { web: { mutate: async () => allow } }
	});
	assert.equal(await selectedBackend(c.values), "tavily");
	c.edit("ws-provider", "parallel");
	c.edit("ws-fetch-provider", "deepseek-fetch-api");
	await c.save();
	assert.ok(c.nodes().includes("partialFailed"));
	assert.equal(c.values.provider, "tavily", "the written engine is undone with the refused selection");
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.web.value.fetchProvider, "http");
	assert.equal(await selectedBackend(c.values), "tavily", "a refused save never routes queries to Parallel");
	assert.deepEqual(JSON.parse(JSON.stringify(c.mutations.map(({ ops }) => ops.map((op) => [op.op, op.path[0], op.value])))), [
		[["set", "provider", "parallel"]],
		[["set", "provider", "tavily"]]
	]);
	allow = true;
	await c.save();
	assert.equal(c.values.provider, "parallel");
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.web.value.fetchProvider, "deepseek-fetch-api");
	assert.equal(await selectedBackend(c.values), "parallel");
	c.stop();
});

test("an engine that cannot be rolled back is reported with the backend queries now reach", async () => {
	let writes = 0;
	const c = card({
		provider: "tavily",
		values: { provider: "tavily" },
		user: { provider: "tavily" },
		translate: (key) => key === "routingStuck" ? "Searches now go to {provider}." : key,
		mutate: async (ops) => {
			if (++writes > 1) return false;
			for (const op of ops) {
				if (op.op === "set") c.values[op.path[0]] = op.value;
				else delete c.values[op.path[0]];
			}
			return true;
		},
		scopes: { web: { mutate: async () => false } }
	});
	c.edit("ws-provider", "parallel");
	await c.save();
	assert.equal(writes, 2, "the rollback is attempted once");
	assert.equal(c.values.provider, "parallel");
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.ok(c.nodes().includes("Searches now go to Parallel."));
	assert.equal(await selectedBackend(c.values), "parallel", "the message names the backend the next search reaches");
	c.stop();
});

test("a concurrent web edit during credential saving is fenced and retry preserves the other provider", async () => {
	let finish;
	const c = card({ credentialSet: () => new Promise(resolve => { finish = () => resolve({ ok: true }); }) });
	c.edit("ws-provider", "deepseek-search-api");
	c.edit("ws-api-key", "staged-key");
	const saving = c.save();
	assert.equal(c.nodes().find(node => node.props?.id === "ws-fetch-provider").props.disabled, true);
	await c.web.mutate([{ op: "set", path: ["fetchProvider"], value: "concurrent-fetch" }], 7);
	finish();
	await saving;
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.web.value.fetchProvider, "concurrent-fetch");
	assert.ok(c.nodes().includes("partialFailed"));
	const retry = c.save();
	finish();
	await retry;
	assert.equal(c.web.value.searchProvider, "deepseek-search-api");
	assert.equal(c.web.value.fetchProvider, "concurrent-fetch");
	c.stop();
});

test("missing API namespace disables both new choices while existing search remains editable", async () => {
	const c = card({ scopes: { "web-deepseek-api": { status: "unavailable", writable: false } } });
	assert.equal(c.nodes().find(node => node.type === "option" && node.props.value === "deepseek-search-api").props.disabled, true);
	assert.equal(c.nodes().find(node => node.type === "option" && node.props.value === "deepseek-fetch-api").props.disabled, true);
	c.edit("ws-model", "existing-search-model");
	await c.save();
	assert.equal(c.legacy.value.model, "existing-search-model");
	assert.deepEqual(c.writes.map(write => write.ns), ["web-search-deepseek", "web"]);
	assert.equal(c.web.value.searchProvider, "deepseek-official");
	c.stop();
});

test("invalid API count or reference prevents credentials and provider writes", async () => {
	let credentialWrites = 0;
	const c = card({ credentialSet: async () => { credentialWrites++; return { ok: true }; } });
	c.edit("ws-provider", "deepseek-search-api");
	c.edit("ws-api-count", "51");
	c.edit("ws-api-key", "new-secret");
	await c.save();
	assert.equal(credentialWrites, 0);
	assert.equal(c.writes.length, 0);
	c.edit("ws-api-count", "10");
	c.edit("ws-api-keyref", "INVALID-REF");
	await c.save();
	assert.equal(credentialWrites, 0);
	assert.equal(c.writes.length, 0);
	c.stop();
});

test("different staged keys for one shared DeepSeek reference are rejected before any write", async () => {
	let writes = 0;
	const c = card({ credentialSet: async () => { writes++; return { ok: true }; } });
	c.edit("ws-deepseek-key", "messages-key");
	c.edit("ws-fetch-provider", "deepseek-fetch-api");
	c.edit("ws-api-key", "different-api-key");
	await c.save();
	assert.equal(writes, 0);
	assert.equal(c.writes.length, 0);
	assert.ok(c.nodes().includes("credentialConflict"));
	c.stop();
});

test("rejected API key write leaves provider selection and settings unchanged", async () => {
	const c = card({ credentialSet: async () => ({ ok: false }) });
	c.edit("ws-provider", "deepseek-search-api");
	c.edit("ws-api-key", "failed-key");
	await c.save();
	assert.equal(c.writes.length, 0);
	assert.equal(c.web.value.searchProvider, "dsh-web-search");
	assert.equal(c.nodes().find(node => node.props?.id === "ws-api-key").props.value, "failed-key");
	assert.ok(c.nodes().includes("partialFailed"));
	c.stop();
});

test("discard keeps current providers and API settings; a custom fetch provider is preserved", async () => {
	const c = card({ scopes: { web: { value: { fetchProvider: "custom-fetch" } } } });
	assert.equal(c.nodes().find(node => node.props?.id === "ws-fetch-provider").props.value, "custom-fetch");
	c.edit("ws-provider", "deepseek-search-api");
	c.edit("ws-fetch-provider", "http");
	c.edit("ws-api-base", "https://discard.test/v1/tools");
	c.nodes().find(node => node.type === "button" && node.props.children.includes("discard")).props.onClick({ preventDefault() {} });
	assert.equal(c.nodes().find(node => node.props?.id === "ws-provider").props.value, "deepseek-official");
	assert.equal(c.nodes().find(node => node.props?.id === "ws-fetch-provider").props.value, "custom-fetch");
	assert.equal(c.writes.length, 0);
	c.stop();
});

test("Tavily saves prefixed references and masks an inherited legacy literal key", async () => {
	const writes = [];
	const { registrations, serve, mutations, values } = setupClient({
		provider: "tavily",
		values: { mode: "keyed", apiKeyEnv: "OLD_TAVILY_KEY", apiKey: "inherited-key" },
		credentialSet: async (ref, value) => { writes.push({ ref, value }); return { ok: true }; }
	});
	const stop = serve();
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	assert.equal(nodes.find((node) => node.props?.id === "ws-tavily-keyref").props.value, "OLD_TAVILY_KEY");
	nodes.find((node) => node.props?.id === "ws-tavily-keyref").props.onChange({ target: { value: "NEW_TAVILY_KEY" } });
	nodes.find((node) => node.props?.id === "ws-tavily-key").props.onChange({ target: { value: "new-key" } });
	nodes = flatten(section({}));
	nodes.find((node) => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
	await new Promise(setImmediate);
	assert.deepEqual(writes, [{ ref: "NEW_TAVILY_KEY", value: "new-key" }]);
	assert.equal(values.tavilyApiKeyEnv, "NEW_TAVILY_KEY");
	assert.equal(values.tavilyApiKey, "");
	assert.equal(values.apiKey, "inherited-key");
	assert.equal(mutations[0].ops.some((op) => op.path[0] === "apiKey"), false);
	stop();
});

test("Scavio exposes independent region settings without changing Brave", async () => {
	const { registrations, serve, values } = setupClient({ provider: "scavio", values: { country: "us", searchLang: "en" } });
	const stop = serve();
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	assert.equal(nodes.find((node) => node.props?.id === "ws-scavio-country").props.value, "us");
	nodes.find((node) => node.props?.id === "ws-scavio-country").props.onChange({ target: { value: "cn" } });
	nodes = flatten(section({}));
	nodes.find((node) => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
	await new Promise(setImmediate);
	assert.equal(values.scavioCountry, "cn");
	assert.equal(values.country, "us");
	assert.equal(values.braveCountry, undefined);
	stop();
});

test("resetting a legacy shared country restores Brave and preserves Scavio", async () => {
	const { registrations, serve, values } = setupClient({
		provider: "brave", values: { country: "us" }, user: { country: "us" }, base: { country: "" }
	});
	const stop = serve();
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	const field = nodes.find((node) => node.props?.className === "dshws_field" && flatten(node).some((child) => child.props?.id === "ws-country"));
	flatten(field).find((node) => node.props?.className === "dshws_reset").props.onClick();
	nodes = flatten(section({}));
	nodes.find((node) => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
	await new Promise(setImmediate);
	assert.equal(values.country, undefined);
	assert.equal(values.braveCountry, undefined);
	assert.equal(values.scavioCountry, "us");
	stop();
});

test("saving visible DeepSeek settings preserves the hidden API version", async () => {
	const { registrations, serve, writes, values } = setupClient({
		values: { apiVersion: "custom-protocol-version", model: "old-model" }
	});
	const stop = serve();
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	assert.equal(nodes.some((node) => node.props?.id === "ws-apiversion"), false);
	nodes.find((node) => node.props?.id === "ws-model").props.onChange({ target: { value: "new-model" } });
	nodes = flatten(section({}));
	nodes.find((node) => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
	await new Promise(setImmediate);
	assert.equal(values.model, "old-model");
	assert.equal(values.apiVersion, "custom-protocol-version");
	const legacy = writes.find((write) => write.ns === "web-search-deepseek");
	assert.equal(legacy.ops.some((op) => op.op === "set" && op.path[0] === "model" && op.value === "new-model"), true);
	assert.equal(writes.flatMap((write) => write.ops).some((op) => op.path[0] === "apiVersion" || op.path[0] === "deepseekApiVersion"), false);
	stop();
});

test("settings entry follows Host namespace and failed key update keeps the draft", async () => {
	const { registrations, serve } = setupClient();
	assert.equal(registrations.size, 0);
	const stop = serve();
	assert.equal(registrations.size, 1);
	await new Promise(setImmediate);
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	const secret = nodes.find((node) => node.props?.id === "ws-deepseek-key");
	assert.ok(secret);
	secret.props.onChange({ target: { value: "replacement-key" } });
	nodes = flatten(section({}));
	const save = nodes.find((node) => node.type === "button" && node.props.children.includes("save"));
	assert.ok(save);
	save.props.onClick({ preventDefault() {} });
	await new Promise(setImmediate);
	nodes = flatten(section({}));
	assert.ok(nodes.includes("partialFailed"));
	assert.ok(nodes.includes("unsaved"));
	stop();
	assert.equal(registrations.size, 0);
});

for (const { provider, keyInput, refInput, expectedRef } of [
	{ provider: "deepseek-official", keyInput: "ws-deepseek-key", refInput: "ws-deepseek-keyref", expectedRef: "NEW_DEEPSEEK_KEY" },
	{ provider: "serper", keyInput: "ws-serper-key", refInput: "ws-serper-keyref", expectedRef: "NEW_SERPER_KEY" }
]) {
	test(`${provider} saves a key under the staged credential name`, async () => {
		const credentialWrites = [];
		const { registrations, serve, mutations, writes: configWrites } = setupClient({
			provider,
			credentialSet: async (ref, value) => { credentialWrites.push({ ref, value }); return { ok: true }; }
		});
		const stop = serve();
		const section = [...registrations][0];
		let nodes = flatten(section({}));
		nodes.find((node) => node.props?.id === keyInput).props.onChange({ target: { value: "replacement-key" } });
		nodes = flatten(section({}));
		nodes.find((node) => node.props?.id === refInput).props.onChange({ target: { value: expectedRef } });
		nodes = flatten(section({}));
		const save = nodes.find((node) => node.type === "button" && node.props.children.includes("save"));
		save.props.onClick({ preventDefault() {} });
		await new Promise(setImmediate);
		assert.deepEqual(credentialWrites, [{ ref: expectedRef, value: "replacement-key" }]);
		const pluginOps = JSON.parse(JSON.stringify(mutations.flatMap((mutation) => mutation.ops.map((op) => [op.op, op.path[0], op.value]))));
		if (provider === "deepseek-official") {
			const legacyOps = JSON.parse(JSON.stringify(configWrites.filter((write) => write.ns === "web-search-deepseek").flatMap((write) => write.ops.map((op) => [op.op, op.path[0], op.value]))));
			assert.deepEqual(legacyOps, [["set", "apiKeyEnv", expectedRef]]);
			assert.deepEqual(pluginOps, [["set", "deepseekApiKey", ""]]);
		} else {
			assert.deepEqual(pluginOps, [["set", "serperApiKeyEnv", expectedRef], ["set", "serperApiKey", ""]]);
		}
		stop();
	});
}

test("rejected configuration mutation keeps the draft and reports failure", async () => {
	const { registrations, serve, writes } = setupClient({ scopes: { "web-search-deepseek": { mutate: async () => false } } });
	const stop = serve();
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	nodes.find((node) => node.props?.id === "ws-model").props.onChange({ target: { value: "replacement-model" } });
	nodes = flatten(section({}));
	nodes.find((node) => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
	await new Promise(setImmediate);
	nodes = flatten(section({}));
	assert.equal(writes.filter((write) => write.ns === "web-search-deepseek").length, 1);
	assert.ok(nodes.includes("partialFailed"));
	assert.ok(nodes.includes("unsaved"));
	assert.equal(nodes.find((node) => node.props?.id === "ws-model").props.value, "replacement-model");
	stop();
});

test("saving locks editing until the mutation settles", async () => {
	let finish;
	const pending = new Promise((resolve) => { finish = resolve; });
	const { registrations, serve, values } = setupClient({ mutate: async (ops) => {
		await pending;
		for (const op of ops) if (op.op === "set") values[op.path[0]] = op.value;
		return true;
	} });
	const stop = serve();
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	nodes.find((node) => node.props?.id === "ws-model").props.onChange({ target: { value: "replacement-model" } });
	nodes = flatten(section({}));
	nodes.find((node) => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
	nodes = flatten(section({}));
	const model = nodes.find((node) => node.props?.id === "ws-model");
	assert.equal(model.props.disabled, true);
	assert.equal(nodes.find((node) => node.props?.id === "ws-deepseek-key").props.disabled, true);
	model.props.onChange({ target: { value: "late-edit" } });
	finish();
	await new Promise(setImmediate);
	nodes = flatten(section({}));
	assert.equal(nodes.find((node) => node.props?.id === "ws-model").props.value, "replacement-model");
	stop();
});

test("new credential overrides an inherited literal API key", async () => {
	const { registrations, serve, mutations, values } = setupClient({
		values: { deepseekApiKey: "old-literal" },
		base: { deepseekApiKey: "old-literal" },
		credentialSet: async () => ({ ok: true })
	});
	const stop = serve();
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	nodes.find((node) => node.props?.id === "ws-deepseek-key").props.onChange({ target: { value: "new-key" } });
	nodes = flatten(section({}));
	nodes.find((node) => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
	await new Promise(setImmediate);
	assert.deepEqual(JSON.parse(JSON.stringify(mutations[0].ops.map((op) => [op.op, op.path[0], op.value]))), [["set", "deepseekApiKey", ""]]);
	assert.equal(values.deepseekApiKey, "");
	stop();
});

test("invalid credential reference blocks key and configuration writes", async () => {
	const writes = [];
	const { registrations, serve } = setupClient({ credentialSet: async (ref, value) => {
		writes.push({ ref, value });
		return { ok: true };
	} });
	const stop = serve();
	const section = [...registrations][0];
	let nodes = flatten(section({}));
	nodes.find((node) => node.props?.id === "ws-deepseek-key").props.onChange({ target: { value: "replacement-key" } });
	nodes = flatten(section({}));
	nodes.find((node) => node.props?.id === "ws-deepseek-keyref").props.onChange({ target: { value: "BAD-KEY" } });
	nodes = flatten(section({}));
	nodes.find((node) => node.type === "button" && node.props.children.includes("save")).props.onClick({ preventDefault() {} });
	await new Promise(setImmediate);
	nodes = flatten(section({}));
	assert.ok(nodes.includes("invalidCredentialRef"));
	assert.ok(nodes.includes("invalidToast"));
	assert.deepEqual(writes, []);
	stop();
});

/**
 * The `0.2.2-rc.2` Host splits `apiKey` / `apiKeyEnv` / `baseURL` into
 * per-capability fields plus a billing choice. The card keeps one credential
 * and one endpoint, so one edit must fan out to both capabilities, and the
 * legacy literal-key row must disappear because the schema has no slot for it.
 */
test("split web-deepseek-api schema fans one card edit out to Search and Fetch", async () => {
	const c = card({
		scopes: { "web-deepseek-api": { value: {
			count: 10, searchBilling: "auto", fetchBilling: "auto",
			searchApiKeyEnv: "", fetchApiKeyEnv: "", searchBaseURL: "", fetchBaseURL: ""
		} } }
	});
	c.edit("ws-provider", "deepseek-search-api");
	assert.equal(c.nodes().filter(node => node.props?.id === "ws-api-key").length, 0, "no literal key row on the split schema");
	assert.equal(c.nodes().filter(node => node.props?.id === "ws-webApiSearchBilling").length, 1, "billing row on the split schema");
	c.edit("ws-api-keyref", "DSH_SPLIT_KEY");
	c.edit("ws-api-base", "https://split.test/v1/tools");
	c.edit("ws-webApiSearchBilling", "account");
	await c.save();
	const ops = c.writes.filter(write => write.ns === "web-deepseek-api").flatMap(write => write.ops);
	const value = (key) => ops.find(op => op.path[0] === key)?.value;
	assert.equal(value("searchApiKeyEnv"), "DSH_SPLIT_KEY");
	assert.equal(value("fetchApiKeyEnv"), "DSH_SPLIT_KEY");
	assert.equal(value("searchBaseURL"), "https://split.test/v1/tools");
	assert.equal(value("fetchBaseURL"), "https://split.test/v1/tools");
	assert.equal(value("searchBilling"), "account");
	assert.equal(ops.some(op => ["apiKey", "apiKeyEnv", "baseURL"].includes(op.path[0])), false, "legacy keys never reach the split schema");
	c.stop();
});

test("split schema writes the Fetch billing row when Fetch API is chosen", async () => {
	const c = card({
		scopes: { "web-deepseek-api": { value: {
			count: 10, searchBilling: "auto", fetchBilling: "auto",
			searchApiKeyEnv: "", fetchApiKeyEnv: "", searchBaseURL: "", fetchBaseURL: ""
		} } }
	});
	c.edit("ws-fetch-provider", "deepseek-fetch-api");
	assert.equal(c.nodes().filter(node => node.props?.id === "ws-webApiFetchBilling").length, 1);
	c.edit("ws-webApiFetchBilling", "api-key");
	await c.save();
	const ops = c.writes.filter(write => write.ns === "web-deepseek-api").flatMap(write => write.ops);
	assert.equal(ops.find(op => op.path[0] === "fetchBilling")?.value, "api-key");
	c.stop();
});

test("pre-rc.2 schema keeps the literal key row and never writes a billing field", async () => {
	const c = card({});
	c.edit("ws-provider", "deepseek-search-api");
	assert.equal(c.nodes().filter(node => node.props?.id === "ws-api-key").length, 1);
	assert.equal(c.nodes().filter(node => node.props?.id === "ws-webApiSearchBilling").length, 0);
	c.edit("ws-api-keyref", "DSH_LEGACY_KEY");
	await c.save();
	const ops = c.writes.filter(write => write.ns === "web-deepseek-api").flatMap(write => write.ops);
	assert.equal(ops.find(op => op.path[0] === "apiKeyEnv")?.value, "DSH_LEGACY_KEY");
	assert.equal(ops.some(op => /Billing/i.test(op.path[0])), false);
	c.stop();
});

test("legacy DeepSeek keeps model and max tokens behind Advanced settings", () => {
	const c = card({});
	const details = c.nodes().filter(node => node.type === "details");
	assert.equal(details.length, 1);
	const ids = flatten(details[0]).map(node => node.props?.id).filter(Boolean);
	assert.ok(ids.includes("ws-model") && ids.includes("ws-maxtokens"));
	assert.equal(ids.includes("ws-maxuses"), false, "the search-count row stays visible");
	assert.equal(c.nodes().some(node => node.props?.id === "ws-maxuses"), true);
	c.stop();
});
