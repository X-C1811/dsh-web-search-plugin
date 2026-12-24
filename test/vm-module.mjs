/**
 * Load one plugin module inside a vm realm with the Host imports mocked, so a
 * test drives the real source without the Host packages installed.
 * @module dsh-web-search-plugin/test/vm-module
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { SUPPLIER_CONFIG_ALIASES, resolveSupplierConfig } from "../lib/config.js";

const root = new URL("../", import.meta.url);

export async function loadModule(file, fetchImpl, environment = {}, now = () => Date.now(), extraMocks = {}, processEnvironment = {}, globals = {}) {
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
