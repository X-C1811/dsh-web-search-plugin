import { WebError } from "@deepseek-ai/dsh-web";
import { MAX_RESULTS_CAP, searchAborted, throwIfSearchAborted } from "./shared.js";

const ENDPOINT = "https://mcp.parallel.ai/mcp";
const USER_AGENT = "dsh-web-search-plugin (+https://github.com/X-C1811/dsh-web-search-plugin)";
const TIMEOUT_MS = 25_000;
const REQUEST_ID = 1;
const SSE_SEPARATOR = /\r\n\r\n|\r\n\n|\n\r\n|\n\n|\r\r/u;

async function readReply(response) {
	if (!response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
		return await response.json();
	}
	if (response.body === null) return;
	let pending = "";
	for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
		pending += chunk;
		let separator;
		while ((separator = SSE_SEPARATOR.exec(pending)) !== null) {
			const frame = pending.slice(0, separator.index);
			pending = pending.slice(separator.index + separator[0].length);
			const data = frame.split(/\r\n|\n|\r/u)
				.filter(line => line.startsWith("data:"))
				.map(line => line.slice(5).replace(/^ /u, ""))
				.join("\n");
			if (data === "") continue;
			const reply = JSON.parse(data);
			if (reply?.id === REQUEST_ID) return reply;
		}
	}
}

function providerError(message) {
	return new WebError(`Parallel search ${message}`, "WEB_PROVIDER_ERROR");
}

function searchResults(reply) {
	if (reply?.jsonrpc !== "2.0" || reply.id !== REQUEST_ID) throw providerError("returned an invalid MCP reply");
	if (reply.error != null || reply.result?.isError === true) throw providerError("was rejected by the MCP server");
	const result = reply.result;
	const payload = result?.structuredContent ?? JSON.parse(
		result?.content?.find(block => block?.type === "text" && typeof block.text === "string")?.text ?? "null"
	);
	if (!Array.isArray(payload?.results)) throw providerError("returned invalid results");
	return payload.results;
}

function normalizeSources(results, count) {
	const sources = [];
	const seen = new Set();
	for (const item of results) {
		const url = item?.url;
		if (typeof url !== "string" || !/^https?:\/\//iu.test(url) || !URL.canParse(url) || seen.has(url)) continue;
		if (sources.length >= count) return { sources, truncated: true };
		seen.add(url);
		const snippet = Array.isArray(item.excerpts)
			? item.excerpts.filter(excerpt => typeof excerpt === "string" && excerpt.trim() !== "").join("\n\n")
			: "";
		sources.push({
			url,
			...typeof item.title === "string" && item.title !== "" ? { title: item.title } : {},
			...snippet !== "" ? { snippet } : {},
			...typeof item.publish_date === "string" && item.publish_date !== "" ? { publishedAt: item.publish_date } : {}
		});
	}
	return { sources, truncated: false };
}

function retryDeadline(header) {
	const value = header?.trim() ?? "";
	const deadline = /^\d+$/u.test(value) ? Date.now() + Number(value) * 1_000 : Date.parse(value);
	return Number.isFinite(deadline) ? deadline : 0;
}

/** Keyless backend, reached only through the existing search provider. */
export class ParallelSearchProvider {
	constructor(maxResults) {
		this.maxResults = maxResults;
		this.retryAt = 0;
	}

	available() {
		return true;
	}

	async ready() {
		return true;
	}

	backoffMessage() {
		const delay = Math.max(1, Math.ceil((this.retryAt - Date.now()) / 1_000));
		return `Try again in ${delay}s`;
	}

	async search(request, signal) {
		throwIfSearchAborted(signal);
		if (Date.now() < this.retryAt) throw providerError(`is temporarily unavailable. ${this.backoffMessage()}`);
		const count = Math.min(request.maxResults ?? MAX_RESULTS_CAP, this.maxResults() ?? 8, MAX_RESULTS_CAP);
		const timeout = AbortSignal.timeout(TIMEOUT_MS);
		const requestSignal = signal === void 0 ? timeout : AbortSignal.any([signal, timeout]);
		try {
			const response = await fetch(ENDPOINT, {
				method: "POST",
				redirect: "error",
				headers: {
					accept: "application/json, text/event-stream",
					"content-type": "application/json",
					"user-agent": USER_AGENT
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: REQUEST_ID,
					method: "tools/call",
					params: {
						name: "web_search",
						// Harness supplies one search query. Keep it intact, without
						// attaching conversation text or rewriting it with another call.
						arguments: { objective: "Find relevant web sources for the search query.", search_queries: [request.query] }
					}
				}),
				signal: requestSignal
			});
			if (!response.ok) {
				void response.body?.cancel().catch(() => {});
				if (response.status === 429 || response.status === 503) {
					this.retryAt = Math.max(this.retryAt, retryDeadline(response.headers.get("retry-after")));
				}
				const message = response.status === 429 ? "hit its free rate limit" : "request failed";
				const retry = Date.now() < this.retryAt ? `. ${this.backoffMessage()}` : "";
				throw providerError(`${message} (HTTP ${response.status})${retry}`);
			}
			const result = normalizeSources(searchResults(await readReply(response)), count);
			throwIfSearchAborted(signal);
			return result;
		} catch (error) {
			if (signal?.aborted === true) throw searchAborted(signal, error);
			if (timeout.aborted) throw providerError("timed out");
			if (error instanceof WebError) throw error;
			const message = error?.name === "SyntaxError" ? "returned invalid JSON" : "request failed";
			throw providerError(message);
		}
	}
}
