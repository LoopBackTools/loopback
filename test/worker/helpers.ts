import type { Ask, Reply, Snapshot } from "@loopbacktools/contract";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import worker from "../../src/worker.ts";
import { TOKENS } from "./tokens.ts";

export { TOKENS };

export const ORIGIN = "https://loopback.test";
export const BASE = `${ORIGIN}/api/v1`;

/** Settings that replace the test Worker's own: one left out as `undefined`, or another value. */
export type Settings = Readonly<Record<string, string | undefined>>;

/**
 * Calls the Worker through its own `fetch`: the test Worker itself, as a request to the deployment
 * reaches it, or, given other settings, the same default export handed the test Worker's bindings
 * with those settings in place, as a deployment configured with them would be. Each environment is a
 * deployment of its own to the edge, whose ports are read from it once.
 */
export const fetchWorker = async (
	url: string,
	init: RequestInit = {},
	settings?: Settings,
): Promise<Response> => {
	if (settings === undefined) return exports.default.fetch(url, init);
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(url, init), { ...env, ...settings } as Env, ctx);
	await waitOnExecutionContext(ctx);
	return response;
};

/** An API call, with the owner's token unless another, or none, is given. */
export const api = (
	path: string,
	init: RequestInit & { readonly token?: string | null; readonly settings?: Settings } = {},
) => {
	const { token = TOKENS.owner, settings, ...rest } = init;
	const headers = new Headers(rest.headers);
	if (token !== null) headers.set("Authorization", `Bearer ${token}`);
	return fetchWorker(`${BASE}${path}`, { ...rest, headers }, settings);
};

export const json = (body: unknown, method = "POST") => ({
	method,
	body: JSON.stringify(body),
	headers: { "Content-Type": "application/json" },
});

/** The person replies to an ask through the API, as the inbox does. */
export const reply = (askId: string, body: Reply, token: string = TOKENS.owner) =>
	api(`/asks/${askId}/reply`, { ...json(body), token });

/** An MCP client connected to the Worker's `/mcp`, as an agent connects, waiting on each call. */
export const connect = async (options: { readonly token?: string } = {}) => {
	const client = new Client({ name: "loopback-test", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
			fetch: (url, init) => fetchWorker(String(url), init),
			requestInit: { headers: { Authorization: `Bearer ${options.token ?? TOKENS.owner}` } },
		}),
	);
	return client;
};

/** The text a tool answered with, its blocks joined. */
export const textOf = (result: { readonly content?: unknown }) =>
	Array.isArray(result.content)
		? result.content.map((part: { readonly text?: string }) => part.text ?? "").join("\n")
		: "";

/** The open ask in the owner's inbox matching `test`, once it appears, read as the inbox reads it. */
export const opened = async (test: (ask: Ask) => boolean): Promise<Ask> => {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		const response = await api("/snapshot");
		if (response.status !== 200) {
			throw new Error(`The snapshot answered ${response.status}: ${await response.text()}`);
		}
		const snapshot: Snapshot = await response.json();
		const found = snapshot.open.find(test);
		if (found !== undefined) return found;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("The ask never opened.");
};
