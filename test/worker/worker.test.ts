import { EVENTS_PROTOCOL, TICKET_PROTOCOL_PREFIX } from "@loopbacktools/contract";
import type { Ask } from "@loopbacktools/contract";
// oxlint-disable-next-line import-x/no-namespace -- every export of the server's /core, to find each store it has among them.
import * as core from "@loopbacktools/server/core";
import { AGENT_OPERATIONS } from "@loopbacktools/server/edge";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { DurableObject } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
// oxlint-disable-next-line import-x/no-namespace -- every export of the Worker, to compare with /core's.
import * as worker from "../../src/worker.ts";
import {
	api,
	asking,
	BASE,
	connect,
	drain,
	fetchWorker,
	json,
	opened,
	ORIGIN,
	ownerQuery,
	reply,
	snapshotOf,
	textOf,
	TOKENS,
} from "./helpers.ts";
import type { Settings } from "./helpers.ts";

/** The first message an accepted event socket receives, after which the socket is closed. */
const firstFrame = async (response: Response): Promise<{ readonly type?: string }> => {
	const socket = response.webSocket;

	if (socket === null) {
		throw new Error(`No socket: HTTP ${response.status}`);
	}

	const arrived = new Promise<{ readonly type?: string }>((resolve) => {
		socket.addEventListener("message", (event) => resolve(JSON.parse(String(event.data))), {
			once: true,
		});
	});

	socket.accept();
	const frame = await arrived;
	socket.close();

	return frame;
};

/** One of the server's `/core` exports. */
type CoreExport = (typeof core)[keyof typeof core];

/**
 * Whether an export of `/core` is a store: a class that extends `DurableObject`, as its chain says.
 * A hook's key is a symbol, which `Object` boxes so that its chain can be walked too: it never meets
 * `DurableObject`.
 */
const isStore = (value: CoreExport): boolean => {
	let at = Reflect.getPrototypeOf(Object(value));

	while (at !== null) {
		if (at === DurableObject) {
			return true;
		}

		at = Reflect.getPrototypeOf(at);
	}

	return false;
};

/**
 * The Worker as a deployment runs it, called through its own `fetch`: the edge in front, and the
 * core in the same Worker, reached in-process with no binding to it.
 */
