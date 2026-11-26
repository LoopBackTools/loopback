import type { EngineInterface, On } from "claude-code";
import { asks } from "./asking.js";
import { fieldsIn, fieldsOf, textOf } from "./json.js";
import type { JsonObject } from "./json.js";

/**
 * The plugin's mod: what Claude Code does that the settings hooks beside it can't follow. It turns
 * Claude Code's own question to Loopback's ask_question, puts a call auto mode's classifier would
 * block to the person as a permission prompt, tells Loopback what the terminal answered, and
 * sends back a turn that ends by asking the person in the conversation, but not one they typed at the
 * terminal, where they are. It decides nothing for the person, holds no turn, and prints one line, once,
 * for each reason Loopback can't take a call. What waits for the person, a plan or a permission, is a
 * settings hook's (hooks.json), as Claude Code shows its own prompt beside one, and hides it behind a
 * permission a mod asks for.
 */

/** The plugin's MCP server, by its key in .mcp.json. */
const SERVER = "loopback";

/**
 * The name Claude Code runs it under. Under any other, it is a server the person added that reaches the
 * same Loopback: the agent's tools come under that name, which the plugin doesn't allow unasked, so
 * nothing is turned to them.
 */
const OWN_SERVER = "plugin:loopback:loopback";

/** The version of the plugin's calls. */
const VERSION = 1;

/** How long a call that holds nothing up may go without an answer. */
const CALL_MS = 10_000;

/** How long a question waits to hear that Loopback takes asks. */
const CHECK_MS = 3000;

/** Why Loopback can't take a call: the cause, which is said once, and the line that says it. */
interface Unable {
	readonly cause: string;
	readonly line: string;
}

/** What Loopback answered a call with, and whether by the plugin's own server, or why it couldn't take it. */
type Answer = { readonly text: string; readonly own: boolean } | { readonly unable: Unable };

/** What goes without Loopback. */
const STAYS = "Questions, plans and permission prompts stay in this terminal.";

const NOT_SIGNED_IN = "Not signed in to Loopback: run /mcp.";

const NOT_CONNECTED = "Not connected to Loopback: run /mcp to see why.";

const NO_ANSWER: Unable = { cause: "no-answer", line: `Loopback didn't answer. ${STAYS}` };

const NOT_TAKEN: Unable = {
	cause: "not-taken",
	line: `Loopback couldn't take the plugin's call. If it goes on, update the Loopback server. ${STAYS}`,
};

/** What the agent is told when its question is turned to Loopback. */
const REDIRECT =
	"Ask this with Loopback's ask_question instead: it takes the same questions. Name the same project as in your other calls.";

/** What the agent is told when its turn asked the person in the conversation. */
const SENT_BACK =
	"You ended your turn asking the person something in this conversation, but they answer from their Loopback inbox, not this terminal. Put that question to them with Loopback's ask_question tool, with any choices you offered as its options, or use its request_review tool if you are asking them to look at something, or its request_action tool if you need them to do something. Name the same project as in your other calls.";

/** What the mod keeps of the session it runs in. */
interface Session {
	/** The causes said. */
	readonly said: Set<string>;
	/** Whether a question has been put to the person in the main agent's turn. */
	asked: boolean;
	/** The agents whose turn has had a question turned to Loopback, by id, empty for the main one. */
	readonly redirected: Set<string>;
	/** Whether the main agent's turn is one the mod sent back. */
	sentBack: boolean;
	/** Whether the person is typing at the terminal: theirs is the prompt the main agent's turn follows. */
	typed: boolean;
}

/**
 * Why Loopback refused a call, by its code. What isn't a refusal as this version of the plugin reads
 * one, such as an older server's or a dropped connection's, has words no one reads here.
 */
