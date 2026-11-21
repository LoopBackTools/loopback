/**
 * Drives the MCP traffic an agent sends, at a deployment, so its CPU per request can be read back
 * from Workers observability (scripts/cpu-report.ts). Run it against a copy deployed with
 * `pnpm exec cf deploy --mode cpu-check --secrets-file <file>`, a Worker of its own,
 * `<name>-cpu-check`, held to Workers Free's 10 ms of CPU per request (`pnpm run deploy` refuses
 * `--mode`, since it deploys the live Worker), with one person's two tokens: their agents', which
 * asks, and their inbox's, which answers:
 *
 *   LOOPBACK_URL=https://loopback-cpu-check.<subdomain>.workers.dev \
 *     LOOPBACK_AGENTS_TOKEN=... LOOPBACK_INBOX_TOKEN=... node scripts/cpu-check.ts
 *
 * Every request names its MCP method in `Mcp-Method`, which the report groups by. It takes about
 * two minutes: one blocking question waits 90 seconds for its answer, or `CPU_CHECK_WAIT_MS`.
 */

const url = process.env["LOOPBACK_URL"]?.replace(/\/$/, "");
const agentsToken = process.env["LOOPBACK_AGENTS_TOKEN"];
const inboxToken = process.env["LOOPBACK_INBOX_TOKEN"];

if (url === undefined || agentsToken === undefined || inboxToken === undefined) {
	// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stderr.write throws.
	console.error("Set LOOPBACK_URL, LOOPBACK_AGENTS_TOKEN and LOOPBACK_INBOX_TOKEN.");
	process.exit(2);
}

/**
 * The longest the check holds a listen stream open. A deployment that publishes nothing should close
 * it at once; one that doesn't would hold it, and the check, open for good.
 */
const LISTEN_HOLD_MS = Number(process.env["CPU_CHECK_LISTEN_MS"] ?? 300_000);

/** How long the blocking question waits for its answer: longer waits show the CPU each lap costs. */
const BLOCKING_WAIT_MS = Number(process.env["CPU_CHECK_WAIT_MS"] ?? 90_000);

/** The agent's credential, on every MCP request. */
const auth = { Authorization: `Bearer ${agentsToken}` };

/** The person's inbox's, on every API call: only it answers. */
const inbox = { Authorization: `Bearer ${inboxToken}` };

const pause = (ms: number) =>
	new Promise((resolve) => {
		setTimeout(resolve, ms);
	});

interface Message {
	readonly id?: number;
	readonly method?: string;
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- the deployment's JSON, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	readonly result?: Record<string, unknown>;
	readonly error?: { readonly code: number; readonly message: string };
}

let nextId = 1;

/**
 * One 2026-07-28 request, read to the end of its response or until `holdMs` has passed, with every
 * message it carried.
 */
const rpc = async (
	method: string,
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- the deployment's JSON, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	params: Record<string, unknown>,
	options: {
		readonly name?: string;
		readonly progress?: boolean;
		readonly holdMs?: number;
	} = {},
): Promise<{
	readonly answer: Message | undefined;
	readonly messages: Array<Message>;
	readonly ms: number;
	readonly cut: boolean;
}> => {
	const id = nextId++;
	const started = Date.now();

	const headers = {
		...auth,
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": "2026-07-28",
		"Mcp-Method": method,
	};

	const meta = {
		"io.modelcontextprotocol/protocolVersion": "2026-07-28",
		"io.modelcontextprotocol/clientInfo": { name: "cpu-check", version: "1.0.0" },
		"io.modelcontextprotocol/clientCapabilities": {},
	};

	const response = await fetch(`${url}/mcp`, {
		method: "POST",
		headers: options.name === undefined ? headers : { ...headers, "Mcp-Name": options.name },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				_meta: options.progress === true ? { progressToken: id, ...meta } : meta,
			},
		}),
	});

	// Read the body as it streams, cutting it off once it has been held `holdMs`.
	const reader = (response.body ?? new Response("").body)?.getReader();

	if (reader === undefined) {
		throw new Error(`${method} answered with no body.`);
	}

	const decoder = new TextDecoder();
	let body = "";
	let cut = false;
	const deadline = started + (options.holdMs ?? Infinity);

	for (;;) {
		const left = deadline - Date.now();

		const next = await Promise.race([
			reader.read(),
			...(Number.isFinite(left) ? [pause(Math.max(left, 0)).then(() => "cut" as const)] : []),
		]);

		if (next === "cut") {
			cut = true;
			await reader.cancel();
			break;
		}

		if (next.done) {
			break;
		}

		// oxlint-disable-next-line typescript/no-unsafe-argument -- Node's fetch types a body's chunks as any; they are the bytes TextDecoder takes.
		body += decoder.decode(next.value, { stream: true });
	}

	const messages = (
		body.startsWith("{")
			? [body]
			: body
					.split("\n")
					.filter((line) => line.startsWith("data:"))
					.map((line) => line.slice(5).trim())
	).map((frame) => {
		// SAFETY: each frame the deployment streams is one JSON-RPC message.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an MCP message from the deployment, read as this shape; checking it would add a refusal.
		return JSON.parse(frame) as Message;
	});

	return {
		answer: messages.find((message) => message.id === id),
		messages,
		ms: Date.now() - started,
		cut,
	};
};