describe("the Worker", () => {
	it("exports the server's Core and every store /core exports, as /core exports them", () => {
		const stores = Object.entries(core).flatMap(([name, value]) => (isStore(value) ? [name] : []));

		expect(stores.toSorted()).toEqual(["Person", "Room", "Space"]);

		for (const name of ["Core", ...stores]) {
			expect(Object.entries(worker).find(([exported]) => exported === name)?.[1], name).toBe(
				Object.entries(core).find(([exported]) => exported === name)?.[1],
			);
		}
	});

	it("tells agents how to connect in its llms.txt, as plain text", async () => {
		const response = await fetchWorker(`${ORIGIN}/llms.txt`);
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toMatch(/^text\/plain\b/);
		const text = await response.text();
		expect(text).toContain(`${ORIGIN}/mcp`);
		// The inbox is on the Worker's own origin.
		expect(text).toContain(`their inbox at ${ORIGIN}`);
	});

	it("refuses an agent without a token, with a challenge", async () => {
		const response = await fetchWorker(`${ORIGIN}/mcp`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
		});

		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="loopback"');
		expect(await response.json()).toMatchObject({ code: "auth.unauthorized" });
	});

	it("serves an agent every tool the server has but submit_feedback, as it has nowhere to send a report", async () => {
		const client = await connect();
		const { tools } = await client.listTools();

		expect(tools.map((tool) => tool.name).toSorted()).toEqual(
			Object.keys(AGENT_OPERATIONS)
				.filter((name) => name !== "submit_feedback")
				.toSorted(),
		);
	});

	it("hands an agent the reply the person gave through the API, from the core in the Worker", async () => {
		const client = await connect();
		const question = "Ship it as one Worker?";

		const call = client.callTool({
			name: "ask_question",
			arguments: {
				questions: [{ question, options: [{ label: "Yes" }, { label: "No" }] }],
				project: "self-host",
			},
		});

		const ask = await opened(asking(question));

		const replied = await reply(ask, {
			outcome: "answered",
			version: 1,
			answers: [{ question: "1", selected: ["Yes"], text: "One deploy." }],
		});

		expect(replied.status).toBe(200);
		const result = await call;
		expect(result.isError).toBeFalsy();
		// The answer is the tool's text: what the reply means, in words.
		expect(result.structuredContent).toBeUndefined();
		expect(textOf(result)).toBe(
			`Answered: question "${question}" (${ask.id}).\nQuestion 1: "Yes". They wrote: "One deploy."`,
		);
		await client.close();
	}, 30_000);

	it("stores an image an agent uploads, and serves it back to the person whose store holds it", async () => {
		const client = await connect();

		const issued = await client.callTool({
			name: "create_upload",
			arguments: { contentType: "image/png" },
		});

		expect(issued.isError).toBeFalsy();
		// The ticket is the tool's text: the upload's id, then the command that uploads to its address.
		const text = textOf(issued);
		const uploadId = /^Upload ready \(([a-z2-7]{8})\)/.exec(text)?.[1] ?? "";
		const uploadUrl = /@FILE '([^']+)'/.exec(text)?.[1] ?? "";
		expect(uploadId).not.toBe("");
		expect(uploadUrl.startsWith(`${BASE}/uploads/default/`)).toBe(true);
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

		const stored = await fetchWorker(uploadUrl, {
			method: "PUT",
			body: png,
			headers: { "Content-Type": "image/png" },
		});

		expect(stored.status).toBe(201);
		// In the owner's store, as their agent uploaded it there: read back by naming them.
		const file = await api(`/files/${uploadId}${ownerQuery({ id: uploadId, owner: "owner" })}`);
		expect(file.status).toBe(200);
		expect(file.headers.get("Content-Type")).toBe("image/png");
		expect(new Uint8Array(await file.arrayBuffer())).toEqual(png);
		await client.close();
	}, 30_000);

	// That the API's routes run before the inbox's page is the deployed config's `runWorkerFirst`,
	// which test/config.test.ts holds; this Worker has no assets.
	it("answers a route the API doesn't have with its JSON 404", async () => {
		const response = await api("/nope");
		expect(response.status).toBe(404);
		expect(response.headers.get("Content-Type")).toMatch(/^application\/json\b/);
		expect(await response.json()).toEqual({ code: "not_found", message: "No such route." });
	});

	it("opens the inbox's event socket from the core in the Worker, with a token or a ticket", async () => {
		const authorized = await fetchWorker(`${BASE}/events?feed=own`, {
			headers: {
				Upgrade: "websocket",
				"Sec-WebSocket-Protocol": EVENTS_PROTOCOL,
				Authorization: `Bearer ${TOKENS.owner.inbox}`,
			},
		});

		expect(authorized.status).toBe(101);
		expect((await firstFrame(authorized)).type).toBe("snapshot");

		// An inbox follows two feeds, its person's store and the workspace's: a ticket names one.
		const issued = await api("/events/tickets?feed=workspace", { method: "POST" });
		expect(issued.status).toBe(201);
		const { ticket } = await issued.json<{ ticket: string }>();

		const ticketed = await fetchWorker(`${BASE}/events`, {
			headers: {
				Upgrade: "websocket",
				"Sec-WebSocket-Protocol": `${EVENTS_PROTOCOL}, ${TICKET_PROTOCOL_PREFIX}${ticket}`,
			},
		});

		expect(ticketed.status).toBe(101);
		// The core accepts the events protocol alone: the ticket offered beside it never reaches it, so
		// the protocol the socket opened with, which the client reads, is that one.
		expect(ticketed.headers.get("Sec-WebSocket-Protocol")).toBe(EVENTS_PROTOCOL);
		expect((await firstFrame(ticketed)).type).toBe("snapshot");
	});

	it("links an agent to the inbox on its own origin", async () => {
		const client = await connect();
		const result = await client.callTool({ name: "open_inbox", arguments: {} });
		expect(textOf(result)).toBe(`${ORIGIN}/w/default`);
		// An agent's asks are its person's: a link to one names them as its owner.
		const ask = await client.callTool({ name: "open_inbox", arguments: { askId: "ask-1" } });
		expect(textOf(ask)).toBe(`${ORIGIN}/w/default/asks/ask-1?owner=owner`);
		await client.close();
	});

	it("lists the server's skills by name to a fresh client on 2026-07-28, each SKILL.md as its entry says", async () => {
		const client = await connect({ client: { versionNegotiation: { mode: "auto" } } });
		// Claude Code asks for a server's skills only on a connection that negotiated 2026-07-28.
		expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");

		const skills = new SkillsClient(client);
		expect(skills.supported).toBe(true);

		const { skills: listed, invalid } = await skills.list();
		expect(invalid).toEqual([]);
		expect(listed.map((skill) => skill.frontmatter.name).toSorted()).toEqual([
			"handoff",
			"release",
		]);

		// Its size, its digest and its frontmatter, each checked against the entry: a mismatch throws.
		const files = await Promise.all(listed.map(async (skill) => skills.read(skill)));
		expect(files.map((file) => file.verified)).toEqual([true, true]);

		await client.close();
	});
});