const refusedBy = (refusal: JsonObject): Unable => {
	const code = textOf(refusal["code"]);
	const message = textOf(refusal["message"]);

	if (code === undefined || message === undefined) {
		return NOT_TAKEN;
	}

	if (code === "plugin.version_unsupported") {
		return {
			cause: code,
			line: `This plugin is older than the Loopback server takes: update the plugin. ${STAYS}`,
		};
	}

	// A plan's refusal says what to do about it, such as where to subscribe: its own words alone.
	return { cause: code, line: code.startsWith("plan.") ? message : `${message} ${STAYS}` };
};

/** Prints why Loopback can't take a call, the first time in the session. */
const say = ($: EngineInterface, { said }: Session, { cause, line }: Unable) => {
	if (!said.has(cause)) {
		said.add(cause);
		$.ui.log(line);
	}
};

/** Calls one of Loopback's tools, for as long as that takes. It never throws. */
const ask = async ($: EngineInterface, tool: string, args: JsonObject): Promise<Answer> => {
	try {
		const found = await $.mcp.connect(SERVER);

		if (!found.isConnected) {
			return {
				unable: {
					cause: `connect.${found.reason}`,
					line: `${found.reason === "auth" ? NOT_SIGNED_IN : NOT_CONNECTED} ${STAYS}`,
				},
			};
		}

		const result = await $.mcp.call(found.server, tool, args);
		const text = result.content[0]?.text ?? "";

		return result.isError
			? { unable: refusedBy(fieldsIn(text)) }
			: { text, own: found.server === OWN_SERVER };
	} catch {
		return { unable: NO_ANSWER };
	}
};

/** No answer, once the wait for one has run out, unless `signal` ends it first. */
const unanswered = async ($: EngineInterface, ms: number, signal: AbortSignal): Promise<Answer> => {
	await $.clock.sleep(ms, { signal });

	return { unable: NO_ANSWER };
};

/** A call's answer, or none once it has gone `ms` without one: a server that hangs holds nothing. */
const within = async ($: EngineInterface, ms: number, asked: Promise<Answer>): Promise<Answer> => {
	const answered = new AbortController();

	try {
		return await Promise.race([asked, unanswered($, ms, answered.signal)]);
	} finally {
		answered.abort();
	}
};

/** Tells Loopback what the terminal answered, for as long as that takes. It never throws. */
const terminalAnswered = async ($: EngineInterface, answered: JsonObject): Promise<Answer> => {
	try {
		const session = await $.session.id();

		return await ask($, "terminal_answered", { v: VERSION, session, ...answered });
	} catch {
		return { unable: NO_ANSWER };
	}
};

/** What terminal_answered's answer says refuses new asks, if anything does. */
const refusalIn = (text: string): Unable | undefined => {
	const refused = fieldsIn(text)["refused"];

	return refused === null ? undefined : refusedBy(fieldsOf(refused));
};

/**
 * Tells Loopback what the terminal answered, printing why when it can't be told or takes no new asks.
 * Whether it takes them, by the plugin's own server.
 */
const tell = async (
	$: EngineInterface,
	session: Session,
	answered: JsonObject,
): Promise<boolean> => {
	const answer = await within($, CALL_MS, terminalAnswered($, answered));
	const unable = "unable" in answer ? answer.unable : refusalIn(answer.text);

	if (unable !== undefined) {
		say($, session, unable);
	}

	return unable === undefined && "own" in answer && answer.own;
};

/** Tells Loopback the main agent's turn ended and, where it asked and asks are taken, sends it back. */
const endTurn = async ($: EngineInterface, session: Session, asking: boolean) => {
	const takesAsks = await tell($, session, { event: "turn" });

	if (takesAsks && asking) {
		session.sentBack = true;

		try {
			const { drop } = await $.prompt.submit({ text: SENT_BACK });
			session.sentBack &&= drop === undefined;
		} catch {
			session.sentBack = false;
		}
	}
};

