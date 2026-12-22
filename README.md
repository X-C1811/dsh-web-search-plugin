# dsh-web-search-plugin

English | [中文](./README.zh.md)

A web search plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) that gives your agent more search options through Harness's existing `web_search` tool. **Settings → Web search** contains two independent sections: **Web search provider** and **Web fetch provider** (local fetch or DeepSeek Fetch API), with one Save action.

## Why use this plugin?

- **Avoid an extra DeepSeek model call when you pick a direct engine.** DeepSeek Search API and the nine third-party backends call their search services directly instead of DeepSeek's official model-backed search endpoint. This avoids the additional DeepSeek model token usage for that search request. (Your conversation and the model's processing of search results still use tokens, and search providers may charge their own fees or credits.)
- **Configure everything in a settings card.** Switch engines, enter keys, and adjust result limits in **Settings → Web search**, then save. Changes take effect on the next search without restarting the plugin or editing YAML.
- **Choose the search service that fits your needs.** Use Google results through Serper, semantic search through Exa, or a self-hosted SearXNG instance. Parallel and Tavily's keyless mode let you try search without an account or API key.
- **Keep existing engines and settings.** DeepSeek server-side search (Messages) and third-party engines remain available. Search and fetch are selected independently; see [Disable or uninstall](#disable-or-uninstall) before removing saved provider overrides.

**The default is to follow the conversation model**, matching DSH `0.2.2-rc.5`: no search provider is pinned, and the Host picks one per model route. DeepSeek model requests use **DeepSeek server-side search** (`deepseek-official`: no per-search charge, but each search sends a Messages request and spends model tokens); every other model and searches outside a model request use **DeepSeek Search API** (`deepseek-search-api`: billed per search, no auxiliary model turn). Pin any engine in the card to apply it to every model.

## Supported providers

- **DeepSeek Search API** — Reuses rc.2's official `deepseek-search-api`. Direct `/v1/tools/search` requests without an auxiliary model turn. Its `count` is 1–50 (default 10), further bounded by the calling tool; it does not use this plugin's `maxResults`.
- **DeepSeek server-side search** — Uses DeepSeek's Anthropic-compatible Messages API with the native search tool type `web_search_20250305`. Models on the account route use the signed-in account; every other request uses `DEEPSEEK_API_KEY`. Each search sends a model request: there is no per-search charge, but it may incur model invocation charges.
- **Tavily** — Supports `keyless` access (free, rate-limited, no account required) or `keyed` access (`TAVILY_API_KEY`, Bearer token). The settings card shows a quota bar in keyed mode.
- **Parallel** offers [keyless web search](https://docs.parallel.ai/integrations/mcp/quickstart) with a free, rate-limited tier. Select **Parallel** and save to send search queries to Parallel.
- **Brave Search** — Calls `GET https://api.search.brave.com/res/v1/web/search` with the `X-Subscription-Token` header (credential name: `BRAVE_API_KEY`). Each search is one HTTP request and does not consume a model turn. The settings card displays Capacity and monthly quota from response headers.
- **Serper** — Google results via `POST /search`, using the `X-API-KEY` header (credential name: `SERPER_API_KEY`).
- **SerpApi** — Calls `GET /search.json` with the key in the query string (`api_key=`; credential name: `SERPAPI_API_KEY`).
- **Exa** — Semantic/neural search via `POST /search` with Bearer authentication (credential name: `EXA_API_KEY`). Requests `contents.highlights` for result summaries.
- **SearXNG** — Metasearch with no API key required by the protocol. Calls `GET /search?format=json` and supports a self-hosted instance URL. The instance must enable JSON output.
- **Scavio** — Google SERP via `POST /api/v2/google` with Bearer authentication (credential name: `SCAVIO_API_KEY`). Uses the same response structure as SerpApi.
- **Firecrawl** — Web search via `POST /v2/search` with Bearer authentication (credential name: `FIRECRAWL_API_KEY`) and `sources: ["web"]`. Full-page scraping is not enabled in the current request.

For DuckDuckGo results, choose a SearXNG instance that aggregates DuckDuckGo. DuckDuckGo appears only as a disabled hint in the engine selector.

## Requirements

- Isolated checks use the actual dependencies of DeepSeek Harness `0.2.2-rc.5` and `0.2.3-alpha.2`, covering packed installation, the Host web seam, configuration changes, follow-mode selection, credential readiness, and the request headers `ctx.deepseekAuth` releases. Earlier release candidates are no longer supported. Supplier HTTP responses are mocked; this does not verify live accounts or the Desktop settings UI end to end.
- Compatibility covers `0.2.x` from `0.2.2-rc.5` (including `0.2.3-alpha.2`), `0.3.x`, and numbered `0.4.0` alphas from `0.4.0-alpha.1`. The `0.4.0` integration checks use the published dependencies of `0.4.0-alpha.1`. `0.2.1-rc.2`, `0.2.2-alpha.3`, and `0.2.2-rc.4` cannot select a search provider by model route, so follow mode cannot work there.
- From `0.2.3-alpha` on, follow mode's DeepSeek route needs the `deepseekAuth` service, which the base composition's `deepseek-auth` row provides. A profile that prunes that row leaves `deepseek-official` unregistered, and DeepSeek routes then fail with `WEB_PROVIDER_AMBIGUOUS`.
- DSH `0.2.2` RC requires Node.js `>=24.9.0`. The plugin itself still declares `^22.19.0` or `>=24.0.0`.
- Hosts with tool readiness checks hide the plugin's search tool when required credentials are missing. Parallel, Tavily keyless, and SearXNG remain usable without a key. DeepSeek server-side search reads the route the search request carries (`llmProvider`); readiness does not validate keys over the network.
- pnpm, used by `dsh plugin` to install the plugin into a profile

## Installation

### Install from npm

```powershell
dsh plugin --profile web add dsh-web-search-plugin
```

After installation, configure the plugin in the Harness Web UI:

1. Open **Settings → Web search** and find the plugin's settings card. The sidebar's **Plugins** page controls whether the bundle is enabled; engine settings live in this card.
2. Choose a search engine. The default is **follow the conversation model**; you can also pin DeepSeek Search API, DeepSeek server-side search, Tavily, Parallel, Brave, Serper, SerpApi, Exa, SearXNG, Scavio, or Firecrawl.
3. Enter the engine's API key if required. Engines that require a key show “Get API key ↗”, which opens the official dashboard. Parallel works without extra setup. For keyless Tavily, choose `keyless`. For SearXNG, set an instance URL with JSON search enabled. Existing credentials can be reused, such as `BRAVE_API_KEY` for Brave.
4. Under **Web fetch provider**, independently select local fetch (default) or DeepSeek Fetch API.
5. Adjust parameters and click **Save** at the bottom. Unsaved changes remain drafts; the next operation uses the saved settings.

> For installation from a local source checkout, including Windows cross-drive considerations, see [Development → Local installation and verification](#local-installation-and-verification).

## Configuration

For normal use, configure the plugin in **Settings → Web search**. The card shows options for the selected engine and retrieval method. Existing engine settings use `dsh-web-search-plugin`; new API settings use `web-deepseek-api`, and provider selection uses `web` in the current profile. The tables below include advanced fields hidden from the card.

### New Search API and web fetch

The page reuses the official providers rather than registering duplicate implementations. The installation default leaves `web.searchProvider` unset (follow the conversation model). Selecting a third-party engine this bundle serves sets `dsh-web-search`; DeepSeek server-side search sets the in-box `deepseek-official`; DeepSeek Search API sets `deepseek-search-api`; each also saves this plugin's `provider`. Fetch independently selects `web.fetchProvider: http` or `deepseek-fetch-api`. Existing custom fetch providers are shown and preserved until explicitly changed.

From DSH `0.2.2-rc.2`, `web-deepseek-api` splits the credential and endpoint per capability. The card's **Credential reference** and **Base URL** rows write `searchApiKeyEnv` / `fetchApiKeyEnv` and `searchBaseURL` / `fetchBaseURL`; older Hosts still receive `apiKeyEnv` / `baseURL`. The card follows the schema the Host actually serves and never writes a field it lacks.

**Billing** maps to the official `searchBilling` / `fetchBilling` (`Automatic` / `Account` / `API key`, default Automatic) with the official explanation: it follows the conversation's DeepSeek account or API key, prefers the API key when the conversation uses another model, and falls back to the signed-in account. Older Hosts have no such field, so the row is hidden there.

API `count` controls returned results, not requests or spending. The official advanced `sendOriginalQuestion` setting defaults to true: search sends the triggering question with whitespace normalized and at most 128 characters. It can be disabled in the official configuration; this page preserves it.

Recommended and installed default: **DeepSeek Search API + local fetch**. Search avoids an auxiliary model call. Local fetch requests the target from the device running DSH without calling paid Fetch; it reaches intranet and local addresses but runs no JavaScript and cannot read PDFs. DeepSeek Fetch is optional remote Markdown retrieval, cannot reach the intranet or this machine, and does not guarantee access to every site. Tool results still consume main-conversation tokens. No automatic engine or paid fetch fallback occurs.

See [official billing](https://api-docs.deepseek.com/zh-cn/guides/search/#计费) for current successful-request prices and conditions. Estimated costs are not presented as an actual bill.

Save writes credentials, then engine/API parameters, then the edited search/retrieval selections in a single `web` mutation. Each namespace has its own revision: this is not a transaction across namespaces. A later refusal leaves accepted writes in place, reports possible partial saving, and retains the draft for review and retry. Because searches read the engine from this plugin's namespace, a plugin write that already landed is rolled back when a later namespace refuses the save, so the refused engine never serves queries; if that rollback is itself refused, the page names the engine searches now reach. Editing is locked during saving; Discard never writes settings.

The tables below describe the backends this plugin dispatches; official Search API configuration is described above.

### General settings

| Key | Default | Meaning and scope |
|---|---|---|
| `provider` | `deepseek-search-api` | The card's engine choice. **Follow the conversation model** writes `deepseek-official` and leaves the actual selection to the Host per model route; a pinned engine is `deepseek-search-api` (reuses the in-box provider), `deepseek-official` (server-side search), `tavily`, `parallel`, `brave`, `serper`, `serpapi`, `exa`, `searxng`, `scavio`, or `firecrawl`. Each request uses only the selected backend, with no automatic failover on error. Unknown values fall back to DeepSeek server-side search |
| `maxResults` | `8` | Maximum returned sources for this plugin's backends (excluding the official Search API), from 1–20, also capped by the caller's `request.maxResults`. Parallel, SearXNG, and Scavio send no request-level count parameter; their results are truncated after retrieval and URL deduplication. The upstream response determines how many results are actually available |

### Keys and credential references

**The card's “API Key” input differs from the literal configuration fields below.** When you enter and save a new key, the card writes it under the current engine's credential reference rather than storing the plaintext key in plugin configuration. It also sets the corresponding literal field to an empty string so an old configuration key cannot override the new credential. Leaving the input blank preserves the existing key; it does not delete it. Use Harness's credential management capabilities to delete a credential.

| Engine | Literal configuration field | Credential reference field | Default reference |
|---|---|---|---|
| DeepSeek (API key authentication) | `deepseekApiKey` | `deepseekApiKeyEnv` | `DEEPSEEK_API_KEY` |
| Tavily (`keyed` only) | `tavilyApiKey` | `tavilyApiKeyEnv` | `TAVILY_API_KEY` |
| Brave | `braveApiKey` | `braveApiKeyEnv` | `BRAVE_API_KEY` |
| Serper | `serperApiKey` | `serperApiKeyEnv` | `SERPER_API_KEY` |
| SerpApi | `serpapiApiKey` | `serpapiApiKeyEnv` | `SERPAPI_API_KEY` |
| Exa | `exaApiKey` | `exaApiKeyEnv` | `EXA_API_KEY` |
| Scavio | `scavioApiKey` | `scavioApiKeyEnv` | `SCAVIO_API_KEY` |
| Firecrawl | `firecrawlApiKey` | `firecrawlApiKeyEnv` | `FIRECRAWL_API_KEY` |

All literal fields default to an empty string. A manually configured nonempty literal key takes priority. Otherwise, the plugin resolves the reference through **the credentials service → the Harness launching environment → process environment variables**, in that order. `*ApiKeyEnv` holds a reference name, not the key itself; the card requires names matching `[A-Za-z_][A-Za-z0-9_]*`.

Official DeepSeek account sessions (provider: `deepseek-account`) first try an account token authorized for the endpoint by the account service. If no token is obtained, search uses the API key path above. Parallel, Tavily `keyless`, and SearXNG search requests require no API key. Configuring a Tavily key does not automatically select `keyed`; choose that mode explicitly. The current SearXNG backend has no instance-token or custom authentication-header setting.

Credential writes and profile configuration saves happen in separate steps. Failed saves retain the draft, but successfully written credentials are not automatically rolled back. Prefer the card for everyday key management to avoid storing plaintext literals in configuration files.

### Endpoints

The table lists the addresses used when no custom endpoint or environment override is provided. Normally, you do not need to enter an endpoint. Tavily and DeepSeek also support endpoint overrides through the launching environment.

| Key | Default address | Address rules |
|---|---|---|
| `deepseekBaseURL` | `https://api.deepseek.com/anthropic/v1` | DeepSeek Anthropic-compatible Messages base: nonempty configuration → `DEEPSEEK_SEARCH_BASE_URL` in the launching environment → default address; appends `/messages` |
| `tavilyBaseURL` | `https://api.tavily.com` | Tavily base: nonempty configuration → `TAVILY_BASE_URL` in the launching environment → default address; appends `/search` |
| `braveBaseURL` | `https://api.search.brave.com/res/v1/web/search` | Full web search endpoint; no path is appended |
| `serperBaseURL` | `https://google.serper.dev` | Appends `/search` |
| `serpapiBaseURL` | `https://serpapi.com` | Appends `/search.json` |
| `exaBaseURL` | `https://api.exa.ai` | Appends `/search` |
| `searxngBaseURL` | `https://searx.be` | Appends `/search?format=json` with the search query; the instance must allow JSON search. The default address is not guaranteed to work; a self-hosted instance can be used |
| `scavioBaseURL` | `https://api.scavio.dev` | Appends `/api/v2/google` |
| `firecrawlBaseURL` | `https://api.firecrawl.dev` | Appends `/v2/search` |

Changing an engine's address does not change its request method, authentication, or response parsing. Custom endpoints must implement the corresponding engine's protocol; replacing a URL alone cannot connect an arbitrary search API. Except for Brave, omit the automatically appended paths listed above when entering a base URL. Engines other than Tavily and DeepSeek fall back to their built-in address when the effective address setting is empty, with no additional dedicated environment variable fallback.

Clearing a text input or using “Restore default” in the card normally removes the current profile's override and uses the inherited or default value. This differs from manually writing an empty string into configuration. Endpoint fallbacks are evaluated against the effective configuration value.

### Provider-specific options

<table>
  <thead>
    <tr><th>Provider</th><th>Key</th><th>Default</th><th>Meaning and scope</th></tr>
  </thead>
  <tbody>
    <tr>
      <td rowspan="4"><strong>DeepSeek server-side search</strong></td>
      <td><code>deepseekModel</code></td>
      <td><code>deepseek-flash</code></td>
      <td>Model used only for the DeepSeek search request; does not change the conversation's chat model. Must be supported by the target endpoint</td>
    </tr>
    <tr>
      <td><code>deepseekApiVersion</code></td>
      <td><code>2023-06-01</code></td>
      <td>Value of the <code>anthropic-version</code> header. Hidden from the settings card and retained as advanced configuration; normally leave at the default</td>
    </tr>
    <tr>
      <td><code>deepseekMaxTokens</code></td>
      <td><code>4096</code></td>
      <td>Maximum generated tokens for one DeepSeek server-side search request, a positive integer; not a conversation-wide token limit; shown under Advanced settings</td>
    </tr>
    <tr>
      <td><code>deepseekMaxUses</code></td>
      <td><code>5</code></td>
      <td>Maximum native <code>web_search</code> tool uses within one DeepSeek Messages request, a positive integer; not an engine retry count or result count</td>
    </tr>
    <tr>
      <td rowspan="4"><strong>Tavily</strong></td>
      <td><code>tavilyMode</code></td>
      <td><code>keyless</code></td>
      <td>Tavily only: keyless access (<code>keyless</code>) or API key access (<code>keyed</code>); does not control authentication for other engines</td>
    </tr>
    <tr>
      <td><code>tavilySearchDepth</code></td>
      <td><code>basic</code></td>
      <td>Tavily only: <code>basic</code> or <code>advanced</code>, sent as <code>search_depth</code></td>
    </tr>
    <tr>
      <td><code>tavilyIncludeAnswer</code></td>
      <td><code>true</code></td>
      <td>Tavily only: requests <code>include_answer: true</code> when enabled. The current shared REST backend omits the parameter when disabled; if upstream still returns an answer, it can still become result <code>content</code>. This does not guarantee removal of all answer text</td>
    </tr>
    <tr>
      <td><code>tavilyTopic</code></td>
      <td><code>general</code></td>
      <td>Tavily only: <code>general</code> or <code>news</code></td>
    </tr>
    <tr>
      <td rowspan="4"><strong>Brave</strong></td>
      <td><code>braveCountry</code></td>
      <td>Empty string</td>
      <td>Brave only: sent as <code>country</code> (two-letter country code, such as <code>cn</code>); omitted when the effective value is empty</td>
    </tr>
    <tr>
      <td><code>braveSearchLang</code></td>
      <td>Empty string</td>
      <td>Brave only: sent as <code>search_lang</code> (such as <code>zh-hans</code>); omitted when the effective value is empty</td>
    </tr>
    <tr>
      <td><code>braveFreshness</code></td>
      <td>Empty string</td>
      <td>Brave only: <code>pd</code> / <code>pw</code> / <code>pm</code> / <code>py</code> for the past day / week / month / year. Empty means no time filter</td>
    </tr>
    <tr>
      <td><code>braveProxy</code></td>
      <td>Empty string</td>
      <td>Explicit HTTP(S) proxy override for Brave only. If empty, no separate proxy is set and Harness's global network policy applies. Other engines do not use this field</td>
    </tr>
    <tr>
      <td rowspan="2"><strong>Scavio</strong></td>
      <td><code>scavioCountry</code></td>
      <td>Empty string</td>
      <td>Scavio only: sent as <code>gl</code>, using a country/region code accepted by that service; omitted when the effective value is empty</td>
    </tr>
    <tr>
      <td><code>scavioSearchLang</code></td>
      <td>Empty string</td>
      <td>Scavio only: sent as <code>hl</code>, using a language code accepted by that service; omitted when the effective value is empty. New settings are independent of Brave</td>
    </tr>
  </tbody>
</table>

The startup environment variable `DSH_WEB_SEARCH_PROVIDER=dsh-web-search` selects Harness's registered search provider ID, not this plugin's `provider` engine option. Installing the bundle normally selects the provider already, so this variable is not required.

## Quotas

- **DeepSeek server-side search**: No quota bar. Search still makes a model request, with usage subject to your account or API billing.
- **Tavily keyless**: No quota bar; access is free and rate-limited.
- **Tavily keyed**: Requests `include_usage` during searches and accumulates credits for the current credential in memory. The Host periodically calls `GET /usage`, and the settings card supports manual refresh. Manual refreshes must be at least 10 seconds apart; automatic reconciliation is not subject to this limit. The quota comes from `account.current_plan` / `plan_limit`; usage is the larger of the local total for the current credential and the remote value. Changing keys clears the previous account's usage and triggers immediate reconciliation. Tavily quota data is no longer persisted to disk.
- **Brave**: No usage/spending endpoint. Dashboard **Capacity** represents the per-second window from response headers (for example, 50 requests/second). A monthly limit of `0` means unlimited requests, not an exhausted quota. Billing credits are available only in the [Brave API dashboard](https://api-dashboard.search.brave.com/).
- The browser reads only `GET /dsh-web-search/usage` and does not call upstream services directly. Quota bars are green when more than 20% remains, yellow at 20% or less, and red at 10% or less.

## Disable or uninstall

### Pin DeepSeek server-side search

The default follows the conversation model, so DeepSeek models already use server-side search while other models use DeepSeek Search API. To make **every model** use server-side search, select **DeepSeek server-side search** in **Settings → Web search** and save. That pins `web.searchProvider` to the in-box `deepseek-official`, so all models run through the in-box provider; the card writes its endpoint, model, and limits straight into `web-search-deepseek`. It sends an extra Messages model request: there is no per-search charge, but it may incur model invocation charges.

### Disable and restore built-in search

Use the following steps when you want to stop using this plugin and return to Harness's own search surfaces. Pinning this plugin's DeepSeek engine and removing the plugin are separate operations.

Open **Plugins** in the sidebar and turn off the **entire `dsh-web-search-plugin` bundle**. This removes its composition layer and restores the built-in Web search & fetch settings page; the built-in DeepSeek search provider stays registered either way. Explicit provider settings saved through this page remain in the profile: review `web.searchProvider` and `web.fetchProvider` and remove the overrides to restore profile defaults. You can turn the bundle back on later.

Use the bundle's main switch: disabling only an individual component inside the bundle leaves its other configuration overrides in place. Profiles with configuration hot reload apply the change immediately; otherwise, restart Harness.

If you manually set `web.searchProvider: dsh-web-search`, `DSH_WEB_SEARCH_PROVIDER=dsh-web-search`, or a separate override disabling the built-in DeepSeek plugin, also remove or revert those overrides. The bundle switch does not undo settings you added separately.

### Uninstall the package

To remove the installed package as well, run:

```powershell
dsh plugin --profile web remove dsh-web-search-plugin
```

The same checks for manually added overrides apply after uninstallation. Explicit `web` and `web-deepseek-api` settings survive disabling or uninstalling the bundle. To restore standard profile defaults, review and remove saved search/retrieval overrides. Re-enable the built-in `web-search-deepseek` before restoring Messages search; retrieval can return to `http`.

## How it works

The plugin registers a single `WebSearchProvider` with the stable ID `dsh-web-search` through `ctx.web`, following the same provider contract as `@deepseek-ai/dsh-web-search-deepseek` (`inject: ['web']` and `ctx.web.registerSearchProvider`). The nine third-party engines share this provider; DeepSeek server-side search runs through the in-box `deepseek-official` provider, with this plugin only owning its parameters and migration. Results are normalized to `WebSearchResult` (optional `content` and `sources[]`) and deduplicated by URL. All configuration fields use `volatile()`, so saved settings are read without restarting the plugin.

This package is a **bundle**. The `dsh.bundle.patch` declaration points to `cordis.patch.yml`, which adds the Host entry, leaves `web.searchProvider` unset (follow the conversation model), and disables the `ui-settings-web-search` settings page while the bundle is enabled. That page edits the same `web` / `web-deepseek-api` seams as this plugin, so keeping both would leave two entry points for one configuration. The in-box `web-search-deepseek` provider stays registered: follow mode and DeepSeek server-side search run through it, and this plugin's `deepseek-official` engine value only survives for migrating old pins. Disabling the entire bundle removes this patch layer; disabling only its Host entry does not. Without a bundle declaration, `dsh plugin add` only adds the dependency and does not mount the plugin.

- **DeepSeek** — Calls `POST {deepseekBaseURL}/messages` with the `web_search_20250305` tool. If the session uses the official DeepSeek account route (provider: `deepseek-account`) and the account service allows the endpoint, the request uses an account token in `x-dsh-auth-token`. Otherwise, it falls back to an API key (`x-api-key` / `authorization: Bearer`, credential name: `DEEPSEEK_API_KEY`). When a session initiator is available, a redacted request is recorded as the session event `web/deepseek-search-llm-request` before dispatch.
- **REST backends (Tavily / Brave / Serper / SerpApi / Exa / SearXNG / Scavio / Firecrawl)** — Driven by a static metadata table (`lib/providers.js`) and a shared backend (`lib/rest.js`). Table rows define the request method, path, query field names, authentication (`bearer` / `header` / `none` / `query`), fixed parameters, and response shape. REST backends do not append custom session events.
  - **Tavily** — Calls `POST {tavilyBaseURL}/search`. Keyless mode sends `x-tavily-access-mode: keyless`; keyed mode sends `authorization: Bearer <key>` and requests `include_usage` for credits.
  - **Brave** — Calls `GET {braveBaseURL}?q=&count=` with the `x-subscription-token` header. Does not append custom session events.
  - **The other six REST engines** — Follow their metadata entries' `method`, `auth`, and `params` definitions.
- **Parallel** uses `web_search` at `https://mcp.parallel.ai/mcp` over the MCP Streamable HTTP transport. Each search runs the `2025-11-25` lifecycle — `initialize`, `notifications/initialized`, then `tools/call` — and sends the negotiated `MCP-Protocol-Version` plus any `Mcp-Session-Id` the server returns. The result limit is applied locally. The plugin uses no credentials and honors `Retry-After` on HTTP 429 and 503.
- Non-2xx responses map to `WEB_PROVIDER_ERROR`; caller cancellation maps to `WEB_ABORTED`; missing credentials map to `WEB_PROVIDER_CREDENTIAL_MISSING`.

## Repository layout

```text
lib/config.js      Supplier field naming and legacy configuration resolution
lib/index.js       Host plugin: volatile Config, metadata-based provider dispatch, quota routes
lib/deepseek.js    DeepSeek backend: Anthropic Messages, web_search_20250305, account tokens
lib/providers.js   Static metadata: requests/auth/responses/API key links for 8 REST providers
lib/rest.js        Shared REST backend: metadata-driven requests and response normalization, including Tavily/Brave quota and rate-limit hooks
lib/parallel.js    Keyless Parallel Search MCP backend
lib/tavily.js      Dedicated Tavily backend and option parsing (current dispatch uses the shared REST backend)
lib/brave.js       Dedicated Brave backend and option parsing (current dispatch uses the shared REST backend)
lib/usage.js       Local Tavily/Brave usage cache and /usage reconciliation
lib/shared.js      Cancellation and credential resolution helpers
lib/client.js      Browser bundle: settings section, engine switching, API key links, quota bars
locale/en.json     English titles and descriptions for plugin list/detail pages
locale/zh.json     Chinese titles and descriptions for the same pages
cordis.patch.yml   Bundle patch: adds Host entry, sets searchProvider, disables built-in DeepSeek
```

## Development

### Host compatibility checks

Run `test/host-compatibility.mjs` against a disposable directory with a `private: true` package manifest. Install the plugin's local `.tgz` and the target Host's Web, Settings, Credentials, Launch Environment, LLM, Cordis and Schemastery dependencies using `--strict-peer-deps --ignore-scripts`.

```powershell
node test/host-compatibility.mjs "<disposable-fixture-directory>"
```

The script uses real Cordis/Web modules and the packed plugin with fake credential services and supplier HTTP. It checks loading, search, result limits, cancellation, configuration changes, keyless modes, credential updates, account routing and disposal. It does not use an existing DSH profile or verify live suppliers or browser layout.

### Local installation and verification

After editing the source, install the checkout into a profile (using `web` as the example) for local verification. If the checkout and profile are on the **same drive**, you can use a relative path:

```powershell
dsh plugin --profile web add ".\dsh-web-search-plugin"
```

**On Windows, do not pass an absolute path to `dsh plugin add` across drives.** If the profile and checkout are on different drives, the dependency is written as `link:` or `file:` with an absolute drive letter. pnpm treats the drive letter as a relative path, leaving the junction pointing to a nonexistent directory. Copy a snapshot of the checkout onto the **same drive** as the profile, then use a relative `file:` reference:

```powershell
$dst = "$env:USERPROFILE\.dsh\profiles\web\.local\dsh-web-search-plugin"
robocopy "<repository-path>" $dst /E /XD node_modules .git .github .snapshots .workbuddy docs /NFL /NDL /NJH /NJS
```

In the profile's `package.json`:

```json
"dsh-web-search-plugin": "file:.local/dsh-web-search-plugin"
```

Ensure that `dsh.profile.bundles` includes this package, then run:

```powershell
dsh plugin --profile web install
```

`file:` is a snapshot: after source changes, copy the files again with robocopy, run `install`, and restart DSH. If you change the package's `files` field, pnpm may consider the snapshot unchanged and skip the update; remove `node_modules/dsh-web-search-plugin` before reinstalling in that case.

Use `dsh --profile web --dump-config` to verify that the composition tree includes `dsh-web-search-plugin`. `web.searchProvider` is `dsh-web-search` for the original engines or `deepseek-search-api` for the new API; independently verify `web.fetchProvider` is `http` or the explicitly selected Fetch provider.

### Syntax checks

```powershell
npm run check
npm test
```

The client bundle must retain the `window.__ModuleLoader__.load({ id, factory })` wire format: it is loaded by `dsh-client-modules`, not a bundler. It must export both `apply` and `inject` (`slots`, `locale`, `remote`, `remote.credentials`, `configForms`).

The configuration card is hosted in **Settings → Web search** (`settings.section`, `id: "web-search"`). It combines the public ConfigForms for `dsh-web-search-plugin`, `web`, and `web-deepseek-api`. Registration follows the plugin namespace through `configForms.whileServed([namespace], register)`; absent API configuration disables only the new choices. No Host-module imports are added to the client bundle.

The plugin does not show configuration on the plugin detail page (`plugins.bundle.config`).

## Localization

Plugin list and detail page titles and descriptions use `locale/<lang>.json` and follow the interface language:

```text
locale/en.json    {"meta": {"title": "Web search", "description": "…"}}
locale/zh.json    {"meta": {"title": "网页搜索", "description": "…"}}
```

Settings card text comes from the `zh` and `en` dictionaries in `lib/client.js`. Keep their keys aligned when editing them.

### Plugin detail pages

DSH versions that support `meta.detail` select `assets/detail/*.md` through `locale/zh.json` or `locale/en.json` using the interface language, with images loaded from the installed package. The full README remains the usage and development reference. Other languages follow the Host language fallback chain; older Hosts continue to use the README.

Image paths are relative to the detail document. When updating these pages, keep the `meta.detail` targets and image paths valid, and use `npm pack --dry-run --json` to confirm that both Markdown and images are included.

## Publishing

GitHub Actions (`.github/workflows/publish.yml`) handles publishing automatically. **Pushing a `v*` tag that matches the version in `package.json`** publishes to npm with provenance. Ordinary pushes to `main` do not publish a package.

1. Check that `package.json`'s `version` matches the tag you will push, and add a nonempty `## [version]` section for that version in `CHANGELOG.md`.
2. Configure an npm automation token with publishing permissions as the repository secret `NPM_TOKEN` under GitHub **Settings → Secrets and variables → Actions**, and enable Actions.
3. Tag and push:

   ```powershell
   $version = node -p "require('./package.json').version"
   git tag "v$version"
   git push origin "v$version"
   ```

The workflow checks that the tag matches `package.json`'s `version` and that the corresponding release notes in `CHANGELOG.md` are nonempty, then runs `npm publish --provenance --access public`.

## Contributing

Issues and pull requests are welcome. See the [issue tracker](https://github.com/X-C1811/dsh-web-search-plugin/issues). Additional search backends can be added under the same registered provider ID.

## License

[MIT](LICENSE)