/**
 * The people `LOOPBACK_TOKENS` names, each with a store of their own in this Worker: their agents'
 * asks are theirs, a group holds any of them, and an ask shared with a group reaches the people in
 * it, who answer it from their own inbox.
 */
describe("the Worker's people", () => {
	it("keeps each person's asks in their own store", async () => {
		const client = await connect({ token: TOKENS.owner.agents });
		const question = "Kept in the owner's store?";

		const call = client.callTool({
			name: "ask_question",
			arguments: { questions: [{ question }], project: "self-host" },
		});

		const ask = await opened(asking(question));
		expect(ask.owner).toBe("owner");
		const adas = await snapshotOf(TOKENS.ada.inbox);
		expect([...adas.open, ...adas.recent].filter(asking(question))).toEqual([]);
		expect((await reply(ask, { outcome: "dismissed" })).status).toBe(200);
		expect((await call).isError).toBeFalsy();
		await client.close();
	}, 30_000);

	it("lists each named person once for a group", async () => {
		const response = await api("/people");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			people: [
				{ id: "owner", name: "owner" },
				{ id: "ada", name: "ada" },
			],
		});
	});

	it("lets a person's inbox manage groups, and turns their agents away", async () => {
		const made = await api("/groups", { ...json({ name: "Backend" }), token: TOKENS.ada.inbox });
		expect(made.status).toBe(201);
		expect(await made.json()).toMatchObject({ name: "Backend", members: [] });

		const refused = await api("/groups", {
			...json({ name: "Backend" }),
			token: TOKENS.ada.agents,
		});

		expect(refused.status).toBe(403);
		expect(await refused.json()).toEqual({
			code: "reply.not_a_person",
			message: "Only the person can change groups: this credential is an agent's.",
		});
	});

	it("shares an ask with a group, and its people find it and answer it", async () => {
		const client = await connect({ token: TOKENS.owner.agents });
		const question = "Shared with the reviewers?";

		const call = client.callTool({
			name: "ask_question",
			arguments: {
				questions: [{ question, options: [{ label: "Yes" }, { label: "No" }] }],
				project: "self-host",
			},
		});

		const ask = await opened(asking(question));
		const made = await api("/groups", json({ name: "Reviewers" }));
		expect(made.status).toBe(201);
		const group = await made.json<{ readonly id: string }>();
		const filled = await api(`/groups/${group.id}/members`, json({ members: ["ada"] }, "PUT"));
		expect(filled.status).toBe(200);

		const shared = await api(
			`/asks/${ask.id}/audience${ownerQuery(ask)}`,
			json({ workspace: false, groups: [group.id], canDecide: true }, "PUT"),
		);

		expect(shared.status).toBe(200);
		await drain("owner");
		const found = await opened(asking(question), TOKENS.ada.inbox);
		expect(found).toMatchObject({ id: ask.id, owner: "owner" });

		const answered = await reply(
			found,
			{ outcome: "answered", version: 1, answers: [{ question: "1", selected: ["Yes"] }] },
			TOKENS.ada.inbox,
		);

		expect(answered.status).toBe(200);
		const result = await call;
		expect(result.isError).toBeFalsy();
		// A sharee's answer reaches the agent named and quoted, as the person it is, never as the owner's.
		expect(textOf(result)).toBe(
			`Answered: question "${question}" (${ask.id}), by "ada", whom owner shared this with.\nQuestion 1: "Yes"`,
		);
		await client.close();
	}, 30_000);
});

