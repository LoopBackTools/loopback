/**
 * Checks a deployed Loopback end to end, through its own URL, as an agent and an inbox reach it: the
 * agent with one person's agents token, and their inbox with the same person's inbox token, which
 * alone answers.
 *
 *     node scripts/smoke.ts <edge-origin> <inbox-token> <agents-token>
 *
 * It stops at the first check that fails, with a non-zero exit. What it opens it closes: each ask is
 * answered or dismissed.
 */
import { EDGE_ROUTES, EVENTS_PROTOCOL, TICKET_PROTOCOL_PREFIX } from "@loopbacktools/contract";
import { AGENT_OPERATIONS } from "@loopbacktools/server/edge";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Json, JsonObject } from "./json.ts";

const [origin, inboxToken, agentsToken, ...more] = process.argv.slice(2);

if (
	origin === undefined ||
	inboxToken === undefined ||
	agentsToken === undefined ||
	more.length > 0
) {
	// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stderr.write throws.
	console.error("Usage: node scripts/smoke.ts <edge-origin> <inbox-token> <agents-token>");
	process.exit(2);
}

const api = `${origin}/api/v1`;

/** The person's inbox, which reads and answers. */
const auth = { Authorization: `Bearer ${inboxToken}` };

/** Their agent, which asks. */
const agent = { Authorization: `Bearer ${agentsToken}` };
const project = "loopback-smoke";

const check = async (what: string, test: () => Promise<string | void>) => {
	const started = Date.now();

	try {
		const said = await test();
		// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stdout.write throws.
		console.log(
			`ok   ${what} (${Date.now() - started} ms)${said === undefined ? "" : `: ${said}`}`,
		);
	} catch (error) {
		// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stderr.write throws.
		console.error(`FAIL ${what}: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}
};

const expect = (condition: boolean, message: string) => {
	if (!condition) {
		throw new Error(message);
	}
};

const json = async (response: Response) => {
	const text = await response.text();

	try {
		// SAFETY: the API answers with a JSON object.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the API's JSON, read as an object; checking it would add a refusal.
		return JSON.parse(text) as JsonObject;
	} catch {
		throw new Error(`${response.status}, not JSON: ${text.slice(0, 200)}`);
	}
};

/** A tool's text, its blocks joined. */
const textOf = (result: { readonly content?: unknown }): string =>
	// SAFETY: a tool's result content is a list of content blocks.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tool's result, read as this shape; checking it would add a refusal.
	((result.content as Array<{ type: string; text?: string }> | undefined) ?? [])
		.map((block) => block.text ?? "")
		.join("\n");

/** An ask as the inbox names it: its id, and the person whose store holds it. */
interface AskRef {
	readonly id: string;
	readonly owner: string;
}

/** `?owner=<owner>` for an ask named by its owner, as every call on one ask names it. */
const ownerQuery = (ask: AskRef) => `?owner=${encodeURIComponent(ask.owner)}`;

/** The open ask whose first question is `text`, once it appears: looked for every 200 ms, fifty times. */
const openAsk = async (
	text: string,
	tries = 50,
): Promise<AskRef & { readonly version: number }> => {
	const snapshot = await json(await fetch(`${api}/snapshot`, { headers: auth }));

	// SAFETY: the snapshot's open is its list of open asks.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the snapshot's open asks, read as this shape; checking it would add a refusal.
	const open = snapshot["open"] as Array<{
		id: string;
		owner: string;
		version: number;
		prompt: { questions?: Array<{ question: string }> };
	}>;

	const found = open.find((ask) => ask.prompt.questions?.[0]?.question === text);

	if (found !== undefined) {
		return found;
	}

	if (tries === 0) {
		throw new Error(`The ask "${text}" never opened.`);
	}

	await new Promise((resolve) => {
		setTimeout(resolve, 200);
	});

	return openAsk(text, tries - 1);
};

/** The person replies to an ask from their inbox, the only credential that may. */
const reply = async (ask: AskRef, body: Json) => {
	const response = await fetch(`${api}/asks/${ask.id}/reply${ownerQuery(ask)}`, {
		method: "POST",
		headers: { ...auth, "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

	expect(response.status === 200, `the reply was answered ${response.status}`);
};

/** A 1 KB PNG: the signature, then filler. */
const png = new Uint8Array(1024);

png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

for (let index = 8; index < png.length; index += 1) {
	png[index] = index % 251;
}

await check("GET /llms.txt answers 200 text/plain", async () => {
	const response = await fetch(`${origin}/llms.txt`);
	expect(response.status === 200, `status ${response.status}`);
	expect(
		(response.headers.get("Content-Type") ?? "").startsWith("text/plain"),
		`Content-Type ${response.headers.get("Content-Type")}`,
	);
});

await check("/mcp refuses a request without a token, with a challenge", async () => {
	const response = await fetch(`${origin}/mcp`, { method: "POST", body: "{}" });
	expect(response.status === 401, `status ${response.status}`);
	expect(response.headers.get("WWW-Authenticate") !== null, "no WWW-Authenticate");
});

/** Who the two tokens are: one person, whose store holds what their agent asks and uploads. */
let person = "";

await check("the two tokens are one person's", async () => {
	const [inbox, agents] = await Promise.all(
		[auth, agent].map(async (headers) => {
			const whoami = await json(await fetch(`${api}/whoami`, { headers }));

			// SAFETY: whoami names its actor by id, when it has one.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- whoami's actor, read as this shape; checking it would add a refusal.
			return (whoami["actor"] as { id?: string } | undefined)?.id;
		}),
	);

	expect(inbox !== undefined && inbox === agents, `the inbox's is ${inbox}, the agents' ${agents}`);
	person = inbox ?? "";

	return person;
});

const client = new Client({ name: "loopback-smoke", version: "1.0.0" });

await client.connect(
	new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: agent } }),
);

/** The tools the Worker serves: the agent operations of the server it is built on, by name. */
const TOOLS = Object.keys(AGENT_OPERATIONS).toSorted();

await check(`MCP lists the ${TOOLS.length} tools`, async () => {
	const names = (await client.listTools()).tools.map((tool) => tool.name).toSorted();
	expect(names.join(", ") === TOOLS.join(", "), `the tools are ${names.join(", ")}`);
});

await check("the inbox's reply is refused to the agent's token", async () => {
	const response = await fetch(`${api}/asks/nothing0/reply?owner=${encodeURIComponent(person)}`, {
		method: "POST",
		headers: { ...agent, "Content-Type": "application/json" },
		body: JSON.stringify({ outcome: "dismissed" }),
	});

	const body = await json(response);
	expect(
		response.status === 403 && body["code"] === "reply.not_a_person",
		`answered ${response.status} ${JSON.stringify(body)}`,
	);
});

await check("a blocking ask_question wakes within 5 s of the reply", async () => {
	const question = `Smoke test ${new Date().toISOString()}?`;

	const call = client.callTool(
		{ name: "ask_question", arguments: { questions: [{ question }], project } },
		{ timeout: 60_000, resetTimeoutOnProgress: true, onprogress: () => {} },
	);

	const ask = await openAsk(question);
	const replied = Date.now();
	await reply(ask, {
		outcome: "answered",
		version: ask.version,
		answers: [{ question: "1", selected: [], text: "Smoke." }],
	});
	const result = await call;
	const woke = Date.now() - replied;
	expect(result.isError !== true, `the tool failed: ${JSON.stringify(result.content)}`);
	// The reply is the tool's text: what it means, in words, naming the ask.
	const told = textOf(result);
	expect(
		told.includes(`(${ask.id})`) && told.includes('They wrote: "Smoke."'),
		`the tool answered: ${told.slice(0, 200)}`,
	);
	expect(woke < 5000, `woke ${woke} ms after the reply`);

	return `${ask.id}, woke ${woke} ms after the reply`;
});

await check("an image uploads with create_upload and reads back the same", async () => {
	const issued = await client.callTool({
		name: "create_upload",
		arguments: { contentType: "image/png" },
	});

	// The ticket is the tool's text: the upload's id, then the command that uploads to its address.
	const ticket = textOf(issued);
	const uploadId = /^Upload ready \(([^)]+)\)/.exec(ticket)?.[1];
	const uploadUrl = /@FILE '([^']+)'/.exec(ticket)?.[1];
	expect(
		uploadId !== undefined && uploadUrl !== undefined,
		`the ticket isn't one: ${ticket.slice(0, 200)}`,
	);

	const stored = await fetch(uploadUrl ?? "", {
		method: "PUT",
		headers: { "Content-Type": "image/png" },
		body: png,
	});

	expect(stored.status === 201, `PUT answered ${stored.status}: ${await stored.text()}`);

	// The agent's upload is in its person's store: read back by naming them.
	const file = await fetch(
		`${api}/files/${uploadId ?? ""}${ownerQuery({ id: uploadId ?? "", owner: person })}`,
		{ headers: auth },
	);

	expect(file.status === 200, `GET answered ${file.status}`);
	const bytes = new Uint8Array(await file.arrayBuffer());
	expect(
		bytes.length === png.length && bytes.every((byte, index) => byte === png[index]),
		`read back ${bytes.length} bytes, not the same ${png.length}`,
	);

	return uploadId;
});

