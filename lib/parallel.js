import { WebError } from "@deepseek-ai/dsh-web";
import { MAX_RESULTS_CAP, searchAborted, throwIfSearchAborted } from "./shared.js";

const ENDPOINT = "https://mcp.parallel.ai/mcp";
const USER_AGENT = "dsh-web-search-plugin (+https://github.com/X-C1811/dsh-web-search-plugin)";
const TIMEOUT_MS = 25_000;
/** MCP revision offered in `initialize`; the negotiated one is sent on every later request. */
const PROTOCOL_VERSION = "2025-11-25";
/** Identity this client reports in `initialize`. */
const CLIENT_INFO = { name: "dsh-web-search-plugin", version: "0.8.2-alpha.1" };
/** JSON-RPC ids: one handshake and one tool call per search. */
const INITIALIZE_ID = 1;
const SEARCH_ID = 2;
/** Statuses that accept a notification; none of them carries a reply. */
const NOTIFICATION_STATUSES = new Set([200, 202, 204]);

/**
 * Split event-stream chunks into complete lines. WHATWG ends a line on
 * `\r\n`, `\n` or a lone `\r`, so a `\r` closing one chunk is only resolved
 * once the next chunk arrives.
 * @returns a reader that takes one chunk and returns its complete lines.
 */
function lineReader() {
	let buffer = "";
	let danglingReturn = false;
	return (chunk) => {
		buffer += danglingReturn && chunk.startsWith("\n") ? chunk.slice(1) : chunk;
		danglingReturn = false;
		const lines = [];
		let start = 0;
		for (let index = 0; index < buffer.length; index++) {
			const character = buffer[index];
			if (character !== "\n" && character !== "\r") continue;
			lines.push(buffer.slice(start, index));
			if (character === "\r") {
				if (index + 1 === buffer.length) danglingReturn = true;
				else if (buffer[index + 1] === "\n") index++;
			}
			start = index + 1;
		}
		buffer = buffer.slice(start);
		return lines;
	};
}

/**
 * Read the JSON-RPC reply carrying `id` from a JSON or SSE response.
 * @param response - the accepted response.
 * @param id - the request id this reply answers.
 * @returns the reply, or undefined when the stream ends without one.
 */
async function readReply(response, id) {
	if (!response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
		return await response.json();
	}
	if (response.body === null) return;
	const nextLines = lineReader();
	let data = [];
	for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
		for (const line of nextLines(chunk)) {
			// Only an empty line dispatches an event; comments and other fields are ignored.
			if (line !== "") {
				if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /u, ""));
				continue;
			}
			const payload = data.join("\n");
			data = [];
			if (payload === "") continue;
			const reply = JSON.parse(payload);
			if (reply?.id === id) return reply;
		}
	}
}

function providerError(message) {
	return new WebError(`Parallel search ${message}`, "WEB_PROVIDER_ERROR");
}

function searchResults(reply) {
	if (reply?.jsonrpc !== "2.0" || reply.id !== SEARCH_ID) throw providerError("returned an invalid MCP reply");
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

	/**
	 * Post one JSON-RPC message over the Streamable HTTP transport.
	 * @param body - the message to send.
	 * @param session - negotiated MCP headers; empty for `initialize`.
	 * @param signal - cancellation covering the whole search.
	 * @returns the accepted response, whose body the caller owns.
	 */
	async post(body, session, signal) {
		const response = await fetch(ENDPOINT, {
			method: "POST",
			redirect: "error",
			headers: {
				accept: "application/json, text/event-stream",
				"content-type": "application/json",
				"user-agent": USER_AGENT,
				...session
			},
			body: JSON.stringify(body),
			signal
		});
		if (response.ok) return response;
		void response.body?.cancel().catch(() => {});
		if (response.status === 429 || response.status === 503) {
			this.retryAt = Math.max(this.retryAt, retryDeadline(response.headers.get("retry-after")));
		}
		const message = response.status === 429 ? "hit its free rate limit" : "request failed";
		const retry = Date.now() < this.retryAt ? `. ${this.backoffMessage()}` : "";
		throw providerError(`${message} (HTTP ${response.status})${retry}`);
	}

	/**
	 * Run the MCP `2025-11-25` lifecycle: negotiate the protocol, then
	 * acknowledge it with `notifications/initialized`.
	 * @param signal - cancellation covering the whole search.
	 * @returns the headers every later request of this session carries.
	 */
	async handshake(signal) {
		const response = await this.post({
			jsonrpc: "2.0",
			id: INITIALIZE_ID,
			method: "initialize",
			params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO }
		}, {}, signal);
		const sessionId = response.headers.get("mcp-session-id") ?? "";
		const reply = await readReply(response, INITIALIZE_ID);
		if (reply?.jsonrpc !== "2.0" || reply.id !== INITIALIZE_ID) throw providerError("returned an invalid MCP handshake");
		if (reply.error != null) throw providerError("rejected the MCP handshake");
		const negotiated = reply.result?.protocolVersion;
		const session = {
			"MCP-Protocol-Version": typeof negotiated === "string" && negotiated !== "" ? negotiated : PROTOCOL_VERSION,
			...sessionId === "" ? {} : { "Mcp-Session-Id": sessionId }
		};
		const accepted = await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }, session, signal);
		void accepted.body?.cancel().catch(() => {});
		if (!NOTIFICATION_STATUSES.has(accepted.status)) throw providerError(`did not accept the MCP handshake (HTTP ${accepted.status})`);
		return session;
	}

	async search(request, signal) {
		throwIfSearchAborted(signal);
		if (Date.now() < this.retryAt) throw providerError(`is temporarily unavailable. ${this.backoffMessage()}`);
		const count = Math.min(request.maxResults ?? MAX_RESULTS_CAP, this.maxResults() ?? 8, MAX_RESULTS_CAP);
		const timeout = AbortSignal.timeout(TIMEOUT_MS);
		const requestSignal = signal === void 0 ? timeout : AbortSignal.any([signal, timeout]);
		try {
			const session = await this.handshake(requestSignal);
			throwIfSearchAborted(signal);
			const response = await this.post({
				jsonrpc: "2.0",
				id: SEARCH_ID,
				method: "tools/call",
				params: {
					name: "web_search",
					// Harness supplies one search query. Keep it intact, without
					// attaching conversation text or rewriting it with another call.
					arguments: { objective: "Find relevant web sources for the search query.", search_queries: [request.query] }
				}
			}, session, requestSignal);
			const result = normalizeSources(searchResults(await readReply(response, SEARCH_ID)), count);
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