export function register(on: On) {
	const session: Session = {
		said: new Set(),
		asked: false,
		redirected: new Set(),
		sentBack: false,
		typed: false,
	};

	on("session.end", async (_, e, next) => {
		session.said.clear();
		session.redirected.clear();
		session.asked = false;
		session.sentBack = false;
		session.typed = false;

		return await next(e);
	});

	// A prompt the person typed at the terminal, starting a turn or over a running one, says they are there.
	// One from anywhere else that starts a turn, as a reply from Loopback does, says they aren't known to be;
	// one delivered into a running turn says nothing of who started it.
	on("prompt.submit", async (_, e, next) => {
		const entered = await next(e);

		if (entered.drop === undefined && (e.origin.kind === "composer" || e.turnId === undefined)) {
			session.typed = e.origin.kind === "composer";
		}

		return entered;
	});

	// The tools that put a question to the person, the server's ASKING_OPERATIONS, whichever server's
	// name they come under: the plugin's own, or one the person added themselves. Written here, as Claude
	// Code reads a hook's matcher from its source; and heard as Claude Code checks them, as a hook on
	// their calls would keep them from moving to the background.
	on(
		"tool.check",
		{ tool: /^mcp__.+__(?:ask_question|request_review|request_action|update_ask)$/ },
		async (_, e, next) => {
			session.asked ||= e.agentId === undefined;

			return await next(e);
		},
	);

	// Turned to Loopback once in an agent's turn: any the agent asks after it, as when ask_question failed,
	// is the dialog's, whatever its words and whatever Loopback says, so nothing can loop.
	on("tool.call", { tool: "AskUserQuestion" }, async ($, e, next) => {
		const agent = e.agentId ?? "";

		if (!session.redirected.has(agent)) {
			// Kept before the check, so of two asked at once one is turned away.
			session.redirected.add(agent);
			// open_inbox reaches no store, and is refused whoever is refused new asks.
			const answer = await within($, CHECK_MS, ask($, "open_inbox", {}));

			if ("own" in answer && answer.own) {
				return { deny: REDIRECT };
			}

			session.redirected.delete(agent);

			if ("unable" in answer) {
				say($, session, answer.unable);
			}
		}

		session.asked ||= e.agentId === undefined;

		return await next(e);
	});

	// A call auto mode's classifier would block is put to the person, as any permission prompt is: its
	// PermissionRequest hook takes it to Loopback, and the terminal asks too. The classifier's reason is
	// the dialog's. A verdict it didn't give (`ask`: an outage, a conversation too long) stays Claude
	// Code's to settle, and where nobody can be asked, the ask is a deny. Another plugin's refusal beneath
	// this hook stands. Nothing is caught: a hook that fails is skipped, and the classifier's verdict stands.
	// tool.judge is 2.1.326's, which plugin.json asks for: a build that doesn't know it refuses the mod.
	on("tool.judge", async (_, e, next) => {
		const verdict = await next(e);

		// A verdict a hook gave names its plugin; the classifier's names none. Another plugin's refusal stands.
		if (verdict.decision !== "deny" || verdict.plugin !== undefined) {
			return verdict;
		}

		return verdict.reason === undefined
			? { decision: "ask" }
			: { decision: "ask", reason: verdict.reason };
	});

	on("tool.call", { tool: "ExitPlanMode" }, async ($, e, next) => {
		const result = await next(e);
		const plan = textOf(fieldsOf(result.result)["plan"]);

		if (result.isError !== true && plan !== undefined && plan !== "") {
			void tell($, session, { event: "plan", agent: e.agentId ?? "", plan });
		}

		return result;
	});

	on("turn.complete", async ($, e, next) => {
		session.redirected.delete(e.agentId ?? "");

		if (e.agentId !== undefined) {
			void tell($, session, { event: "subagent_turn", agent: e.agentId });

			return await next(e);
		}

		// Someone typing at the terminal is asked there, in the conversation they are having.
		const asking =
			e.reason === "answer" &&
			!session.typed &&
			!session.asked &&
			!session.sentBack &&
			asks(e.answer);

		session.asked = false;
		session.sentBack = false;
		void endTurn($, session, asking);

		return await next(e);
	});
}
