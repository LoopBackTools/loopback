import type { Ask, AskRef, Reply, Snapshot } from "@loopbacktools/contract";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
	createExecutionContext,
	runDurableObjectAlarm,
	runInDurableObject,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import worker from "../../src/worker.ts";
import { TOKENS } from "./tokens.ts";

export { TOKENS };

export const ORIGIN = "https://loopback.test";
export const BASE = `${ORIGIN}/api/v1`;

/** A JSON value, as a request's body carries one. */
type Json = string | number | boolean | null | ReadonlyArray<Json> | JsonObject;

/** A JSON object: its fields, each a JSON value. */
type JsonObject = { readonly [key: string]: Json };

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
	if (settings === undefined) {
		return exports.default.fetch(url, init);
	}

	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(url, init), { ...env, ...settings }, ctx);
	await waitOnExecutionContext(ctx);

	return response;
};

/** An API call, with the owner's inbox token unless another, or none, is given. */
export const api = (
	path: string,
	init: RequestInit & {
		readonly token?: string | null;
		readonly settings?: Settings | undefined;
	} = {},
) => {
	const { token = TOKENS.owner.inbox, settings, ...rest } = init;
	const headers = new Headers(rest.headers);

	if (token !== null) {
		headers.set("Authorization", `Bearer ${token}`);
	}

	return fetchWorker(`${BASE}${path}`, { ...rest, headers }, settings);
};

/** A request with a JSON body: a JSON value, or a reply, which the contract types as an interface. */
export const json = (body: Json | Reply, method = "POST") => ({
	method,
	body: JSON.stringify(body),
	headers: { "Content-Type": "application/json" },
});

/** `?owner=<owner>` for an ask named by its owner, as every call on one ask names it. */
export const ownerQuery = (ask: AskRef) => `?owner=${encodeURIComponent(ask.owner)}`;

/**
 * A person replies to an ask through the API, as the inbox does, with the owner's inbox token unless
 * another, to the test Worker unless a deployment with other `settings`.
 */
export const reply = (
	ask: AskRef,
	body: Reply,
	token: string = TOKENS.owner.inbox,
	settings?: Settings,
) => api(`/asks/${ask.id}/reply${ownerQuery(ask)}`, { ...json(body), token, settings });

/**
 * An MCP client connected to the Worker's `/mcp`, as an agent connects, with the owner's agents token
 * unless another, waiting on each call, made with `client`'s options if given, to the test Worker
 * unless a deployment with other `settings`.
 */
export const connect = async (
	options: {
		readonly token?: string;
		readonly client?: ConstructorParameters<typeof Client>[1];
		readonly settings?: Settings;
	} = {},
) => {
	const client = new Client({ name: "loopback-test", version: "1.0.0" }, options.client);
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
			fetch: (url, init) => fetchWorker(String(url), init, options.settings),
			requestInit: {
				headers: { Authorization: `Bearer ${options.token ?? TOKENS.owner.agents}` },
			},
		}),
	);

	return client;
};

/** The text a tool answered with, its blocks joined. */
export const textOf = (result: { readonly content?: unknown }) =>
	Array.isArray(result.content)
		? result.content.map((part: { readonly text?: string }) => part.text ?? "").join("\n")
		: "";

/**
 * The inbox `token` opens, read as the inbox reads it first, in the test Worker unless a deployment
 * with other `settings`.
 */
export const snapshotOf = async (
	token: string = TOKENS.owner.inbox,
	settings?: Settings,
): Promise<Snapshot> => {
	const response = await api("/snapshot", { token, settings });

	if (response.status !== 200) {
		throw new Error(`The snapshot answered ${response.status}: ${await response.text()}`);
	}

	return response.json();
};

/**
 * The open ask matching `test` in the inbox `token` opens, the owner's unless another, once it
 * appears, read as the inbox reads it, in the test Worker unless a deployment with other `settings`.
 */
export const opened = async (
	test: (ask: Ask) => boolean,
	token: string = TOKENS.owner.inbox,
	settings?: Settings,
): Promise<Ask> => {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		// oxlint-disable-next-line no-await-in-loop -- a poll: each read of the snapshot follows the pause after the last, until the ask appears.
		const found = (await snapshotOf(token, settings)).open.find(test);

		if (found !== undefined) {
			return found;
		}

		// oxlint-disable-next-line no-await-in-loop -- a poll: the pause before the next read of the snapshot, until the ask appears.
		await new Promise((resolve) => {
			setTimeout(resolve, 50);
		});
	}

	throw new Error("The ask never opened.");
};

/** Whether an ask is a question asking `question` first. */
export const asking = (question: string) => (ask: Ask) =>
	ask.kind === "question" && ask.prompt.questions[0]?.question === question;

/**
 * Sends what a person's store has waiting for the workspace's store, through its alarm, until its
 * `relay` table is empty: what a test does before it reads what the relay made, as none relies on
 * whether the runtime runs a due alarm by itself. The store is the one the core names for `person`
 * in the space the owner's whoami names. Ten alarms at most, failing past that.
 */
export const drain = async (person: string): Promise<void> => {
	const { space } = await (await api("/whoami")).json<{ readonly space: string }>();
	const store = exports.Person.getByName(JSON.stringify([space, person]));

	const waiting = () =>
		runInDurableObject(
			store,
			(_object, state) =>
				state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM relay").one().n,
		);

	for (let run = 0; run < 10; run += 1) {
		// oxlint-disable-next-line no-await-in-loop -- the relay table is counted after the last alarm ran, so the drain stops once it is empty.
		if ((await waiting()) === 0) {
			return;
		}

		// oxlint-disable-next-line no-await-in-loop -- an alarm runs only once the count says something waits, each after the last.
		await runDurableObjectAlarm(store);
	}

	const left = await waiting();

	if (left > 0) {
		throw new Error(`${person}'s store's relay still holds ${left} rows after ten alarms.`);
	}
};