await check("the event socket sends the person's store, then a new ask", async () => {
	const issued = await json(
		await fetch(`${api}/events/tickets?feed=own`, { method: "POST", headers: auth }),
	);

	const socket = new WebSocket(`${origin.replace(/^http/, "ws")}${EDGE_ROUTES.events}`, [
		EVENTS_PROTOCOL,
		// oxlint-disable-next-line typescript/no-base-to-string -- the ticket the API issued, any JSON, offered as String() writes it; checking it is a string first would add a refusal.
		`${TICKET_PROTOCOL_PREFIX}${String(issued["ticket"])}`,
	]);

	const frames: Array<{ type: string; ask?: AskRef }> = [];
	const question = `Socket smoke test ${new Date().toISOString()}?`;

	const done = new Promise<AskRef>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`frames: ${JSON.stringify(frames)}`)), 15_000);
		socket.addEventListener("error", () => reject(new Error("the socket failed to open")));
		socket.addEventListener("message", (event) => {
			// SAFETY: each events frame is a JSON object with its type.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an events frame, read as this shape; checking it would add a refusal.
			const frame = JSON.parse(String(event.data)) as { type: string; ask?: AskRef };
			frames.push(frame);

			if (frames.length === 1) {
				expect(frame.type === "snapshot", `first frame ${frame.type}`);
				void client
					.callTool(
						{ name: "ask_question", arguments: { questions: [{ question }], project } },
						{ timeout: 60_000, resetTimeoutOnProgress: true, onprogress: () => {} },
					)
					.catch(() => {});
			} else if (frame.type === "ask.opened" && frame.ask !== undefined) {
				clearTimeout(timer);
				resolve(frame.ask);
			}
		});
	});

	const ask = await done;
	socket.close();
	await reply(ask, { outcome: "dismissed" });

	return ask.id;
});

await client.close();

// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stdout.write throws.
console.log("Every check passed.");
