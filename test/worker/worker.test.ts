import type { UploadTicket } from "@loopbacktools/contract";
import { describe, expect, it } from "vitest";
import {
	api,
	BASE,
	connect,
	fetchWorker,
	opened,
	ORIGIN,
	reply,
	textOf,
	TOKENS,
} from "./helpers.ts";

/** The first message an accepted event socket receives, after which the socket is closed. */
const firstFrame = async (response: Response): Promise<{ readonly type?: string }> => {
	const socket = response.webSocket;
	if (socket === null) throw new Error(`No socket: HTTP ${response.status}`);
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

/**
 * The Worker as a deployment runs it, called through its own `fetch`: the edge in front, and the
 * core in the same Worker, reached in-process with no binding to it.
 */
describe("the Worker", () => {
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

	it("hands an agent the reply the person gave through the API, from the core in the Worker", async () => {
		const client = await connect();
		const question = "Ship it as one Worker?";
		const call = client.callTool({
			name: "ask_question",
			arguments: { question, options: [{ label: "Yes" }, { label: "No" }], project: "self-host" },
		});
		const ask = await opened(
			(open) => open.kind === "question" && open.prompt.question === question,
		);
		const replied = await reply(ask.id, {
			outcome: "answered",
			selected: ["Yes"],
			text: "One deploy.",
		});
		expect(replied.status).toBe(200);
		const result = await call;
		expect(result.isError).toBeFalsy();
		// The answer is the tool's text, as JSON: a waiting call publishes no output schema.
		expect(JSON.parse(textOf(result))).toMatchObject({
			askId: ask.id,
			reply: { outcome: "answered", selected: ["Yes"], text: "One deploy." },
		});
		await client.close();
	}, 30_000);

	it("stores an image an agent uploads, and serves it back to the space", async () => {
		const client = await connect();
		const issued = await client.callTool({
			name: "create_image_upload",
			arguments: { contentType: "image/png" },
		});
		expect(issued.isError).toBeFalsy();
		const ticket = issued.structuredContent as UploadTicket;
		expect(ticket.uploadUrl.startsWith(`${BASE}/uploads/default/`)).toBe(true);
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const stored = await fetchWorker(ticket.uploadUrl, {
			method: "PUT",
			body: png,
			headers: { "Content-Type": "image/png" },
		});
		expect(stored.status).toBe(201);
		const file = await api(`/files/${ticket.uploadId}`);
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
		const opened = await fetchWorker(`${BASE}/events`, {
			headers: {
				Upgrade: "websocket",
				"Sec-WebSocket-Protocol": "loopback.v1",
				Authorization: `Bearer ${TOKENS.owner}`,
			},
		});
		expect(opened.status).toBe(101);
		expect((await firstFrame(opened)).type).toBe("snapshot");

		const issued = await api("/events/tickets", { method: "POST" });
		expect(issued.status).toBe(201);
		const { ticket } = (await issued.json()) as { ticket: string };
		const ticketed = await fetchWorker(`${BASE}/events`, {
			headers: {
				Upgrade: "websocket",
				"Sec-WebSocket-Protocol": `loopback.v1, loopback.ticket.${ticket}`,
			},
		});
		expect(ticketed.status).toBe(101);
		expect((await firstFrame(ticketed)).type).toBe("snapshot");
	});

	it("links an agent to the inbox on its own origin", async () => {
		const client = await connect();
		const result = await client.callTool({ name: "open_inbox", arguments: {} });
		expect(result.structuredContent).toEqual({ url: `${ORIGIN}/w/default` });
		const ask = await client.callTool({ name: "open_inbox", arguments: { askId: "ask-1" } });
		expect(ask.structuredContent).toEqual({ url: `${ORIGIN}/w/default/asks/ask-1` });
		await client.close();
	});
});