/** Dee and Priya, each by their two tokens, as a deployment's `LOOPBACK_TOKENS` names them. */
const DEE_AND_PRIYA = {
	dee: {
		inbox: "dee-inbox-0123456789abcdef0123456789abcdef0",
		agents: "dee-agents-0123456789abcdef0123456789abcdef0",
	},
	priya: {
		inbox: "priya-inbox-0123456789abcdef0123456789abcdef",
		agents: "priya-agents-0123456789abcdef0123456789abcdef",
	},
} as const;

/** A deployment whose tokens let in Dee and Priya, and no one else. */
const THEIRS: Settings = { LOOPBACK_TOKENS: JSON.stringify(DEE_AND_PRIYA) };

/** An audience of these people alone, who can answer what they're shown. */
const toPeople = (people: ReadonlyArray<string>) =>
	json({ workspace: false, groups: [], canDecide: true, people: [...people] }, "PUT");

/**
 * Who a thread may be shared with is the people the deployment's tokens name: the edge refuses a
 * name outside them, before the core hears of it.
 */
describe("sharing a thread with people", () => {
	it("shares Dee's thread with Priya, who finds it and answers it, and refuses a name outside the tokens", async () => {
		const { dee, priya } = DEE_AND_PRIYA;
		const client = await connect({ token: dee.agents, settings: THEIRS });
		const question = "Shared with Priya?";

		const call = client.callTool({
			name: "ask_question",
			arguments: {
				questions: [{ question, options: [{ label: "Yes" }, { label: "No" }] }],
				project: "self-host",
			},
		});

		const ask = await opened(asking(question), dee.inbox, THEIRS);
		expect(ask.owner).toBe("dee");
		const sharing = `/asks/${ask.id}/audience${ownerQuery(ask)}`;

		const shared = await api(sharing, {
			...toPeople(["priya"]),
			token: dee.inbox,
			settings: THEIRS,
		});

		expect(shared.status).toBe(200);
		expect((await shared.json<Ask>()).audience.people).toEqual(["priya"]);

		const refused = await api(sharing, {
			...toPeople(["priya", "mallory"]),
			token: dee.inbox,
			settings: THEIRS,
		});

		expect(refused.status).toBe(422);

		expect(await refused.json()).toEqual({
			code: "audience.unknown_person",
			message: "This workspace has no person mallory.",
		});

		await drain("dee");
		const found = await opened(asking(question), priya.inbox, THEIRS);
		expect(found).toMatchObject({ id: ask.id, owner: "dee", audience: { people: ["priya"] } });

		const answered = await reply(
			found,
			{ outcome: "answered", version: 1, answers: [{ question: "1", selected: ["Yes"] }] },
			priya.inbox,
			THEIRS,
		);

		expect(answered.status).toBe(200);
		const result = await call;
		expect(result.isError).toBeFalsy();
		expect(textOf(result)).toBe(
			`Answered: question "${question}" (${ask.id}), by "priya", whom dee shared this with.\nQuestion 1: "Yes"`,
		);
		await client.close();
	}, 30_000);
});