const api = (path: string, init: RequestInit = {}) => {
	const headers = new Headers(init.headers);
	headers.set("Authorization", inbox.Authorization);

	return fetch(`${url}/api/v1${path}`, { ...init, headers });
};

/** An open ask as the inbox reads it: its id, its owner, whose store holds it, and its version. */
interface OpenAsk {
	readonly id: string;
	readonly owner: string;
	readonly version: number;
}

const reply = (ask: OpenAsk, text: string) =>
	api(`/asks/${ask.id}/reply?owner=${encodeURIComponent(ask.owner)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			outcome: "answered",
			version: ask.version,
			answers: [{ question: "1", selected: [], text }],
		}),
	});

/** The open ask whose first question is `question`, once it appears. */
const openAsk = async (question: string): Promise<OpenAsk> => {
	for (let attempt = 0; attempt < 50; attempt += 1) {
		// SAFETY: the API answers /snapshot with its open asks.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the deployment's snapshot, read as this shape; checking it would add a refusal.
		const snapshot = (await (await api("/snapshot")).json()) as {
			readonly open: ReadonlyArray<
				OpenAsk & {
					readonly prompt: { readonly questions?: ReadonlyArray<{ readonly question: string }> };
				}
			>;
		};

		const found = snapshot.open.find((ask) => ask.prompt.questions?.[0]?.question === question);

		if (found !== undefined) {
			return found;
		}

		await pause(200);
	}

	throw new Error(`The ask "${question}" never opened.`);
};

const run = Date.now().toString(36);

// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stdout.write throws.
const report = (line: string) => console.log(`${new Date().toISOString()}  ${line}`);

report(`server/discover: ${(await rpc("server/discover", {})).ms} ms`);

for (let i = 0; i < 20; i += 1) {
	await rpc("tools/list", {});
}

report("tools/list ×20: done");

const listen = await rpc(
	"subscriptions/listen",
	{ notifications: { toolsListChanged: true } },
	{ holdMs: LISTEN_HOLD_MS },
);

report(
	`subscriptions/listen: ${listen.cut ? "still open, cut" : "closed"} after ${listen.ms} ms, ${listen.messages.length} frames`,
);

// A blocking question, answered after 90 seconds.
const blockingQuestion = `CPU check wait ${run}?`;

const blocking = rpc(
	"tools/call",
	{
		name: "ask_question",
		arguments: { questions: [{ question: blockingQuestion }], project: "cpu-check" },
	},
	{ name: "ask_question", progress: true },
);

const blockingAsk = await openAsk(blockingQuestion);

await pause(BLOCKING_WAIT_MS);

await reply(blockingAsk, "Answered by the CPU check.");

const waited = await blocking;

report(
	`blocking wait: ${waited.ms} ms, ${waited.messages.length - 1} progress frames, ${waited.answer?.error === undefined ? "answered" : `error ${waited.answer.error.message}`}`,
);

// One image upload: a 1×1 PNG, to the address the ticket's text gives in its command.
const ticketCall = await rpc(
	"tools/call",
	{ name: "create_upload", arguments: { contentType: "image/png" } },
	{ name: "create_upload" },
);

// SAFETY: a tool's result content is a list of content blocks.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tool's result, read as this shape; checking it would add a refusal.
const ticketContent = ticketCall.answer?.result?.["content"] as
	| ReadonlyArray<{ readonly text?: string }>
	| undefined;

const ticketText = (ticketContent ?? []).map((block) => block.text ?? "").join("\n");
const uploadUrl = /@FILE '([^']+)'/.exec(ticketText)?.[1];

if (uploadUrl === undefined) {
	throw new Error(`create_upload answered no ticket: ${ticketText}`);
}

const png = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	),
	(c) => c.charCodeAt(0),
);

const put = await fetch(uploadUrl, {
	method: "PUT",
	headers: { "Content-Type": "image/png" },
	body: png,
});

report(`upload: HTTP ${put.status}`);
