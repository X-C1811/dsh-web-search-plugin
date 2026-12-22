/**
 * Browser half of `dsh-web-search-plugin`: a top-level "Web search" settings
 * section (settings → Web search) that edits the `dsh-web-search-plugin`
 * settings namespace. The card switches the DeepSeek / Tavily / Brave backend
 * and writes each engine's credential through the credentials domain
 * (`DEEPSEEK_API_KEY` / `TAVILY_API_KEY` / `BRAVE_API_KEY` by default).
 *
 * This bundle is a self-contained hand-written module in the exact wire format
 * the client module system expects: one `window.__ModuleLoader__.load` call
 * whose factory registers a Cordis plugin through `exports.apply`. It mirrors
 * the official `dsh-client-ui-settings-plugins` cards (staged edits, save
 * writes once, credential written through the credentials domain) without
 * depending on that package's internal `CardForm`.
 *
 * Adapted to DeepSeek Harness `0.2.x`: the card reads and writes its namespace
 * through `ctx.configForms` (`ConfigForm`), replacing the removed
 * `ctx.settingsScope` service.
 *
 * @module dsh-web-search-plugin/client
 */
window.__ModuleLoader__.load({
	id: "dsh-web-search-plugin",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let _deepseek_ai_dsh_client_store = require("@deepseek-ai/dsh-client-store");

		/** Settings namespace of this plugin. */
		const NS = "dsh-web-search-plugin";
		const API_NS = "web-deepseek-api";
		const API_SEARCH = "deepseek-search-api";
		const API_FETCH = "deepseek-fetch-api";
		/**
		 * Card value for "follow the conversation model": leaves `web.searchProvider`
		 * unset, so Harness `0.2.2-rc.5` routes DeepSeek model requests to the in-box
		 * `deepseek-official` provider and every other route to `deepseek-search-api`.
		 */
		const AUTO = "__auto__";
		/** The in-box DeepSeek provider's settings namespace; the card's DeepSeek rows read and write it. */
		const LEGACY_NS = "web-search-deepseek";
		/** Card fields bound to the in-box provider's keys. */
		const LEGACY_FIELDS = {
			deepseekApiKeyEnv: "apiKeyEnv",
			deepseekBaseURL: "baseURL",
			deepseekModel: "model",
			deepseekMaxTokens: "maxTokens",
			deepseekMaxUses: "maxUses"
		};
		const API_FIELDS = { webApiKey: "apiKey", webApiKeyEnv: "apiKeyEnv", webApiBaseURL: "baseURL", webApiCount: "count" };
		/**
		 * The same card fields against the per-capability `web-deepseek-api`
		 * schema that replaced `apiKey` / `apiKeyEnv` / `baseURL` in DSH
		 * `0.2.2-rc.2`. One card field can feed several keys: the card keeps a
		 * single credential and endpoint for Search and Fetch, so a write fans
		 * out to both capabilities and a read takes the first present key.
		 */
		const API_FIELDS_SPLIT = {
			webApiKeyEnv: ["searchApiKeyEnv", "fetchApiKeyEnv"],
			webApiBaseURL: ["searchBaseURL", "fetchBaseURL"],
			webApiCount: ["count"],
			webApiSearchBilling: ["searchBilling"],
			webApiFetchBilling: ["fetchBilling"]
		};
		/**
		 * Which `web-deepseek-api` schema the Host serves.
		 * `searchBilling` carries a schema default, so a ready section always
		 * answers it; the pre-rc.2 schema has no such field.
		 * @param snapshot - the `web-deepseek-api` config-form snapshot.
		 * @returns true for the per-capability schema.
		 */
		function splitApiSchema(snapshot) {
			const value = snapshot?.value;
			return value !== void 0 && value !== null && Object.hasOwn(value, "searchBilling");
		}
		/** Combine public ConfigForms; save parameters before switching providers.
		 * Each namespace has its own revision. Refusal retains the page's draft;
		 * previously accepted namespaces are not rolled back over concurrent edits.
		 */
		function combinedScope(forms) {
			const plugin = forms.get(NS), web = forms.get("web"), api = forms.get(API_NS), legacy = forms.get(LEGACY_NS);
			/** Namespace keys one card field addresses on the schema in force. */
			const apiKeys = (field, split) => split
				? API_FIELDS_SPLIT[field] ?? []
				: API_FIELDS[field] === void 0 ? [] : [API_FIELDS[field]];
			const apiFieldNames = (split) => Object.keys(split ? API_FIELDS_SPLIT : API_FIELDS);
			const merge = (p, w, a, split, following) => {
				const value = { ...p, fetchProvider: w?.fetchProvider ?? "http" };
				if (following) value.provider = AUTO;
				else if (w?.searchProvider === "deepseek-official") value.provider = "deepseek-official";
				else if (w?.searchProvider === API_SEARCH) value.provider = API_SEARCH;
				for (const field of apiFieldNames(split)) {
					for (const key of apiKeys(field, split)) {
						if (a === void 0 || !Object.hasOwn(a, key)) continue;
						value[field] = a[key];
						break;
					}
				}
				return value;
			};
			const mergeUser = (p, w, a, split, following) => {
				const user = { ...p.user };
				for (const field of apiFieldNames(split)) {
					const key = apiKeys(field, split).find((candidate) => Object.hasOwn(a.user ?? {}, candidate));
					if (key !== void 0) user[field] = a.user[key];
				}
				if (Object.hasOwn(w.user ?? {}, "fetchProvider")) user.fetchProvider = w.user.fetchProvider;
				if (following) user.provider = AUTO;
				else if (w.user?.searchProvider === API_SEARCH) user.provider = API_SEARCH;
				return user;
			};
			/**
			 * Undo the plugin writes a refused save left behind, restoring the
			 * engine the card still shows.
			 * @param applied - the plugin operations that landed.
			 * @param before - the plugin namespace's user layer from before the save.
			 * @throws when the namespace cannot be restored, naming the engine
			 * searches now reach.
			 */
			const revertPlugin = async (applied, before) => {
				const undo = applied.map(({ path }) => Object.hasOwn(before, path[0])
					? { op: "set", path, value: before[path[0]] }
					: { op: "unset", path });
				if (await plugin.mutate(undo, plugin.getSnapshot().revision) === true) return;
				const routed = web.getSnapshot().value?.searchProvider;
				const engine = plugin.getSnapshot().value?.provider ?? "deepseek-official";
				const provider = routed === void 0 ? AUTO : routed === "dsh-web-search" ? engine : routed;
				const failure = new Error(`web search now runs on ${provider} after a failed save`);
				failure.routing = { provider };
				throw failure;
			};
			return {
				getSnapshot() {
					const p = plugin.getSnapshot(), w = web.getSnapshot(), a = api.getSnapshot();
					const l = legacy.getSnapshot();
					const split = splitApiSchema(a);
					const autoAvailable = l.status === "ready";
					const following = autoAvailable && w.status === "ready" && w.value?.searchProvider === void 0;
					// DeepSeek rows belong to the in-box provider's namespace. A user value
					// there wins; a value this card previously stored on its own namespace
					// stays visible until the next save carries it over.
					const overlay = (target, layer) => {
						if (!autoAvailable) return target;
						const next = { ...target };
						for (const [field, key] of Object.entries(LEGACY_FIELDS)) {
							const alias = SUPPLIER_CONFIG_ALIASES[field];
							const declared = next[field] !== void 0 ? next[field] : alias !== void 0 ? next[alias] : void 0;
							if (layer === "user") {
								if (Object.hasOwn(l.user ?? {}, key)) next[field] = l.user[key];
							} else if (layer === "base") {
								next[field] = l.base?.[key];
							} else if (Object.hasOwn(l.user ?? {}, key)) {
								next[field] = l.value?.[key];
							} else if (declared === void 0) {
								next[field] = l.value?.[key];
							}
						}
						return next;
					};
					return { ...p, value: overlay(merge(p.value, w.value, a.value, split, following), "value"),
						base: overlay(merge(p.base, w.base, a.base, split, false), "base"),
						user: overlay(mergeUser(p, w, a, split, following), "user"),
						revision: { plugin: p.revision, api: a.revision, web: w.revision, legacy: l.revision },
						apiAvailable: a.status === "ready" && w.status === "ready",
						apiWritable: a.writable && w.writable,
						apiSplit: split,
						selectionAvailable: w.status === "ready", selectionWritable: w.writable,
						autoAvailable, following,
						autoMissing: w.status === "ready" && !autoAvailable
							&& (w.value?.searchProvider === void 0 || w.value?.searchProvider === "deepseek-official"),
						searchProvider: w.value?.searchProvider };
				},
				subscribe(listener) {
					const stops = [plugin, web, api, legacy].map(scope => scope.subscribe(listener));
					return () => stops.forEach(stop => stop());
				},
				async mutate(ops, revisions) {
					const split = splitApiSchema(api.getSnapshot());
					const groups = { plugin: [], api: [], legacy: [], web: [] };
					const legacySnapshot = legacy.getSnapshot();
					const legacyReady = legacySnapshot.status === "ready";
					const current = plugin.getSnapshot().value ?? {};
					const webProvider = web.getSnapshot().value?.searchProvider;
					const arrivingAuto = ops.some(op => op.path[0] === "provider" && op.op === "set" && op.value === AUTO);
					// A profile pinned to this plugin's id with the Messages backend predates
					// the in-box pin; the next save moves it onto `deepseek-official`.
					const migrating = arrivingAuto
						|| (current.provider === "deepseek-official" && webProvider === "dsh-web-search");
					for (const op of ops) {
						const field = op.path[0];
						const keys = apiKeys(field, split);
						if (keys.length > 0) {
							for (const key of keys) groups.api.push({ ...op, path: [key] });
						} else if (field === "fetchProvider") groups.web.push(op);
						else if (field === "provider") {
							if (op.op === "set" && op.value === AUTO) continue;
							if (op.op === "set" && op.value === API_SEARCH) groups.web.push({ op: "set", path: ["searchProvider"], value: API_SEARCH });
							else if (op.op === "set" && op.value === "deepseek-official") groups.web.push({ op: "set", path: ["searchProvider"], value: "deepseek-official" });
							else {
								groups.plugin.push(op);
								groups.web.push({ op: "set", path: ["searchProvider"], value: "dsh-web-search" });
							}
						} else if (LEGACY_FIELDS[field] !== void 0) {
							groups.legacy.push({ ...op, path: [LEGACY_FIELDS[field]] });
						} else groups.plugin.push(op);
					}
					if (arrivingAuto) groups.plugin.push({ op: "set", path: ["provider"], value: "deepseek-official" });
					if (arrivingAuto && !groups.web.some(op => op.path[0] === "searchProvider")) {
						groups.web.push({ op: "unset", path: ["searchProvider"] });
					}
					if (!arrivingAuto && migrating && !groups.web.some(op => op.path[0] === "searchProvider")) {
						groups.web.push({ op: "set", path: ["searchProvider"], value: "deepseek-official" });
					}
					const seed = legacyReady && (arrivingAuto || migrating || groups.legacy.length > 0);
					if (seed) {
						// The card owns these rows now: carry over values this profile still
						// stores on the plugin namespace, and leave the in-box defaults alone
						// for anything nobody set.
						const pluginUser = plugin.getSnapshot().user ?? {};
						for (const [field, key] of Object.entries(LEGACY_FIELDS)) {
							if (groups.legacy.some(op => op.path[0] === key)) continue;
							if (Object.hasOwn(legacySnapshot.user ?? {}, key)) continue;
							const alias = SUPPLIER_CONFIG_ALIASES[field];
							const declared = Object.hasOwn(pluginUser, field) || (alias !== void 0 && Object.hasOwn(pluginUser, alias));
							if (!declared) continue;
							const value = pluginUser[field] ?? (alias !== void 0 ? pluginUser[alias] : void 0);
							groups.legacy.push(value === void 0 || value === null || value === ""
								? { op: "unset", path: [key] }
								: { op: "set", path: [key], value });
						}
					}
					if (groups.web.some(op => op.op === "set" && [API_SEARCH, API_FETCH].includes(op.value)) && api.getSnapshot().status !== "ready") return false;
					for (const [name, scope] of [["plugin", plugin], ["api", api], ["legacy", legacy], ["web", web]]) {
						if (groups[name].length && (scope.getSnapshot().status !== "ready" || !scope.getSnapshot().writable)) return false;
					}
					// The Host routes a search to this plugin through `web`, but which
					// engine serves it is read from the plugin namespace. A plugin write
					// that outlives a refused save would send queries to the new engine
					// while the card reports failure, so it is undone again.
					const pluginUser = { ...plugin.getSnapshot().user };
					let pluginWritten = false;
					for (const [name, scope] of [["plugin", plugin], ["api", api], ["legacy", legacy], ["web", web]]) {
						if (groups[name].length === 0) continue;
						if (await scope.mutate(groups[name], revisions[name]) === true) {
							pluginWritten ||= name === "plugin";
							continue;
						}
						if (pluginWritten) await revertPlugin(groups.plugin, pluginUser);
						return false;
					}
					return true;
				},
				canWrite(plan) {
					const split = splitApiSchema(api.getSnapshot());
					const legacySnapshot = legacy.getSnapshot();
					const legacyWritable = legacySnapshot.status === "ready" && legacySnapshot.writable;
					const pinnedLegacy = plugin.getSnapshot().value?.provider === "deepseek-official"
						&& web.getSnapshot().value?.searchProvider === "dsh-web-search";
					return plan.every(item => {
						const field = item.field;
						const value = item.op?.value;
						if ([API_SEARCH, API_FETCH].includes(value) && (api.getSnapshot().status !== "ready" || !api.getSnapshot().writable)) return false;
						if (LEGACY_FIELDS[field] !== void 0) return legacyWritable;
						const scope = apiKeys(field, split).length > 0 ? api : field === "fetchProvider" ? web : plugin;
						const writable = scope.getSnapshot().status === "ready" && scope.getSnapshot().writable
							&& (field !== "provider" || (web.getSnapshot().status === "ready" && web.getSnapshot().writable));
						if (!writable) return false;
						const movesDeepSeek = field === "provider" && item.op?.op === "set" && (value === AUTO || value === "deepseek-official");
						return (!movesDeepSeek && !pinnedLegacy) || legacyWritable;
					});
				}
			};
		}
		// Mirrors lib/config.js; this client bundle has no host-module imports.
		const SUPPLIER_CONFIG_ALIASES = {
			tavilyApiKey: "apiKey",
			tavilyApiKeyEnv: "apiKeyEnv",
			tavilyBaseURL: "baseURL",
			tavilyMode: "mode",
			tavilySearchDepth: "searchDepth",
			tavilyIncludeAnswer: "includeAnswer",
			tavilyTopic: "topic",
			deepseekModel: "model",
			deepseekApiVersion: "apiVersion",
			deepseekMaxTokens: "maxTokens",
			deepseekMaxUses: "maxUses",
			braveCountry: "country",
			braveSearchLang: "searchLang",
			braveFreshness: "freshness",
			braveProxy: "proxy",
			scavioCountry: "country",
			scavioSearchLang: "searchLang"
		};
		const SUPPLIER_DEFAULTS = {
			webApiKeyEnv: "DEEPSEEK_API_KEY", webApiBaseURL: "https://api.deepseek.com/v1/tools", webApiCount: 10, fetchProvider: "http",
			deepseekModel: "deepseek-flash", deepseekApiVersion: "2023-06-01", deepseekMaxTokens: 4096, deepseekMaxUses: 5,
			tavilyMode: "keyless", tavilyApiKey: "", tavilyApiKeyEnv: "TAVILY_API_KEY", tavilyBaseURL: "",
			tavilySearchDepth: "basic", tavilyIncludeAnswer: true, tavilyTopic: "general",
			braveCountry: "", braveSearchLang: "", braveFreshness: "", braveProxy: "",
			scavioCountry: "", scavioSearchLang: ""
		};
		const supplierValue = (values, field) => values?.[field] ?? values?.[SUPPLIER_CONFIG_ALIASES[field]] ?? SUPPLIER_DEFAULTS[field];
		/** Built-in REST providers (mirrors `lib/providers.js`; browser bundle is self-contained). */
		const BUILTIN_REST_PROVIDERS = [
			{ id: "serper", name: "Serper", officialUrl: "https://serper.dev/", defaultBaseURL: "https://google.serper.dev", keyRequired: true, keyField: "serperApiKey", keyEnvField: "serperApiKeyEnv", baseURLField: "serperBaseURL" },
			{ id: "serpapi", name: "SerpApi", officialUrl: "https://serpapi.com/", defaultBaseURL: "https://serpapi.com", keyRequired: true, keyField: "serpapiApiKey", keyEnvField: "serpapiApiKeyEnv", baseURLField: "serpapiBaseURL" },
			{ id: "exa", name: "Exa", officialUrl: "https://dashboard.exa.ai/", defaultBaseURL: "https://api.exa.ai", keyRequired: true, keyField: "exaApiKey", keyEnvField: "exaApiKeyEnv", baseURLField: "exaBaseURL" },
			{ id: "searxng", name: "SearXNG", officialUrl: "https://docs.searxng.org/", defaultBaseURL: "https://searx.be", keyRequired: false, keyField: "", keyEnvField: "", baseURLField: "searxngBaseURL" },
			{ id: "scavio", name: "Scavio", officialUrl: "https://scavio.dev/", defaultBaseURL: "https://api.scavio.dev", keyRequired: true, keyField: "scavioApiKey", keyEnvField: "scavioApiKeyEnv", baseURLField: "scavioBaseURL" },
			{ id: "firecrawl", name: "Firecrawl", officialUrl: "https://firecrawl.dev/", defaultBaseURL: "https://api.firecrawl.dev", keyRequired: true, keyField: "firecrawlApiKey", keyEnvField: "firecrawlApiKeyEnv", baseURLField: "firecrawlBaseURL" }
		];
		/** Find a built-in REST provider by id. */
		function builtinRest(id) {
			for (const entry of BUILTIN_REST_PROVIDERS) if (entry.id === id) return entry;
			return void 0;
		}
		/** Find a built-in REST provider by its literal key field name. */
		function builtinRestByKeyField(field) {
			for (const entry of BUILTIN_REST_PROVIDERS) if (entry.keyField === field) return entry;
			return void 0;
		}
		/**
		 * Where each provider issues its keys. The REST rows carry their own
		 * `officialUrl`; the three with dedicated branches are listed here so every
		 * engine gets the same "get an API key" affordance.
		 */
		const KEY_CONSOLE_URLS = {
			"deepseek-official": "https://platform.deepseek.com/",
			tavily: "https://app.tavily.com/",
			brave: "https://api-dashboard.search.brave.com/"
		};
		/** The console URL for the active engine, when it issues keys. */
		function keyConsoleUrl(provider, restMeta) {
			if (restMeta !== void 0) return restMeta.keyRequired ? restMeta.officialUrl : "";
			return KEY_CONSOLE_URLS[provider] ?? "";
		}
		/**
		 * The "get an API key" link every key-issuing engine shows.
		 * @param t - the card's locale reader.
		 * @param provider - the active engine id.
		 * @param restMeta - the engine's metadata row, when it has one.
		 * @param keyed - Tavily only: whether it is in keyed mode.
		 * @returns the link element, or null when the engine issues no keys.
		 */
		function keyConsoleLink(t, provider, restMeta, keyed) {
			// Tavily's keyless mode needs no key, so it gets no console link.
			if (provider === "tavily" && keyed !== true) return null;
			const url = keyConsoleUrl(provider, restMeta);
			if (url === "") return null;
			return react.createElement("a", {
				href: url,
				target: "_blank",
				rel: "noopener noreferrer",
				className: "dshws_field_hint",
				style: { color: "var(--dsw-alias-brand-primary,#3b82f6)", textDecoration: "none", padding: "8px 0", display: "inline-block" }
			}, t("getKey") + " ↗");
		}
		/** Credential reference Tavily keyed mode resolves when the section names none. */
		const DEFAULT_TAVILY_KEY_REF = "TAVILY_API_KEY";
		/** Credential reference Brave resolves when the section names none. */
		const DEFAULT_BRAVE_KEY_REF = "BRAVE_API_KEY";
		/** Credential reference DeepSeek resolves when the section names none. */
		const DEFAULT_DEEPSEEK_KEY_REF = "DEEPSEEK_API_KEY";
		/** Form field the Tavily write-only credential control stages under. */
		const TAVILY_API_KEY_FIELD = "tavilyApiKey";
		/** Form field the Brave write-only credential control stages under. */
		const BRAVE_API_KEY_FIELD = "braveApiKey";
		/** Form field the DeepSeek write-only credential control stages under. */
		const DEEPSEEK_API_KEY_FIELD = "deepseekApiKey";
		/** Form fields carrying literal API keys (write-only, staged under the credentials domain). */
		const REST_KEY_FIELDS = BUILTIN_REST_PROVIDERS.map((entry) => entry.keyField).filter((field) => field !== "");
		const SECRET_FIELDS = new Set([TAVILY_API_KEY_FIELD, BRAVE_API_KEY_FIELD, DEEPSEEK_API_KEY_FIELD, "webApiKey", ...REST_KEY_FIELDS]);
		const DRAFT_KEY = "dsh-web-search-plugin:settings-draft";

		function readDraft() {
			try {
				const raw = sessionStorage.getItem(DRAFT_KEY);
				if (!raw) return null;
				const parsed = JSON.parse(raw);
				if (parsed === null || typeof parsed !== "object" || parsed.staged === null || typeof parsed.staged !== "object") return null;
				return parsed;
			} catch {
				return null;
			}
		}
		function writeDraft(form) {
			try {
				const staged = {};
				for (const [field, edit] of form.staged) {
					if (SECRET_FIELDS.has(field)) continue;
					staged[field] = { text: String(edit?.text ?? ""), clear: edit?.clear === true };
				}
				if (Object.keys(staged).length === 0 && form.failed !== true) {
					sessionStorage.removeItem(DRAFT_KEY);
					return;
				}
				sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ staged, failed: form.failed === true }));
			} catch {
				/* private mode / quota */
			}
		}

		/** Locale bundles for the card. */
		const en = {
			nav: "Web search & fetch",
			provider: "Web search provider",
			providerTavily: "Tavily",
			providerParallelHint: "Free with rate limits. When selected and saved, web search queries are sent to Parallel. No account or API key required.",
			providerBrave: "Brave Search",
			providerDeepseek: "DeepSeek server-side search",
			providerAuto: "Follow the conversation model",
			providerAutoHint: "DeepSeek model requests use DeepSeek server-side search (no per-search charge, extra model tokens); every other model uses DeepSeek Search API. Picking an engine above pins it for every model.",
			deepseekOwnedHint: "These rows belong to the in-box DeepSeek provider: it runs DeepSeek model requests in follow mode, and every model when server-side search is pinned.",
			providerApi: "DeepSeek Search API",
			searchHeading: "Web search",
			fetchHeading: "Web fetch",
			fetchProvider: "Web fetch provider",
			fetchHttp: "Local fetch",
			fetchApi: "DeepSeek Fetch API",
			fetchOther: "Current custom provider: ",
			fetchHttpHint: "Free, and reaches your intranet and this machine. Cannot render pages that need JavaScript or a sign-in, and cannot read PDFs. Returned content still uses conversation tokens.",
			apiHint: "Direct API requests, without an auxiliary model call. Reading results still uses conversation tokens.",
			providerDeepseekHint: "No per-search charge, but every search uses extra model tokens. Requires a DeepSeek account or API key.",
			providerApiHint: "Costs money, paid by the account or API key chosen under Billing.",
			providerFetchApiHint: "Cannot reach your intranet or this machine. Costs money, paid by the account or API key chosen under Billing.",
			providerSearxngHint: "DuckDuckGo has no official search API. Point SearXNG at an instance that includes DuckDuckGo (most public ones do), or self-host one.",
			advanced: "Advanced settings",
			apiBase: "DeepSeek Search / Fetch API base URL",
			apiCount: "Results per search",
			apiCountHint: "Results returned per search, 1–50, default 10.",
			apiBillingMode: "Billing",
			apiBillingAuto: "Automatic",
			apiBillingAccount: "Signed-in DeepSeek account",
			apiBillingApiKey: "DeepSeek API key",
			apiBillingHint: "Follows the conversation's DeepSeek account or API key; with other models, uses the API key first, then the signed-in account.",
			apiBillingAccountHint: "Requires signing in to DeepSeek.",
			apiBillingApiKeyHint: "Uses the API key from the Models page; set one first.",
			apiBilling: "Search & Fetch guide ↗",
			credentialConflict: "Two different keys target the same credential reference. Use one key or separate references.",
			invalidApiCount: "Enter a whole number from 1 to 50, or leave blank for the default.",
			apiBaseHint: "Include the API prefix, e.g. https://api.deepseek.com/v1/tools. Written to both Search and Fetch; separate from the Messages endpoint.",
			apiRefHint: "Credential used when Billing is API key. Written to both Search and Fetch.",
			apiShared: "Uses the DeepSeek API configuration in the search section above.",
			apiUnavailable: "The Host must serve web and web-deepseek-api to enable the new APIs (DSH 0.2.1-rc.2 or compatible).",
			searchInactive: "Another search provider is selected in the Host. Choose an engine here to use this page's configuration.",
			autoUnavailable: "The Host does not compose the in-box DeepSeek provider, so neither follow mode nor DeepSeek server-side search can run. Choose an engine here so searches keep working.",
			partialFailed: "Save failed; some settings may already have been saved. Your draft is retained. Review and retry.",
			routingStuck: "Save failed and the previous engine could not be restored: web search now runs on {provider}, and queries go there until a save succeeds.",
			mode: "Auth mode",
			modeKeyless: "Keyless (free, rate-limited)",
			modeKeyed: "API key",
			apiKey: "API key",
			apiKeyHint: "Stored outside the settings file. Leave blank to keep the current key.",
			apiKeySet: "A key is configured.",
			apiKeyUnset: "No key set",
			apiKeyUnavailableHint: "Search is unavailable until a key is configured.",
			apiKeyEnv: "Credential reference",
			apiKeyEnvHint: "Name of the credential/env var resolved for keyed Tavily search.",
			braveApiKeyEnv: "Credential reference",
			braveApiKeyEnvHint: "Name of the credential/env var resolved for Brave search.",
			baseURL: "Endpoint",
			baseURLHint: "Leave blank to use the provider default.",
			braveBaseURL: "Endpoint",
			braveBaseURLHint: "Leave blank to use the Brave Search API default.",
			maxResults: "Max results",
			searchDepth: "Search depth",
			searchDepthBasic: "Basic (faster)",
			searchDepthAdvanced: "Advanced (slower, deeper)",
			includeAnswer: "Include answer",
			includeAnswerHint: "Request Tavily's generated answer text shown above the sources.",
			topic: "Topic",
			topicGeneral: "General",
			topicNews: "News",
			country: "Country",
			countryHint: "ISO 2-letter code (e.g. cn).",
			scavioCountryHint: "Country/region code accepted by Scavio (e.g. cn).",
			scavioSearchLangHint: "Language code accepted by Scavio (e.g. zh-CN).",
			searchLang: "Search language",
			searchLangHint: "e.g. zh-hans or en.",
			freshness: "Freshness",
			freshnessAny: "Any time",
			freshnessDay: "Past day",
			freshnessWeek: "Past week",
			freshnessMonth: "Past month",
			freshnessYear: "Past year",
			proxy: "Proxy",
			proxyPlaceholder: "Leave blank to inherit the DSH proxy settings.",
			deepseekApiKeyEnv: "Credential reference",
			deepseekApiKeyEnvHint: "Models on the DeepSeek account route use the signed-in account; every other request uses this API key (DEEPSEEK_API_KEY), shared with the Models page by default.",
			deepseekBaseURL: "Base URL",
			deepseekBaseURLHint: "Include the API prefix; leave blank to use the official endpoint. The program appends /messages.",
			model: "Model",
			modelHint: "Anthropic-format model name for the search request.",
			maxTokens: "Max tokens",
			maxTokensHint: "Upper bound on generated tokens for the search request.",
			maxUses: "Max searches per request",
			maxUsesHint: "Upper bound on server-side searches each Messages request may run; a positive integer, default 5.",
			getKey: "Get API key",
			ddgDisabled: "DuckDuckGo — use via SearXNG",
			save: "Save",
			saving: "Saving…",
			discard: "Discard",
			unsaved: "Unsaved",
			overridden: "Overridden",
			reset: "Restore default",
			saveFailed: "The deployment did not accept these values; they were left for you to correct.",
			savedToast: "✓ Settings saved and applied",
			nothingToSave: "No changes to save",
			invalidToast: "Fix the highlighted fields before saving.",
			readOnly: "This deployment stores settings read-only.",
			invalidNumber: "Enter a whole number of at least 1, or leave blank for the default.",
			invalidCredentialRef: "Use an environment variable name: letters, digits, and underscores; the first character must be a letter or underscore.",
			quotaTitle: "Quota",
			quotaPlan: "Plan {plan}",
			quotaUsed: "Used {used} / {limit}",
			quotaUsedOnly: "Used {used}",
			quotaRemaining: "{remaining} left",
			quotaUnlimited: "No published limit",
			quotaResets: "Resets {time}",
			quotaCycle: "Resets with the billing cycle",
			quotaBurst: "Burst {remaining}/{limit}",
			quotaBraveCapacity: "Capacity",
			quotaBraveRps: "{limit} requests per second",
			quotaBraveRpsWindow: "Per-second window",
			braveDefaultPlaceholder: "Leave blank for Brave's default.",
			quotaEmpty: "Usage appears after the next search.",
			quotaKeyedHint: "Keyed Tavily: local deductions vs periodic /usage, whichever is higher.",
			quotaBraveUnlimited: "No monthly request cap",
			quotaRefresh: "Refresh usage",
			quotaRefreshing: "Refreshing…",
			quotaError: "Usage unavailable: {error}",
			quotaWarn: "Remaining quota is low.",
			quotaDanger: "Remaining quota is critical.",
			quotaPaygo: "Pay-as-you-go {used}/{limit}"
		};
		/** Simplified Chinese copy. */
		const zh = {
			nav: "网页搜索与获取",
			provider: "网页搜索提供方",
			providerTavily: "Tavily",
			providerParallelHint: "免费使用，有速率限制。选择并保存后，网页搜索词会发送给 Parallel，无需账号或 API 密钥。",
			providerBrave: "Brave Search",
			providerDeepseek: "DeepSeek 服务端搜索",
			providerAuto: "跟随会话模型",
			providerAutoHint: "DeepSeek 模型的请求使用 DeepSeek 服务端搜索（搜索不按次收费，会额外消耗模型 token）；其他模型使用 DeepSeek Search API。选择上面的任一引擎会固定给所有模型使用。",
			deepseekOwnedHint: "以下参数属于内置 DeepSeek 提供方：跟随会话模型时它执行 DeepSeek 模型的搜索；固定为服务端搜索时所有模型都由它执行。",
			providerApi: "DeepSeek Search API",
			searchHeading: "网页搜索",
			fetchHeading: "网页获取",
			fetchProvider: "网页获取提供方",
			fetchHttp: "本机直接获取",
			fetchApi: "DeepSeek Fetch API",
			fetchOther: "当前自定义提供方：",
			fetchHttpHint: "免费，可访问内网和本机。不支持需要 JavaScript 或登录的页面，也不支持 PDF。返回内容仍占用主会话 token。",
			apiHint: "直接请求 API，不调用辅助模型。主模型阅读结果仍消耗 token。",
			providerDeepseekHint: "搜索不按次收费，每次搜索都会额外消耗模型 token。需要 DeepSeek 账号或 API Key。",
			providerApiHint: "会产生费用，由「计费方式」选定的账号或 API Key 支付。",
			providerFetchApiHint: "无法访问内网和本机。会产生费用，由「计费方式」选定的账号或 API Key 支付。",
			providerSearxngHint: "DuckDuckGo 没有官方搜索 API。请把 SearXNG 指向一个聚合了 DuckDuckGo 的实例（多数公共实例都有），或自建一个。",
			advanced: "高级设置",
			apiBase: "DeepSeek Search / Fetch API 基础地址",
			apiCount: "每次搜索结果数",
			apiCountHint: "每次搜索返回的结果条数，1–50，默认 10。",
			apiBillingMode: "计费方式",
			apiBillingAuto: "自动",
			apiBillingAccount: "已登录的 DeepSeek 账号",
			apiBillingApiKey: "DeepSeek API Key",
			apiBillingHint: "跟随当前会话的 DeepSeek 账号或 API Key；会话用其他模型时，优先用 API Key，没有则用已登录账号。",
			apiBillingAccountHint: "需要先登录 DeepSeek 账号。",
			apiBillingApiKeyHint: "使用「模型」页配置的 API Key，需要先配置。",
			apiBilling: "网页搜索与获取指南 ↗",
			credentialConflict: "两个不同密钥使用了同一凭据引用。请使用同一密钥，或分别设置引用名。",
			invalidApiCount: "请输入 1–50 的整数；留空表示使用默认值。",
			apiBaseHint: "填写含 API 前缀的地址，如 https://api.deepseek.com/v1/tools。同时写入 Search 与 Fetch，与 Messages 地址分别保存。",
			apiRefHint: "「计费方式」为 API Key 时使用的凭据；同时写入 Search 与 Fetch。",
			apiShared: "使用上方网页搜索区域中的 DeepSeek API 配置。",
			apiUnavailable: "新版 API 需要 Host 提供 web 与 web-deepseek-api 配置（DSH 0.2.1-rc.2 或兼容版本）。",
			searchInactive: "Host 当前选择了其他搜索提供方；请在此选择搜索引擎以启用本页面的配置。",
			autoUnavailable: "Host 未组合内置 DeepSeek 提供方，跟随会话模型与 DeepSeek 服务端搜索都无法运行；请在此选择一个引擎，否则搜索会失败。",
			partialFailed: "保存失败，部分设置可能已保存。草稿已保留，请核对后重试。",
			routingStuck: "保存失败，且未能恢复原有引擎：网页搜索当前由 {provider} 提供，保存成功前搜索词都会发往该引擎。",
			mode: "认证模式",
			modeKeyless: "Keyless（免费、限流）",
			modeKeyed: "API key",
			apiKey: "API Key",
			apiKeyHint: "不写入设置文件。留空表示保持当前密钥。",
			apiKeySet: "已配置密钥。",
			apiKeyUnset: "未配置密钥",
			apiKeyUnavailableHint: "未配置密钥前搜索不可用。",
			apiKeyEnv: "凭据引用名",
			apiKeyEnvHint: "keyed 模式解析的凭据/环境变量名。",
			braveApiKeyEnv: "凭据引用名",
			braveApiKeyEnvHint: "Brave 搜索解析的凭据/环境变量名。",
			baseURL: "接口地址",
			baseURLHint: "留空则使用提供方默认地址。",
			braveBaseURL: "接口地址",
			braveBaseURLHint: "留空则使用 Brave Search API 默认地址。",
			maxResults: "结果数量",
			searchDepth: "搜索深度",
			searchDepthBasic: "Basic（较快）",
			searchDepthAdvanced: "Advanced（较慢、更深）",
			includeAnswer: "包含摘要回答",
			includeAnswerHint: "请求 Tavily 生成摘要回答，显示在结果上方。",
			topic: "主题",
			topicGeneral: "通用",
			topicNews: "新闻",
			country: "国家/地区",
			countryHint: "ISO 两位码（如 cn）。",
			scavioCountryHint: "Scavio 支持的国家/地区码（如 cn）。",
			scavioSearchLangHint: "Scavio 支持的语言码（如 zh-CN）。",
			searchLang: "搜索语言",
			searchLangHint: "如 zh-hans、en。",
			freshness: "时效",
			freshnessAny: "不限",
			freshnessDay: "过去一天",
			freshnessWeek: "过去一周",
			freshnessMonth: "过去一月",
			freshnessYear: "过去一年",
			proxy: "代理",
			proxyPlaceholder: "留空继承 DSH 全局代理设置",
			deepseekApiKeyEnv: "凭据引用名",
			deepseekApiKeyEnvHint: "账号模型发起的请求使用已登录账号；其他请求使用此 API Key（DEEPSEEK_API_KEY），默认与「模型」页共用。",
			deepseekBaseURL: "Base URL",
			deepseekBaseURLHint: "填写含 API 前缀的地址；留空时使用官方地址；程序追加 /messages。",
			model: "模型",
			modelHint: "搜索请求使用的 Anthropic 格式模型名。",
			maxTokens: "最大 token",
			maxTokensHint: "搜索请求生成 token 的上限。",
			maxUses: "单次请求最多搜索次数",
			maxUsesHint: "每次 Messages 请求允许的服务端搜索次数上限，须为正整数，默认 5。",
			getKey: "获取 API key",
			ddgDisabled: "DuckDuckGo — 请经 SearXNG 使用",
			save: "保存",
			saving: "保存中…",
			discard: "放弃修改",
			unsaved: "未保存",
			overridden: "已覆盖",
			reset: "恢复默认",
			saveFailed: "本部署没有接受这些值，已保留供你修改。",
			savedToast: "✓ 设置已保存并立即生效",
			nothingToSave: "没有需要保存的更改",
			invalidToast: "请先修正标红的字段再保存。",
			readOnly: "本部署的设置为只读。",
			invalidNumber: "请输入不小于 1 的整数；留空表示使用默认值。",
			invalidCredentialRef: "请使用环境变量名：仅含字母、数字和下划线，且以字母或下划线开头。",
			quotaTitle: "额度",
			quotaPlan: "计划 {plan}",
			quotaUsed: "已用 {used} / {limit}",
			quotaUsedOnly: "已用 {used}",
			quotaRemaining: "剩余 {remaining}",
			quotaUnlimited: "未公布限额",
			quotaResets: "{time} 重置",
			quotaCycle: "按计费周期重置",
			quotaBurst: "突发 {remaining}/{limit}",
			quotaBraveCapacity: "容量",
			quotaBraveRps: "{limit} 次/秒",
			quotaBraveRpsWindow: "每秒窗口",
			braveDefaultPlaceholder: "留空使用 Brave 默认。",
			quotaEmpty: "下次搜索后显示用量。",
			quotaKeyedHint: "Tavily keyed：本地扣费与定时 /usage 取较高值。",
			quotaBraveUnlimited: "月请求不限额",
			quotaRefresh: "刷新额度",
			quotaRefreshing: "刷新中…",
			quotaError: "额度不可用：{error}",
			quotaWarn: "剩余额度偏低。",
			quotaDanger: "剩余额度告急。",
			quotaPaygo: "按量 {used}/{limit}"
		};

		const MAX_RESULTS_CAP = 20;
		/** A whole-number field spec: empty draft clears; non-digits block save; max is clamped. */
		function numberField(field, bounds) {
			return {
				field,
				format: (value) => typeof value === "number" ? String(value) : "",
				parse: (text) => {
					const trimmed = text.trim();
					if (trimmed === "") return { kind: "clear" };
					if (!/^[0-9]+$/u.test(trimmed)) return void 0;
					let parsed = Number(trimmed);
					if (!Number.isInteger(parsed) || parsed < 1) return void 0;
					if (bounds?.strict && ((bounds.min != null && parsed < bounds.min) || (bounds.max != null && parsed > bounds.max))) return void 0;
					if (bounds?.min != null && parsed < bounds.min) parsed = bounds.min;
					if (bounds?.max != null && parsed > bounds.max) parsed = bounds.max;
					return { kind: "set", value: parsed };
				}
			};
		}
		/** A free-text field spec: empty draft clears. */
		function textField(field) {
			return {
				field,
				format: (value) => typeof value === "string" ? value : "",
				parse: (text) => {
					const trimmed = text.trim();
					return trimmed === "" ? { kind: "clear" } : { kind: "set", value: trimmed };
				}
			};
		}
		function credentialField(field) {
			return {
				field,
				format: (value) => typeof value === "string" ? value : "",
				parse: (text) => {
					const trimmed = text.trim();
					if (trimmed === "") return { kind: "clear" };
					return /^[A-Za-z_][A-Za-z0-9_]*$/u.test(trimmed) ? { kind: "set", value: trimmed } : void 0;
				}
			};
		}
		/** A choice field spec: staged as its raw string. */
		function choiceField(field) {
			return {
				field,
				format: (value) => typeof value === "string" ? value : "",
				parse: (text) => text.trim() === "" ? { kind: "clear" } : { kind: "set", value: text.trim() }
			};
		}
		/** A boolean field spec: a checkbox draft sets or clears. */
		function booleanField(field) {
			return {
				field,
				format: (value) => value === true ? "true" : "",
				parse: (text) => text === "true" ? { kind: "set", value: true } : { kind: "clear" }
			};
		}

		/**
		 * Staged form over the `dsh-web-search-plugin` settings namespace.
		 * Write-only credential fields have no section
		 * spec and are written through the credentials domain.
		 */
		var SearchCardForm = class {
			constructor(scope, remote) {
				this.scope = scope;
				this.remote = remote;
				this.specs = new Map([
					choiceField("fetchProvider"),
					credentialField("webApiKeyEnv"),
					textField("webApiBaseURL"),
					numberField("webApiCount", { min: 1, max: 50, strict: true }),
					choiceField("webApiSearchBilling"),
					choiceField("webApiFetchBilling"),
					choiceField("provider"),
					choiceField("tavilyMode"),
					numberField("maxResults", { min: 1, max: MAX_RESULTS_CAP }),
					credentialField("tavilyApiKeyEnv"),
					textField("tavilyBaseURL"),
					choiceField("tavilySearchDepth"),
					choiceField("tavilyTopic"),
					booleanField("tavilyIncludeAnswer"),
					credentialField("braveApiKeyEnv"),
					textField("braveBaseURL"),
					textField("braveCountry"),
					textField("braveSearchLang"),
					choiceField("braveFreshness"),
					textField("braveProxy"),
					credentialField("deepseekApiKeyEnv"),
					textField("deepseekBaseURL"),
					textField("deepseekModel"),
					numberField("deepseekMaxTokens", { min: 1 }),
					numberField("deepseekMaxUses", { min: 1 }),
					credentialField("serperApiKeyEnv"),
					textField("serperBaseURL"),
					credentialField("serpapiApiKeyEnv"),
					textField("serpapiBaseURL"),
					credentialField("exaApiKeyEnv"),
					textField("exaBaseURL"),
					textField("searxngBaseURL"),
					credentialField("scavioApiKeyEnv"),
					textField("scavioBaseURL"),
					textField("scavioCountry"),
					textField("scavioSearchLang"),
					credentialField("firecrawlApiKeyEnv"),
					textField("firecrawlBaseURL")
				].map((spec) => [spec.field, spec]));
				this.staged = new Map();
				this.saving = false;
				this.failed = false;
				this.credential = { ref: "", configured: false, writable: true };
				this.apiCredential = { ref: "", configured: false, writable: true };
				this.toastKey = null;
				this.toastTimer = 0;
				/** Set when a refused save could not be undone; names the engine searches now reach. */
				this.routing = null;
				this.listeners = new Set();
				const draft = readDraft();
				if (draft?.staged) {
					for (const [oldField, edit] of Object.entries(draft.staged)) {
						const field = Object.entries(SUPPLIER_CONFIG_ALIASES).find(([name, legacy]) => !name.startsWith("scavio") && legacy === oldField)?.[0] ?? oldField;
						if (field !== oldField && Object.hasOwn(draft.staged, field)) continue;
						if (!this.specs.has(field) || edit === null || typeof edit !== "object") continue;
						this.staged.set(field, { text: String(edit.text ?? ""), clear: edit.clear === true });
					}
					if (draft.failed === true) this.failed = true;
				}
				this.unsubscribe = scope.subscribe(() => {
					this.publish();
				});
				this.readCredential();
			}
			bind(project) {
				const store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)(project());
				this.listeners.add(() => {
					store.set(project());
				});
				return store;
			}
			shell() {
				const snapshot = this.scope.getSnapshot();
				const plan = this.plan();
				return {
					available: snapshot.status === "ready",
					writable: snapshot.writable,
					dirty: plan.length > 0,
					invalid: plan.some((item) => item.invalid === true),
					saving: this.saving,
					failed: this.failed,
					apiAvailable: snapshot.apiAvailable,
					apiWritable: snapshot.apiWritable,
					apiSplit: snapshot.apiSplit === true,
					selectionAvailable: snapshot.selectionAvailable,
					selectionWritable: snapshot.selectionWritable,
					autoAvailable: snapshot.autoAvailable === true,
					following: snapshot.following === true,
					autoMissing: snapshot.autoMissing === true,
					searchInactive: snapshot.searchProvider && !["dsh-web-search", API_SEARCH].includes(snapshot.searchProvider),
					toastKey: this.toastKey,
					routing: this.routing
				};
			}
			field(field) {
				const staged = this.staged.get(field);
				if (SECRET_FIELDS.has(field)) return {
					text: staged?.text ?? "",
					overridden: false,
					invalid: false
				};
				const spec = this.specs.get(field);
				if (staged === void 0) return {
					text: spec.format(this.sectionValue(field)),
					overridden: this.stored(field),
					invalid: false
				};
				const write = staged.clear ? { kind: "clear" } : spec.parse(staged.text);
				return {
					text: staged.text,
					overridden: write?.kind === "set",
					invalid: write === void 0
				};
			}
			plan() {
				const plan = [];
				for (const [field, staged] of this.staged) {
					if (SECRET_FIELDS.has(field)) {
						const value = staged.text.trim();
						if (value !== "") plan.push({ field, credential: () => this.writeKey(field, value) });
						continue;
					}
					const spec = this.specs.get(field);
					if (staged.clear) {
						if (this.stored(field)) plan.push({ field, op: { op: "unset", path: [field] } });
						continue;
					}
					if (staged.text === spec.format(this.sectionValue(field)) && !(field === "provider" && this.snapshotOf().searchProvider && this.snapshotOf().searchProvider !== (staged.text === API_SEARCH ? API_SEARCH : "dsh-web-search"))) continue;
					const write = spec.parse(staged.text);
					if (write === void 0) plan.push({ field, invalid: true });
					else if (write.kind === "clear") plan.push({ field, op: { op: "unset", path: [field] } });
					else plan.push({ field, op: { op: "set", path: [field], value: write.value } });
				}
				return plan;
			}
			showToast(key) {
				this.toastKey = key;
				if (this.toastTimer) clearTimeout(this.toastTimer);
				this.toastTimer = setTimeout(() => {
					this.toastKey = null;
					this.toastTimer = 0;
					this.publish();
				}, 2500);
				this.publish();
			}
			async save() {
				const plan = this.plan();
				if (this.saving) return;
				if (plan.length === 0) {
					this.showToast("nothing");
					return;
				}
				if (plan.some((item) => item.invalid === true)) {
					this.showToast("invalid");
					return;
				}
				if (this.scope.canWrite && !this.scope.canWrite(plan)) {
					this.failed = true;
					this.showToast("failed");
					return;
				}
				const revision = this.snapshotOf().revision;
				const credentials = plan.filter((item) => item.credential !== void 0);
				const keysByRef = new Map();
				for (const item of credentials) {
					const ref = this.keyRef(item.field), value = this.staged.get(item.field).text.trim();
					if (keysByRef.has(ref) && keysByRef.get(ref) !== value) {
						this.showToast("credentialConflict");
						return;
					}
					keysByRef.set(ref, value);
				}
				const ops = plan.flatMap((item) => item.op === void 0 ? [] : [item.op]);
				for (const item of plan) {
					const legacy = SUPPLIER_CONFIG_ALIASES[item.field];
					if (item.op?.op !== "unset" || legacy === void 0 || !Object.hasOwn(this.userLayer() ?? {}, legacy)) continue;
					for (const [other, alias] of Object.entries(SUPPLIER_CONFIG_ALIASES)) {
						if (other === item.field || alias !== legacy || plan.some((entry) => entry.field === other) || this.snapshotOf().value?.[other] != null) continue;
						ops.push({ op: "set", path: [other], value: this.sectionValue(other) });
					}
					if (!ops.some((op) => op.op === "unset" && op.path[0] === legacy)) ops.push({ op: "unset", path: [legacy] });
				}
				for (const item of credentials) {
					// Override even an inherited literal key; unsetting could expose it again.
					if (!ops.some((op) => op.path[0] === item.field)) ops.push({ op: "set", path: [item.field], value: "" });
				}
				this.saving = true;
				this.failed = false;
				this.routing = null;
				this.publish();
				let landed = true;
				try {
					for (const item of credentials) {
						if (!await item.credential()) { landed = false; break; }
					}
					if (landed && ops.length > 0) landed = await this.scope.mutate(ops, revision) === true;
				} catch (saveFailure) {
					landed = false;
					// A save that could not be undone leaves searches on another engine.
					if (saveFailure?.routing !== void 0) this.routing = saveFailure.routing;
				}
				if (landed) this.staged.clear();
				this.saving = false;
				this.failed = !landed;
				this.showToast(landed ? "saved" : this.routing !== null ? "routing" : "failed");
				if (landed) void usageStore.sync();
			}
			actions() {
				return {
					edit: (field, text) => {
						if (this.saving) return;
						this.stage(field, { text, clear: false });
					},
					resetField: (field) => {
						if (this.saving) return;
						this.stage(field, { text: this.baseText(field), clear: true });
					},
					save: () => {
						this.save();
					},
					discard: () => {
						if (this.saving) return;
						if (this.staged.size === 0 && !this.failed) return;
						this.staged.clear();
						this.failed = false;
						this.routing = null;
						this.publish();
					}
				};
			}
			stage(field, edit) {
				this.staged.set(field, edit);
				this.failed = false;
				this.publish();
				if (field === "provider" || field === "fetchProvider" || field === "webApiKeyEnv" || field === "tavilyApiKeyEnv" || field === "braveApiKeyEnv" || field === "deepseekApiKeyEnv" || BUILTIN_REST_PROVIDERS.some((entry) => entry.keyEnvField === field)) this.readCredential();
			}
			snapshotOf() {
				return this.scope.getSnapshot();
			}
			sectionValue(field) {
				return supplierValue(this.snapshotOf().value, field);
			}
			baseText(field) {
				return this.specs.get(field).format(supplierValue(this.snapshotOf().base, field));
			}
			userLayer() {
				return this.snapshotOf().user;
			}
			stored(field) {
				const user = this.userLayer();
				return user !== void 0 && (Object.hasOwn(user, field) || Object.hasOwn(user, SUPPLIER_CONFIG_ALIASES[field]));
			}
			publish() {
				if (this.disposed) return;
				writeDraft(this);
				for (const listener of this.listeners) listener();
			}
			/** Draft-aware engine: staged `provider` wins over the saved section. */
			providerOf() {
				const declared = this.field("provider").text;
				if (declared === API_SEARCH || declared === "tavily" || declared === "parallel" || declared === "brave" || declared === "deepseek-official" || builtinRest(declared) !== void 0) return declared;
				return "deepseek-official";
			}
			credentialRef(field, fallback) {
				const staged = this.staged.get(field);
				const declared = staged === void 0
					? this.sectionValue(field)
					: staged.clear ? supplierValue(this.snapshotOf().base, field) : staged.text.trim();
				return typeof declared === "string" && declared.length > 0 ? declared : fallback;
			}
			tavilyRef() {
				return this.credentialRef("tavilyApiKeyEnv", DEFAULT_TAVILY_KEY_REF);
			}
			braveRef() {
				return this.credentialRef("braveApiKeyEnv", DEFAULT_BRAVE_KEY_REF);
			}
			deepseekRef() {
				return this.credentialRef("deepseekApiKeyEnv", DEFAULT_DEEPSEEK_KEY_REF);
			}
			/** The credential reference the currently visible engine uses. */
			refOf() {
				const provider = this.providerOf();
				if (provider === "parallel" && this.field("fetchProvider").text !== API_FETCH) return void 0;
				if (provider === API_SEARCH || provider === "parallel") return this.credentialRef("webApiKeyEnv", DEFAULT_DEEPSEEK_KEY_REF);
				if (provider === "brave") return this.braveRef();
				if (provider === "deepseek-official") return this.deepseekRef();
				const rest = builtinRest(provider);
				if (rest !== void 0 && rest.keyRequired) return this.restKeyRef(rest);
				return this.tavilyRef();
			}
			/** Credential reference for a built-in REST provider's key env field. */
			restKeyRef(rest) {
				const fallback = rest.id === "serper" ? "SERPER_API_KEY" : rest.id === "serpapi" ? "SERPAPI_API_KEY" : rest.id === "exa" ? "EXA_API_KEY" : rest.id === "scavio" ? "SCAVIO_API_KEY" : "FIRECRAWL_API_KEY";
				return this.credentialRef(rest.keyEnvField, fallback);
			}
			async readCredential() {
				const ref = this.refOf();
				if (ref === void 0) return;
				const apiRef = this.credentialRef("webApiKeyEnv", DEFAULT_DEEPSEEK_KEY_REF);
				if (this.apiCredential.ref !== apiRef) this.apiCredential = { ref: apiRef, configured: false, writable: true };
				if (ref !== this.credential.ref) {
					this.credential = { ref, configured: false, writable: true };
					this.publish();
				}
				let response;
				try {
					response = await this.remote.credentials.describe([...new Set([ref, apiRef])]);
				} catch (_credentialReadFailure) {
					return;
				}
				if (!response.ok || ref !== this.refOf()) return;
				if (apiRef === this.credentialRef("webApiKeyEnv", DEFAULT_DEEPSEEK_KEY_REF)) {
					const apiView = response.value[apiRef];
					this.apiCredential = { ref: apiRef, configured: apiView?.configured ?? false, writable: apiView?.writable ?? true };
				}
				const view = response.value[ref];
				const next = {
					ref,
					configured: view?.configured ?? false,
					writable: view?.writable ?? true
				};
				this.credential = next;
				this.publish();
			}
			refreshCredential(ref) {
				if (ref !== this.credential.ref && ref !== this.apiCredential.ref) return;
				this.readCredential();
			}
			keyRef(field) {
				let ref;
				if (field === BRAVE_API_KEY_FIELD) ref = this.braveRef();
				else if (field === "webApiKey") ref = this.credentialRef("webApiKeyEnv", DEFAULT_DEEPSEEK_KEY_REF);
				else if (field === DEEPSEEK_API_KEY_FIELD) ref = this.deepseekRef();
				else {
					const rest = builtinRestByKeyField(field);
					ref = rest !== void 0 ? this.restKeyRef(rest) : this.tavilyRef();
				}
				return ref;
			}
			async writeKey(field, value) {
				const ref = this.keyRef(field);
				try {
					const response = await this.remote.credentials.set(ref, value);
					if (!response.ok) return false;
				} catch (_credentialWriteFailure) {
					return false;
				}
				await this.readCredential();
				return true;
			}
			dispose() {
				this.disposed = true;
				this.unsubscribe();
				this.listeners.clear();
				if (this.toastTimer) clearTimeout(this.toastTimer);
			}
		};

		/** Bridges the plugin scope and the credentials domain onto the card. */
		var SearchCardController = class {
			constructor(scope, remote) {
				this.scope = scope;
				this.remote = remote;
				this.form = new SearchCardForm(scope, remote);
				this.store = this.form.bind(() => this.projection());
				this.unsubscribe = scope.subscribe(() => {
					this.form.readCredential();
				});
			}
			projection() {
				return {
					...this.form.shell(),
					fetchProvider: this.form.field("fetchProvider"),
					webApiKey: this.form.field("webApiKey"),
					webApiKeyEnv: this.form.field("webApiKeyEnv"),
					webApiBaseURL: this.form.field("webApiBaseURL"),
					webApiCount: this.form.field("webApiCount"),
					webApiSearchBilling: this.form.field("webApiSearchBilling"),
					webApiFetchBilling: this.form.field("webApiFetchBilling"),
					webApiKeyConfigured: this.form.apiCredential.configured,
					webApiKeyWritable: this.form.apiCredential.writable,
					provider: this.form.field("provider"),
					tavilyMode: this.form.field("tavilyMode"),
					tavilyApiKey: this.form.field(TAVILY_API_KEY_FIELD),
					tavilyApiKeyEnv: this.form.field("tavilyApiKeyEnv"),
					tavilyBaseURL: this.form.field("tavilyBaseURL"),
					maxResults: this.form.field("maxResults"),
					tavilySearchDepth: this.form.field("tavilySearchDepth"),
					tavilyIncludeAnswer: this.form.field("tavilyIncludeAnswer"),
					tavilyTopic: this.form.field("tavilyTopic"),
					braveApiKey: this.form.field(BRAVE_API_KEY_FIELD),
					braveApiKeyEnv: this.form.field("braveApiKeyEnv"),
					braveBaseURL: this.form.field("braveBaseURL"),
					braveCountry: this.form.field("braveCountry"),
					braveSearchLang: this.form.field("braveSearchLang"),
					braveFreshness: this.form.field("braveFreshness"),
					braveProxy: this.form.field("braveProxy"),
					deepseekApiKey: this.form.field(DEEPSEEK_API_KEY_FIELD),
					deepseekApiKeyEnv: this.form.field("deepseekApiKeyEnv"),
					deepseekBaseURL: this.form.field("deepseekBaseURL"),
					deepseekModel: this.form.field("deepseekModel"),
					deepseekMaxTokens: this.form.field("deepseekMaxTokens"),
					deepseekMaxUses: this.form.field("deepseekMaxUses"),
					serperApiKey: this.form.field("serperApiKey"),
					serperApiKeyEnv: this.form.field("serperApiKeyEnv"),
					serperBaseURL: this.form.field("serperBaseURL"),
					serpapiApiKey: this.form.field("serpapiApiKey"),
					serpapiApiKeyEnv: this.form.field("serpapiApiKeyEnv"),
					serpapiBaseURL: this.form.field("serpapiBaseURL"),
					exaApiKey: this.form.field("exaApiKey"),
					exaApiKeyEnv: this.form.field("exaApiKeyEnv"),
					exaBaseURL: this.form.field("exaBaseURL"),
					searxngBaseURL: this.form.field("searxngBaseURL"),
					scavioApiKey: this.form.field("scavioApiKey"),
					scavioApiKeyEnv: this.form.field("scavioApiKeyEnv"),
					scavioBaseURL: this.form.field("scavioBaseURL"),
					scavioCountry: this.form.field("scavioCountry"),
					scavioSearchLang: this.form.field("scavioSearchLang"),
					firecrawlApiKey: this.form.field("firecrawlApiKey"),
					firecrawlApiKeyEnv: this.form.field("firecrawlApiKeyEnv"),
					firecrawlBaseURL: this.form.field("firecrawlBaseURL"),
					apiKeyConfigured: this.form.credential.configured,
				apiKeyWritable: this.form.credential.writable,
				toastKey: this.form.toastKey
			};
		}
			inject() {
				return {
					hooks: { pluginSearchCard: this.store },
					...this.form.actions()
				};
			}
		};

		/** Row style: one labelled field with optional override badge and restore-default. */
		const fieldRow = (label, hint, children, meta) => react.createElement("div", { className: "dshws_field" },
			react.createElement("div", { className: "dshws_field_head" },
				react.createElement("label", { className: "dshws_field_label", htmlFor: children?.props?.id }, label),
				meta?.overridden ? react.createElement("span", { className: "dshws_field_badges" },
					react.createElement("span", { className: "dshws_badge" }, meta.t("overridden")),
					react.createElement("button", { type: "button", className: "dshws_reset", disabled: meta.disabled === true, onClick: meta.onReset }, meta.t("reset"))) : null),
			children,
			meta?.invalid ? react.createElement("p", { className: "dshws_field_error" }, meta.t(meta.errorKey ?? "invalidNumber")) : hint ? react.createElement("p", { className: "dshws_field_hint" }, hint) : null);
		const pair = (left, right) => {
			if (!left && !right) return null;
			if (!left) return right;
			if (!right) return left;
			return react.createElement("div", { className: "dshws_pair" }, left, right);
		};
		const controlStyle = { border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-3)", height: "34px", font: "inherit", color: "var(--dsw-alias-label-primary)", borderRadius: "8px", padding: "0 12px", fontSize: "13px", lineHeight: "1.5", width: "100%", boxSizing: "border-box" };
		const textInput = (props) => react.createElement("input", { style: controlStyle, type: "text", ...props });
		const numberInput = (props) => react.createElement("input", {
			style: controlStyle,
			type: "text",
			inputMode: "numeric",
			pattern: "[0-9]*",
			autoComplete: "off",
			...props,
			onChange: (event) => {
				props.onChange?.({ target: { value: String(event.target.value ?? "").replace(/\D/g, "") } });
			}
		});
		const secretInput = (props) => react.createElement("input", { style: controlStyle, type: "password", autoComplete: "off", ...props });
		const selectInput = (props) => react.createElement("select", { style: controlStyle, ...props });
		const checkboxInput = (props) => react.createElement("input", { type: "checkbox", style: { width: "16px", height: "16px", accentColor: "var(--dsw-alias-brand-primary)" }, ...props });

		const CSS_ID = "dsh-web-search-plugin/styles.css#maxresults";
		const GLOBE_MASK = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill-rule='evenodd' d='M8 15A7 7 0 1 0 8 1a7 7 0 0 0 0 14zM2.1 8.75h2.55c.12 1.58.48 3 1 4.12A6.02 6.02 0 0 1 2.1 8.75zm8.25 4.12c.52-1.12.88-2.54 1-4.12H13.9a6.02 6.02 0 0 1-3.55 4.12zM13.9 7.25h-2.55c-.12-1.58-.48-3-1-4.12A6.02 6.02 0 0 1 13.9 7.25zM5.65 3.13c-.52 1.12-.88 2.54-1 4.12H2.1a6.02 6.02 0 0 1 3.55-4.12zM8 2.2c.82 1.12 1.36 2.82 1.5 4.95H6.5C6.64 5.02 7.18 3.32 8 2.2zm0 11.6c-.82-1.12-1.36-2.82-1.5-4.95h3C9.36 10.98 8.82 12.68 8 13.8z'/%3E%3C/svg%3E\") 50%/contain no-repeat";
		if (typeof document !== "undefined") {
			for (const old of document.querySelectorAll('style[data-plugin="dsh-web-search-plugin"]')) old.remove();
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-web-search-plugin";
			tag.dataset.pluginCss = CSS_ID;
			tag.textContent = [
				"@keyframes dshws-toast-in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}",
				".dshws_quota{border:1px solid var(--dsw-alias-border-l3,rgba(128,128,128,0.12));background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,0.04));border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;margin:4px 0 8px}",
				".dshws_quota_head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}",
				".dshws_quota_title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}",
				".dshws_quota_pct{font-variant-numeric:tabular-nums;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);background:transparent;border:none;padding:0;font:inherit;font-weight:600;cursor:pointer}",
				".dshws_quota_pct:disabled{cursor:wait;opacity:.7}",
				".dshws_quota_track{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,0.14));overflow:hidden}",
				".dshws_quota_fill{height:100%;border-radius:999px;background:var(--dsw-alias-state-success-primary,#10b981);transition:width .2s ease}",
				".dshws_quota_fill_warning{background:var(--dsw-alias-state-warn-primary,var(--dsw-alias-state-warning-primary,#f59e0b))}",
				".dshws_quota_fill_danger{background:var(--dsw-alias-state-error-primary,#ef4444)}",
				".dshws_quota_meta{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}",
				".dshws_quota_hint{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:1.45;margin:0}",
				".dshws_quota_alert{font-size:11.5px;margin:0;line-height:1.45}",
				".dshws_quota_alert_warning{color:var(--dsw-alias-state-warn-primary,#f59e0b)}",
				".dshws_quota_alert_danger{color:var(--dsw-alias-state-error-primary,#ef4444)}",
				".dshws_btn{appearance:none;font:inherit;cursor:pointer;border-radius:6px;padding:8px 16px;font-size:12.5px;font-weight:500;line-height:1.5;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;transition:filter .15s ease,opacity .15s ease}",
				".dshws_btn:disabled{cursor:not-allowed;opacity:.6}",
				".dshws_btn_primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#3b82f6));color:var(--dsw-alias-label-primary-foreground,#fff);font-weight:600}",
				".dshws_btn_primary:hover:not(:disabled){filter:brightness(1.12)}",
				".dshws_btn_secondary{background:var(--dsw-alias-button-tool-bar-fill,var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1)));color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2,var(--dsw-alias-border-secondary,rgba(128,128,128,.25)))}",
				".dshws_btn_secondary:hover:not(:disabled){background:var(--dsw-alias-button-tool-bar-hover,var(--dsw-alias-interactive-bg-active,rgba(128,128,128,.16)))}",
				".dshws_btn_outline{background:transparent;border-color:var(--dsw-alias-border-l2,var(--dsw-alias-border-secondary,rgba(128,128,128,.25)));color:var(--dsw-alias-label-secondary)}",
				".dshws_btn_outline:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1,rgba(128,128,128,.45));background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1))}",
				".dshws_toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:var(--dsw-alias-state-success-primary,#10b981);color:#fff;padding:8px 18px;border-radius:999px;box-shadow:var(--dsw-shadow-lv3,0 8px 24px rgba(0,0,0,.3));font-size:12.5px;font-weight:500;z-index:100000;animation:dshws-toast-in .2s ease-out}",
				".dshws_toast_error{background:var(--dsw-alias-state-error-primary,#ef4444)}",
				".dshws_toast_info{background:var(--dsw-alias-label-secondary,#6b7280)}",
				".dshws_card_header{display:flex;align-items:flex-start;gap:12px;padding:6px 0 2px}",
				".dshws_card_headText{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}",
				".dshws_card_name{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600;line-height:1.4}",
				".dshws_card_desc{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.5}",
				".dshws_pending{white-space:nowrap;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,0.12));color:var(--dsw-alias-label-secondary);border-radius:999px;flex:none;padding:1px 8px;font-size:11px;font-weight:500;line-height:17px}",
				".dshws_form{display:flex;flex-direction:column;gap:0}",
				".dshws_section_title{font-size:15px;font-weight:600;line-height:1.5;margin:20px 0 10px;color:var(--dsw-alias-label-primary)}",
				".dshws_field{display:flex;flex-direction:column;gap:4px;padding:10px 0;border-top:1px solid var(--dsw-alias-border-l2);min-width:0}",
				".dshws_field_head{display:flex;align-items:center;gap:8px}",
				".dshws_field_label{min-width:0;flex:1;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:1.5}",
				".dshws_field_badges{display:inline-flex;align-items:center;gap:8px;flex:none}",
				".dshws_field_hint{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:1.45}",
				".dshws_field_error{color:var(--dsw-alias-state-error-primary,#ef4444)!important;margin:0;font-size:12px;line-height:1.45;font-weight:500}",
				".dshws_pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:12px;border-top:1px solid var(--dsw-alias-border-l2)}",
				".dshws_pair>.dshws_field{border-top:none;padding:10px 0}",
				"@media(max-width:600px){.dshws_pair{grid-template-columns:minmax(0,1fr)}.dshws_pair>.dshws_field+.dshws_field{border-top:1px solid var(--dsw-alias-border-l2)}.dshws_field_hint{overflow-wrap:anywhere}}",
				".dshws_badge{white-space:nowrap;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,0.12));color:var(--dsw-alias-label-secondary);border-radius:999px;padding:1px 8px;font-size:11px;font-weight:500;line-height:17px}",
				".dshws_reset{appearance:none;font:inherit;color:var(--dsw-alias-label-secondary);cursor:pointer;background:transparent;border:none;padding:0;font-size:12px;line-height:1.5}",
				".dshws_reset:hover:not(:disabled){color:var(--dsw-alias-label-primary)}",
				".dshws_reset:disabled{cursor:default;opacity:.45}",
				".dshws_input_invalid{border-color:var(--dsw-alias-state-error-primary,#ef4444)!important}",
				"[data-dshws-nav]>[class*='_navIcon']{display:none}",
				"[data-dshws-nav]:before{content:'';background:currentColor;flex:none;width:16px;height:16px;-webkit-mask:" + GLOBE_MASK + ";mask:" + GLOBE_MASK + "}"
			].join("\n");
			document.head.appendChild(tag);
		}

		function interpolate(template, vars) {
			return String(template ?? "").replace(/\{(\w+)\}/g, (_, key) => vars[key] == null ? "" : String(vars[key]));
		}
		function tFill(t, key, vars) {
			return interpolate(t(key), vars);
		}
		function formatResetTime(ms) {
			if (!Number.isFinite(ms) || ms <= 0) return "—";
			const date = new Date(ms);
			return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
		}
		function usedPercent(used, limit) {
			if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(used)) return 0;
			return Math.max(0, Math.min(100, (100 * used) / limit));
		}
		function remainingLevel(used, limit) {
			if (!Number.isFinite(limit) || limit <= 0) return "unknown";
			const remainingPct = Math.max(0, (100 * (limit - used)) / limit);
			if (remainingPct <= 10) return "danger";
			if (remainingPct <= 20) return "warning";
			return "success";
		}

		const USAGE_POLL_MS = 15000;
		function createUsageClientStore() {
			let snap = { status: "idle", payload: null, refreshing: false };
			const listeners = new Set();
			const publish = () => {
				for (const listener of listeners) listener();
			};
			const load = async (force) => {
				if (force) {
					snap = { ...snap, refreshing: true };
					publish();
				}
				try {
					const response = await fetch(force ? "/dsh-web-search/usage?force=1" : "/dsh-web-search/usage", { cache: "no-store" });
					const payload = await response.json();
					snap = { status: "ok", payload, refreshing: false };
				} catch (error) {
					snap = { status: "error", payload: snap.payload, refreshing: false, error: String(error?.message ?? error) };
				}
				publish();
				return snap;
			};
			return {
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				getSnapshot() {
					return snap;
				},
				refresh: () => load(true),
				sync: () => load(false),
				start() {
					void load(false);
					const timer = setInterval(() => {
						void load(false);
					}, USAGE_POLL_MS);
					return () => clearInterval(timer);
				}
			};
		}
		const usageStore = createUsageClientStore();

		function QuotaBar(props) {
			const { name, used, limit, remainingText, resetText, level, onRefresh, refreshing, t, extra } = props;
			const pct = usedPercent(used, limit);
			const hasLimit = Number.isFinite(limit) && limit > 0;
			const fillClass = "dshws_quota_fill" + (level === "danger" ? " dshws_quota_fill_danger" : level === "warning" ? " dshws_quota_fill_warning" : "");
			return react.createElement("div", { className: "dshws_quota" },
				react.createElement("div", { className: "dshws_quota_head" },
					react.createElement("span", { className: "dshws_quota_title" }, name),
					react.createElement("button", {
						type: "button",
						className: "dshws_quota_pct",
						disabled: refreshing,
						title: refreshing ? t("quotaRefreshing") : t("quotaRefresh"),
						onClick: onRefresh
					}, hasLimit ? Math.round(pct) + "%" : (Number.isFinite(used) && used > 0 ? String(used) : "—"))),
				react.createElement("div", { className: "dshws_quota_track" },
					react.createElement("div", { className: fillClass, style: { width: (hasLimit ? pct : 0) + "%" } })),
				react.createElement("div", { className: "dshws_quota_meta" },
					react.createElement("span", null, remainingText),
					react.createElement("span", null, resetText)),
				level === "warning" || level === "danger"
					? react.createElement("p", { className: "dshws_quota_alert dshws_quota_alert_" + level }, t(level === "danger" ? "quotaDanger" : "quotaWarn"))
					: null,
				extra);
		}

		function QuotaCard(props) {
			const { t, provider, keyed } = props;
			const usage = react.useSyncExternalStore(usageStore.subscribe, usageStore.getSnapshot, usageStore.getSnapshot);
			const showTavily = provider === "tavily" && keyed;
			const showBrave = provider === "brave";
			if (!showTavily && !showBrave) return null;
			const payload = usage.payload;
			const refreshing = usage.refreshing === true;
			const onRefresh = (event) => {
				event.preventDefault();
				void usageStore.refresh();
			};
			if (showTavily) {
				const info = payload?.tavily;
				const error = info?.error || (usage.status === "error" ? usage.error : null);
				if (!info || info.fetchedAt === 0 && info.used === 0 && !error) {
					return react.createElement("div", { className: "dshws_quota" },
						react.createElement("div", { className: "dshws_quota_head" },
							react.createElement("span", { className: "dshws_quota_title" }, t("quotaTitle")),
							react.createElement("button", { type: "button", className: "dshws_quota_pct", disabled: refreshing, onClick: onRefresh }, refreshing ? t("quotaRefreshing") : t("quotaRefresh"))),
						react.createElement("p", { className: "dshws_quota_hint" }, t("quotaEmpty")),
						react.createElement("p", { className: "dshws_quota_hint" }, t("quotaKeyedHint")));
				}
				const used = Number(info.used) || 0;
				const limit = info.limit;
				const remaining = info.remaining;
				const level = remainingLevel(used, limit);
				const name = info.plan ? tFill(t, "quotaPlan", { plan: info.plan }) : t("quotaTitle");
				const remainingText = Number.isFinite(limit) && limit > 0
					? tFill(t, "quotaUsed", { used, limit }) + " · " + tFill(t, "quotaRemaining", { remaining: remaining ?? Math.max(0, limit - used) })
					: used > 0
						? tFill(t, "quotaUsedOnly", { used }) + " · " + t("quotaUnlimited")
						: t("quotaUnlimited");
				return react.createElement(QuotaBar, {
						name,
						used,
						limit,
						remainingText,
						resetText: t("quotaCycle"),
						level,
						onRefresh,
						refreshing,
						t,
						extra: [
							info.paygoUsed > 0 ? react.createElement("p", { className: "dshws_quota_hint", key: "paygo" }, tFill(t, "quotaPaygo", { used: info.paygoUsed, limit: info.paygoLimit ?? "—" })) : null,
							error ? react.createElement("p", { className: "dshws_quota_hint", key: "err" }, tFill(t, "quotaError", { error })) : react.createElement("p", { className: "dshws_quota_hint", key: "hint" }, t("quotaKeyedHint"))
						]
					});
			}
			const brave = payload?.brave;
			const monthly = brave?.monthly;
			const burst = brave?.burst;
			if (!monthly && !burst) {
				return react.createElement("div", { className: "dshws_quota" },
					react.createElement("span", { className: "dshws_quota_title" }, t("quotaTitle")),
					react.createElement("p", { className: "dshws_quota_hint" }, t("quotaEmpty")));
			}
			const monthlyCapped = Number.isFinite(monthly?.limit) && monthly.limit > 0;
			const primary = monthlyCapped ? monthly : (burst ?? monthly);
			const used = Number(primary.used) || 0;
			const limit = primary.limit;
			const remaining = primary.remaining;
			const level = remainingLevel(used, limit);
			return react.createElement(QuotaBar, {
					name: monthlyCapped ? t("quotaTitle") : t("quotaBraveCapacity"),
					used,
					limit,
					remainingText: monthlyCapped
						? tFill(t, "quotaUsed", { used, limit }) + " · " + tFill(t, "quotaRemaining", { remaining: remaining ?? Math.max(0, limit - used) })
						: tFill(t, "quotaBraveRps", { limit: limit ?? 0 }) + " · " + tFill(t, "quotaRemaining", { remaining: remaining ?? 0 }),
					resetText: monthlyCapped
						? tFill(t, "quotaResets", { time: formatResetTime(monthly.resetAt) })
						: t("quotaBraveUnlimited") + (monthly?.resetAt ? " · " + tFill(t, "quotaResets", { time: formatResetTime(monthly.resetAt) }) : ""),
					level,
					onRefresh,
					refreshing,
					t,
					extra: monthlyCapped && burst
						? react.createElement("p", { className: "dshws_quota_hint", key: "burst" }, tFill(t, "quotaBurst", { remaining: burst.remaining, limit: burst.limit }))
						: null
				});
		}

		/** Readable name of an engine id, for copy written outside the picker. */
		function providerLabel(t, id) {
			if (id === AUTO) return t("providerAuto");
			if (id === API_SEARCH) return t("providerApi");
			if (id === "deepseek-official") return t("providerDeepseek");
			if (id === "tavily") return t("providerTavily");
			if (id === "brave") return t("providerBrave");
			if (id === "parallel") return "Parallel";
			return builtinRest(id)?.name ?? String(id ?? "");
		}

		function toastCopy(t, key) {
			if (key === "saved") return t("savedToast");
			if (key === "nothing") return t("nothingToSave");
			if (key === "invalid") return t("invalidToast");
			if (key === "failed") return t("partialFailed");
			if (key === "credentialConflict") return t("credentialConflict");
			return "";
		}

		/** Render the provider selector plus the backend-specific staged form. */
		function WebSearchCard(props) {
			const { t, state, actions } = props;
			if (!state.available) return null;
			const disabled = !state.writable || state.saving;
			const auto = state.provider.text === AUTO && state.autoAvailable === true;
			const provider = auto ? AUTO : state.provider.text === API_SEARCH || state.provider.text === "tavily" || state.provider.text === "parallel" || state.provider.text === "brave" || state.provider.text === "deepseek-official" || builtinRest(state.provider.text) !== void 0 ? state.provider.text : "deepseek-official";
			const apiSearch = provider === API_SEARCH;
			const fetchProvider = state.fetchProvider.text || "http";
			const apiFetch = fetchProvider === API_FETCH;
			const brave = provider === "brave";
			const deepseek = provider === "deepseek-official" || auto;
			const tavily = provider === "tavily";
			const parallel = provider === "parallel";
			const restMeta = builtinRest(provider);
			const keyed = state.tavilyMode.text === "keyed";
			/** One line under the selector describing the provider in force. */
			const providerHint = auto ? t("providerAutoHint")
				: provider === API_SEARCH ? t("providerApiHint")
				: provider === "deepseek-official" ? t("providerDeepseekHint")
				: parallel ? t("providerParallelHint")
				: provider === "searxng" ? t("providerSearxngHint")
				: "";
			const keyHint = state.apiKeyConfigured ? t("apiKeyHint") : t("apiKeyHint") + " " + t("apiKeyUnavailableHint");
			// A save whose rollback was refused left searches on another engine:
			// say so until the next save, not only in the toast that fades.
			const routingNotice = state.routing ? tFill(t, "routingStuck", { provider: providerLabel(t, state.routing.provider) }) : "";
			const toastText = state.toastKey === "routing" ? routingNotice : toastCopy(t, state.toastKey);
			const toastTone = ["failed", "invalid", "credentialConflict", "routing"].includes(state.toastKey) ? "error" : state.toastKey === "nothing" ? "info" : "success";
			const isApiField = (field) => Object.hasOwn(API_FIELDS, field) || Object.hasOwn(API_FIELDS_SPLIT, field);
			const row = (field, label, hint, children) => fieldRow(label, hint, children, {
				t,
				overridden: state[field]?.overridden === true,
				invalid: state[field]?.invalid === true,
				errorKey: field.endsWith("ApiKeyEnv") || field === "apiKeyEnv" ? "invalidCredentialRef" : field === "webApiCount" ? "invalidApiCount" : "invalidNumber",
				disabled: disabled || (isApiField(field) ? !state.apiWritable : field === "fetchProvider" || field === "provider" ? !state.selectionWritable : false),
				onReset: () => actions.resetField(field)
			});
			const maxResultsWrite = numberField("maxResults", { min: 1, max: MAX_RESULTS_CAP }).parse(String(state.maxResults.text ?? "").trim());
			const maxResultsValue = maxResultsWrite?.kind === "set" ? String(maxResultsWrite.value) : "8";
			const maxResultsRow = row("maxResults", t("maxResults"), null, selectInput({
				id: "ws-max",
				value: maxResultsValue,
				disabled,
				className: state.maxResults.invalid ? "dshws_input_invalid" : void 0,
				onChange: (e) => actions.edit("maxResults", e.target.value),
				children: Array.from({ length: MAX_RESULTS_CAP }, (_, index) => {
					const n = String(index + 1);
					return react.createElement("option", { value: n, key: n }, n);
				})
			}));
			/**
			 * The `web-deepseek-api` rows the card owns. `0.2.2-rc.2` replaced
			 * the literal key and shared endpoint with a per-capability split
			 * plus a billing choice, so the literal-key row disappears there and
			 * the credential reference takes its place.
			 */
			const apiConfig = () => react.createElement("div", { className: "dshws_form" },
				state.apiSplit ? null : pair(
					fieldRow(t("apiKey"), t("apiKeyHint"), secretInput({ id: "ws-api-key", value: state.webApiKey.text, disabled: disabled || !state.apiWritable || !state.webApiKeyWritable, placeholder: state.webApiKeyConfigured ? t("apiKeySet") : t("apiKeyUnset"), onChange: e => actions.edit("webApiKey", e.target.value) })),
					row("webApiKeyEnv", t("apiKeyEnv"), t("apiRefHint"), textInput({ id: "ws-api-keyref", value: state.webApiKeyEnv.text, disabled: disabled || !state.apiWritable, onChange: e => actions.edit("webApiKeyEnv", e.target.value) }))
				),
				state.apiSplit ? row("webApiKeyEnv", t("apiKeyEnv"), t("apiRefHint"), textInput({ id: "ws-api-keyref", value: state.webApiKeyEnv.text, disabled: disabled || !state.apiWritable, onChange: e => actions.edit("webApiKeyEnv", e.target.value) })) : null,
				row("webApiBaseURL", t("apiBase"), t("apiBaseHint"), textInput({ id: "ws-api-base", value: state.webApiBaseURL.text, disabled: disabled || !state.apiWritable, onChange: e => actions.edit("webApiBaseURL", e.target.value) })),
				keyConsoleLink(t, "deepseek-official"),
				react.createElement("p", { className: "dshws_field_hint" }, t("apiHint")),
				react.createElement("a", { href: "https://api-docs.deepseek.com/zh-cn/guides/search/", target: "_blank", rel: "noopener noreferrer", className: "dshws_field_hint", style: { padding: "6px 0 10px" } }, t("apiBilling"))
			);
			/**
			 * One capability's billing choice. Present only where the Host
			 * serves the split schema; the pre-rc.2 schema resolves credentials
			 * on its own, so the row would address a field that does not exist.
			 * @param field - `webApiSearchBilling` or `webApiFetchBilling`.
			 */
			/** Hint under a billing select: the official page explains each choice inline. */
			const billingHint = (value) => value === "account" ? t("apiBillingAccountHint")
				: value === "api-key" ? t("apiBillingApiKeyHint")
				: t("apiBillingHint");
			const billingRow = (field) => row(field, t("apiBillingMode"), billingHint(state[field]?.text || "auto"), selectInput({
				id: "ws-" + field,
				value: state[field]?.text || "auto",
				disabled: disabled || !state.apiWritable,
				onChange: (e) => actions.edit(field, e.target.value),
				children: [
					react.createElement("option", { value: "auto", key: "auto" }, t("apiBillingAuto")),
					react.createElement("option", { value: "account", key: "account" }, t("apiBillingAccount")),
					react.createElement("option", { value: "api-key", key: "api-key" }, t("apiBillingApiKey"))
				]
			}));
			return react.createElement("div", { className: "dshws_form" },
				react.createElement("div", { className: "dshws_card_header" },
					react.createElement("div", { className: "dshws_card_headText" },
						react.createElement("span", { className: "dshws_card_name" }, t("nav"))),
					state.dirty || state.failed ? react.createElement("span", { className: "dshws_pending" }, t("unsaved")) : null),
				!state.writable ? react.createElement("p", { className: "dshws_field_hint", style: { padding: "8px 0 0" } }, t("readOnly")) : null,
				react.createElement("h3", { className: "dshws_section_title" }, t("searchHeading")),
				state.searchInactive ? react.createElement("p", { className: "dshws_field_hint" }, t("searchInactive")) : null,
				routingNotice === "" ? null : react.createElement("p", { className: "dshws_field_hint" }, routingNotice),
				state.autoMissing ? react.createElement("p", { className: "dshws_field_hint" }, t("autoUnavailable")) : null,
				!state.apiAvailable ? react.createElement("p", { className: "dshws_field_hint" }, t("apiUnavailable")) : null,
				pair(
					row("provider", t("provider"), providerHint || null, selectInput({ id: "ws-provider", value: provider, disabled: disabled || !state.selectionWritable, onChange: (e) => actions.edit("provider", e.target.value), children: [
						...(state.autoAvailable === true ? [react.createElement("option", { value: AUTO, key: AUTO }, t("providerAuto"))] : []),
						react.createElement("option", { value: API_SEARCH, key: API_SEARCH, disabled: !state.apiAvailable || !state.apiWritable }, t("providerApi")),
						react.createElement("option", { value: "deepseek-official", key: "deepseek-official", disabled: state.autoAvailable !== true }, t("providerDeepseek")),
						react.createElement("option", { value: "tavily", key: "tavily" }, t("providerTavily")),
						react.createElement("option", { value: "parallel", key: "parallel" }, "Parallel"),
						react.createElement("option", { value: "brave", key: "brave" }, t("providerBrave")),
						...BUILTIN_REST_PROVIDERS.map((entry) => react.createElement("option", { value: entry.id, key: entry.id }, entry.name)),
						react.createElement("option", { value: "__ddg__", key: "ddg", disabled: true }, t("ddgDisabled"))
					] })),
					tavily ? row("tavilyMode", t("mode"), null, selectInput({ id: "ws-mode", value: state.tavilyMode.text, disabled, onChange: (e) => actions.edit("tavilyMode", e.target.value), children: [
						react.createElement("option", { value: "keyless", key: "keyless" }, t("modeKeyless")),
						react.createElement("option", { value: "keyed", key: "keyed" }, t("modeKeyed"))
					] })) : null
				),
				apiSearch ? apiConfig() : null,
				apiSearch ? row("webApiCount", t("apiCount"), t("apiCountHint"), numberInput({ id: "ws-api-count", value: state.webApiCount.text, min: 1, max: 50, disabled: disabled || !state.apiWritable, onChange: e => actions.edit("webApiCount", e.target.value) })) : null,
				apiSearch && state.apiSplit ? billingRow("webApiSearchBilling") : null,
				react.createElement(QuotaCard, { t, provider, keyed }),
				keyConsoleLink(t, provider, restMeta, keyed),
				deepseek ? react.createElement("p", { className: "dshws_field_hint" }, t("deepseekOwnedHint")) : null,
				deepseek ? pair(
					fieldRow(t("apiKey"), keyHint, secretInput({ id: "ws-deepseek-key", value: state.deepseekApiKey.text, disabled: disabled || !state.apiKeyWritable, placeholder: state.apiKeyConfigured ? t("apiKeySet") : t("apiKeyUnset"), onChange: (e) => actions.edit(DEEPSEEK_API_KEY_FIELD, e.target.value) })),
					row("deepseekApiKeyEnv", t("deepseekApiKeyEnv"), t("deepseekApiKeyEnvHint"), textInput({ id: "ws-deepseek-keyref", value: state.deepseekApiKeyEnv.text, disabled, onChange: (e) => actions.edit("deepseekApiKeyEnv", e.target.value) }))
				) : null,
				brave ? pair(
					fieldRow(t("apiKey"), keyHint, secretInput({ id: "ws-brave-key", value: state.braveApiKey.text, disabled: disabled || !state.apiKeyWritable, placeholder: state.apiKeyConfigured ? t("apiKeySet") : t("apiKeyUnset"), onChange: (e) => actions.edit(BRAVE_API_KEY_FIELD, e.target.value) })),
					row("braveApiKeyEnv", t("braveApiKeyEnv"), t("braveApiKeyEnvHint"), textInput({ id: "ws-brave-keyref", value: state.braveApiKeyEnv.text, disabled, onChange: (e) => actions.edit("braveApiKeyEnv", e.target.value) }))
				) : null,
				(tavily && keyed) ? pair(
					fieldRow(t("apiKey"), keyHint, secretInput({ id: "ws-tavily-key", value: state.tavilyApiKey.text, disabled: disabled || !state.apiKeyWritable, placeholder: state.apiKeyConfigured ? t("apiKeySet") : t("apiKeyUnset"), onChange: (e) => actions.edit(TAVILY_API_KEY_FIELD, e.target.value) })),
					row("tavilyApiKeyEnv", t("apiKeyEnv"), t("apiKeyEnvHint"), textInput({ id: "ws-tavily-keyref", value: state.tavilyApiKeyEnv.text, disabled, onChange: (e) => actions.edit("tavilyApiKeyEnv", e.target.value) }))
				) : null,
				deepseek ? row("deepseekBaseURL", t("deepseekBaseURL"), t("deepseekBaseURLHint"), textInput({ id: "ws-deepseek-base", value: state.deepseekBaseURL.text, disabled, onChange: (e) => actions.edit("deepseekBaseURL", e.target.value) })) : null,
				brave ? row("braveBaseURL", t("braveBaseURL"), t("braveBaseURLHint"), textInput({ id: "ws-brave-base", value: state.braveBaseURL.text, disabled, onChange: (e) => actions.edit("braveBaseURL", e.target.value) })) : null,
				tavily ? row("tavilyBaseURL", t("baseURL"), t("baseURLHint"), textInput({ id: "ws-tavily-base", value: state.tavilyBaseURL.text, disabled, onChange: (e) => actions.edit("tavilyBaseURL", e.target.value) })) : null,
				deepseek ? row("deepseekMaxUses", t("maxUses"), t("maxUsesHint"), numberInput({ id: "ws-maxuses", value: state.deepseekMaxUses.text, disabled, onChange: (e) => actions.edit("deepseekMaxUses", e.target.value), className: state.deepseekMaxUses.invalid ? "dshws_input_invalid" : void 0 })) : null,
				deepseek ? react.createElement("details", { className: "dshws_form" },
					react.createElement("summary", { className: "dshws_field_hint", style: { cursor: "pointer", padding: "8px 0" } }, t("advanced")),
					row("deepseekModel", t("model"), t("modelHint"), textInput({ id: "ws-model", value: state.deepseekModel.text, disabled, onChange: (e) => actions.edit("deepseekModel", e.target.value) })),
					row("deepseekMaxTokens", t("maxTokens"), t("maxTokensHint"), numberInput({ id: "ws-maxtokens", value: state.deepseekMaxTokens.text, disabled, onChange: (e) => actions.edit("deepseekMaxTokens", e.target.value), className: state.deepseekMaxTokens.invalid ? "dshws_input_invalid" : void 0 }))
				) : null,
				tavily ? pair(
					row("tavilySearchDepth", t("searchDepth"), null, selectInput({ id: "ws-depth", value: state.tavilySearchDepth.text, disabled, onChange: (e) => actions.edit("tavilySearchDepth", e.target.value), children: [
						react.createElement("option", { value: "basic", key: "basic" }, t("searchDepthBasic")),
						react.createElement("option", { value: "advanced", key: "advanced" }, t("searchDepthAdvanced"))
					] })),
					row("tavilyTopic", t("topic"), null, selectInput({ id: "ws-topic", value: state.tavilyTopic.text, disabled, onChange: (e) => actions.edit("tavilyTopic", e.target.value), children: [
						react.createElement("option", { value: "general", key: "general" }, t("topicGeneral")),
						react.createElement("option", { value: "news", key: "news" }, t("topicNews"))
					] }))
				) : null,
				tavily ? pair(
					row("tavilyIncludeAnswer", t("includeAnswer"), t("includeAnswerHint"), checkboxInput({ id: "ws-answer", checked: state.tavilyIncludeAnswer.text === "true", disabled, onChange: (e) => actions.edit("tavilyIncludeAnswer", e.target.checked ? "true" : "") })),
					maxResultsRow
				) : null,
				brave ? pair(
					row("braveCountry", t("country"), t("countryHint"), textInput({ id: "ws-country", value: state.braveCountry.text, disabled, placeholder: t("braveDefaultPlaceholder"), onChange: (e) => actions.edit("braveCountry", e.target.value) })),
					row("braveSearchLang", t("searchLang"), t("searchLangHint"), textInput({ id: "ws-lang", value: state.braveSearchLang.text, disabled, placeholder: t("braveDefaultPlaceholder"), onChange: (e) => actions.edit("braveSearchLang", e.target.value) }))
				) : null,
				brave ? pair(
					row("braveFreshness", t("freshness"), null, selectInput({ id: "ws-freshness", value: state.braveFreshness.text, disabled, onChange: (e) => actions.edit("braveFreshness", e.target.value), children: [
						react.createElement("option", { value: "", key: "any" }, t("freshnessAny")),
						react.createElement("option", { value: "pd", key: "pd" }, t("freshnessDay")),
						react.createElement("option", { value: "pw", key: "pw" }, t("freshnessWeek")),
						react.createElement("option", { value: "pm", key: "pm" }, t("freshnessMonth")),
						react.createElement("option", { value: "py", key: "py" }, t("freshnessYear"))
					] })),
					maxResultsRow
				) : null,
				brave ? row("braveProxy", t("proxy"), null, textInput({ id: "ws-proxy", value: state.braveProxy.text, disabled, placeholder: t("proxyPlaceholder"), onChange: (e) => actions.edit("braveProxy", e.target.value) })) : null,
				(deepseek || parallel) ? maxResultsRow : null,
				restMeta ? react.createElement("div", { className: "dshws_form" },
					restMeta.keyRequired ? pair(
						fieldRow(t("apiKey"), keyHint, secretInput({ id: "ws-" + restMeta.id + "-key", value: state[restMeta.keyField]?.text ?? "", disabled: disabled || !state.apiKeyWritable, placeholder: state.apiKeyConfigured ? t("apiKeySet") : t("apiKeyUnset"), onChange: (e) => actions.edit(restMeta.keyField, e.target.value) })),
						row(restMeta.keyEnvField, t("apiKeyEnv"), t("apiKeyEnvHint"), textInput({ id: "ws-" + restMeta.id + "-keyref", value: state[restMeta.keyEnvField]?.text ?? "", disabled, onChange: (e) => actions.edit(restMeta.keyEnvField, e.target.value) }))
					) : null,
					provider === "scavio" ? pair(
						row("scavioCountry", t("country"), t("scavioCountryHint"), textInput({ id: "ws-scavio-country", value: state.scavioCountry.text, disabled, onChange: (e) => actions.edit("scavioCountry", e.target.value) })),
						row("scavioSearchLang", t("searchLang"), t("scavioSearchLangHint"), textInput({ id: "ws-scavio-lang", value: state.scavioSearchLang.text, disabled, onChange: (e) => actions.edit("scavioSearchLang", e.target.value) }))
					) : null,
					row(restMeta.baseURLField, t("baseURL"), t("baseURLHint"), textInput({ id: "ws-" + restMeta.id + "-base", value: state[restMeta.baseURLField]?.text || restMeta.defaultBaseURL || "", disabled, onChange: (e) => actions.edit(restMeta.baseURLField, e.target.value) })),
					maxResultsRow
				) : null,
				react.createElement("h3", { className: "dshws_section_title", style: { borderTop: "1px solid var(--dsw-alias-border-l2)", paddingTop: "20px", marginTop: "20px" } }, t("fetchHeading")),
				row("fetchProvider", t("fetchProvider"), null, selectInput({ id: "ws-fetch-provider", value: fetchProvider, disabled: disabled || !state.selectionAvailable || !state.selectionWritable, onChange: e => actions.edit("fetchProvider", e.target.value), children: [
					react.createElement("option", { value: "http", key: "http" }, t("fetchHttp")),
					react.createElement("option", { value: API_FETCH, key: API_FETCH, disabled: !state.apiAvailable || !state.apiWritable }, t("fetchApi")),
					!["http", API_FETCH].includes(fetchProvider) ? react.createElement("option", { value: fetchProvider, key: fetchProvider }, t("fetchOther") + fetchProvider) : null
				] })),
				fetchProvider === "http" ? react.createElement("p", { className: "dshws_field_hint" }, t("fetchHttpHint")) : null,
				apiFetch ? react.createElement("p", { className: "dshws_field_hint" }, t("providerFetchApiHint")) : null,
				apiFetch ? (apiSearch ? react.createElement("p", { className: "dshws_field_hint" }, t("apiShared")) : apiConfig()) : null,
				apiFetch && state.apiSplit ? billingRow("webApiFetchBilling") : null,
				react.createElement("div", { style: { borderTop: "1px solid var(--dsw-alias-border-l2)", justifyContent: "flex-end", alignItems: "center", gap: "8px", padding: "12px 0 4px", display: "flex" } },
					react.createElement("button", {
						type: "button",
						className: "dshws_btn dshws_btn_secondary",
						disabled: (!state.dirty && !state.failed) || state.saving,
						onClick: (event) => {
							event.preventDefault();
							actions.discard();
						}
					}, t("discard")),
					react.createElement("button", {
						type: "button",
						className: "dshws_btn dshws_btn_primary",
						disabled: state.saving || !state.writable || state.invalid || (!state.dirty && !state.failed),
						onClick: (event) => {
							event.preventDefault();
							void actions.save();
						}
					}, t(state.saving ? "saving" : "save"))),
				toastText ? react.createElement("div", { className: "dshws_toast" + (toastTone === "error" ? " dshws_toast_error" : toastTone === "info" ? " dshws_toast_info" : ""), role: "status" }, toastText) : null);
		}

		/** Section component: the "Web search" page body, driven by useSyncExternalStore. */
		function makeSection(ctx) {
			return function WebSearchSection() {
				if (shared.controller === null) return null;
				return react.createElement("div", { style: { padding: "16px" } },
					react.createElement(WebSearchConfigCard, { ctx: ctx }));
			};
		}

		/**
		 * The settings card controller, or `null` when the Host does not serve
		 * this namespace.
		 * @type {{controller: SearchCardController | null}}
		 */
		const shared = { controller: null };

		/**
		 * The configuration card reads the shared controller's store and draws
		 * the bordered panel in the settings section.
		 * @param props - `ctx` for locale binding.
		 * @returns the card element, or null while the namespace is unserved.
		 */
		function WebSearchConfigCard(props) {
			const controller = shared.controller;
			if (controller === null) return null;
			const state = react.useSyncExternalStore(controller.store.subscribe, controller.store.getSnapshot);
			const t = props.ctx.locale.bind(NS);
			if (!state.available) return react.createElement("p", { style: { padding: "16px" } }, t("readOnly"));
			return react.createElement("div", { style: { border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-3)", borderRadius: "12px", padding: "4px 16px" } },
				react.createElement(WebSearchCard, { t: t, state: state, actions: controller.form.actions() }));
		}

		function syncSettingsNavIcon() {
			if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
			const lists = document.querySelectorAll("[class*='_navList']");
			for (const list of lists) {
				const cells = list.querySelectorAll(":scope > [class*='_navCell']");
				for (const cell of cells) {
					const text = String(cell.textContent ?? "").replace(/\s+/g, " ").trim();
					if (text === "网页搜索" || text === "Web search") cell.setAttribute("data-dshws-nav", "web-search");
					else cell.removeAttribute("data-dshws-nav");
				}
			}
		}
		function startSettingsNavIconSync() {
			if (typeof document === "undefined") return () => {};
			const run = () => {
				try { syncSettingsNavIcon(); } catch { /* settings sheet not mounted yet */ }
			};
			run();
			if (typeof MutationObserver !== "function") return () => {};
			const root = document.body || document.documentElement;
			if (!root) return () => {};
			const observer = new MutationObserver(run);
			observer.observe(root, { childList: true, subtree: true, characterData: true });
			return () => observer.disconnect();
		}

		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-web-search-plugin: card dictionaries");

			// One controller for the settings section, created as soon as the Host
			// serves this namespace and torn down with it.
			ctx.effect(() => ctx.configForms.whileServed([NS], () => {
				shared.controller = new SearchCardController(combinedScope(ctx.configForms), ctx.remote);
				const stopUsage = usageStore.start();
				const stopCredentials = ctx.remote.$on("credentials/reference-updated", (ref) => {
					shared.controller?.form.refreshCredential(ref);
				});
				const stopNavIcon = startSettingsNavIconSync();
				// The navigation entry belongs to the same lifetime as its Host form.
				let stopSection = () => {};
				const sectionFiber = ctx.slots.inject("settings.section", () => {
					stopSection = ctx.slots.register({
						name: "settings.section",
						id: "web-search",
						order: 10,
						label: () => t("nav"),
						locale: NS
					}, makeSection(ctx));
					return stopSection;
				});
				return () => {
					shared.controller?.unsubscribe();
					shared.controller?.form.dispose();
					shared.controller = null;
					stopUsage();
					stopCredentials();
					stopNavIcon();
					stopSection();
					void sectionFiber.dispose();
				};
			}), "dsh-web-search-plugin: forms");
		}

		const inject = ["slots", "locale", "remote", "remote.credentials", "configForms"];

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
