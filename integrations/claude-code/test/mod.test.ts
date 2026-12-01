import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionProjectInput, TerminalAnsweredInput } from "@loopbacktools/contract/schema";
import { AGENT_OPERATIONS, ASKING_OPERATIONS } from "@loopbacktools/server/edge";
import type {
	EngineInterface,
	Events,
	Hook,
	Line,
	Matcher,
	McpConnectResult,
	McpToolResult,
	On,
	PromptSubmitResult,
	ToolCallInput,
	ToolCallResult,
	ToolCheckResult,
	ToolJudgeResult,
	TurnCompleteInput,
} from "claude-code";
import { Exit, Predicate, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JsonObject } from "../hooks/json.ts";
import { register } from "../hooks/register.ts";

/**
 * The mod, run as Claude Code runs it: its hooks registered on the events they name, each event passed
 * through them to what Claude Code would do, over a Loopback that answers as each case says.
 */

const SESSION = "4e67e9aa-2f9c-4756-bf7a-65d45b36923e";

const git = (cwd: string, ...args: Array<string>) =>
	spawnSync(
		"git",
		[
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.com",
			"-c",
			"protocol.file.allow=always",
			...args,
		],
		{ cwd, stdio: "pipe" },
	);

let root: string;

/**
 * Where a session can start: a repository's main checkout and a folder in it; worktrees of it, inside
 * it as a subagent's is and beside it; a submodule; a repository kept apart from its .git with
 * --separate-git-dir; and a folder in no repository.
 */
let checkout: string;
let inside: string;
let worktree: string;
let subagent: string;
let beside: string;
let submodule: string;
let apart: string;
let loose: string;

beforeAll(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "loopback-mod-")));
	checkout = join(root, "acme");
	inside = join(checkout, ".superpowers", "sdd");
	mkdirSync(inside, { recursive: true });
	git(checkout, "init", "--quiet");
	git(checkout, "commit", "--quiet", "--allow-empty", "--message", "Start");
	worktree = join(checkout, ".worktrees", "acme-b5");
	git(checkout, "worktree", "add", "--quiet", worktree);
	subagent = join(checkout, ".claude", "worktrees", "agent-a8e053758da3bb7cc");
	git(checkout, "worktree", "add", "--quiet", subagent);
	beside = join(root, "acme-b4");
	git(checkout, "worktree", "add", "--quiet", beside);
	const library = join(root, "lib");
	mkdirSync(library);
	git(library, "init", "--quiet");
	git(library, "commit", "--quiet", "--allow-empty", "--message", "Start");
	git(checkout, "submodule", "--quiet", "add", library, "vendor/lib");
	submodule = join(checkout, "vendor", "lib");
	apart = join(root, "solo");
	git(root, "init", "--quiet", "--separate-git-dir", join(root, "solo.git"), apart);
	loose = join(root, "notes");
	mkdirSync(loose);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The project hooks/project.sh names for the agent of a session in `cwd`, as the session's opening note gives it. */
const projectSh = (cwd: string) =>
	spawnSync(
		"bash",
		[
			"-c",
			'source "$1" && project_of "$2"',
			"_",
			join(import.meta.dirname, "..", "hooks", "project.sh"),
			JSON.stringify({ cwd }),
		],
		{ encoding: "utf8" },
	).stdout.trim();

const CONNECTED: McpConnectResult = { isConnected: true, server: "plugin:loopback:loopback" };

/**
 * The same Loopback, through a server the person added themselves, in whose place Claude Code leaves the
 * plugin's out: the agent's tools then come under its name, which the plugin doesn't allow unasked.
 */
const THEIRS: McpConnectResult = { isConnected: true, server: "loopback" };

/** A tool's answer, as its text. */
const answer = (text: string, isError = false): McpToolResult => ({
	content: [{ type: "text", text }],
	isError,
});

/** Loopback's refusal of a call, as its JSON. */
const refusal = (code: string, message: string) => ({
	v: 1,
	code,
	message,
	retryAfter: null,
	next: "Ask the person in the conversation instead.",
});

const never = () => new Promise<never>(() => {});

/** Once everything the mod started without waiting for it has got as far as it can. */
const settled = () =>
	new Promise<void>((resolve) => {
		setTimeout(resolve, 0);
	});

/** How Claude Code and Loopback answer the mod, where not as they do when Loopback takes every call. */
interface Answers {
	readonly connect?: () => Promise<McpConnectResult>;
	readonly openInbox?: () => Promise<McpToolResult>;
	readonly terminalAnswered?: () => Promise<McpToolResult>;
	readonly sessionProject?: () => Promise<McpToolResult>;
	readonly submit?: () => Promise<{ readonly drop?: string }>;
	readonly session?: () => Promise<string>;
	/** Where the session started, or where `/cd` took it. */
	readonly root?: () => Promise<string>;
	/** The directory the session runs in. */
	readonly cwd?: () => Promise<string>;
}

/** The hooks registered on each event, in the order they run. */
type Hooks = {
	readonly [Event in keyof Events]: Array<{
		readonly matcher: Matcher | undefined;
		readonly hook: Hook<Event>;
	}>;
};

/** A tool call, with what AskUserQuestion's and ExitPlanMode's carry. */
interface Call extends ToolCallInput {
	readonly questions?: ReadonlyArray<JsonObject>;
	readonly plan?: string;
}

/** What Claude Code's own behaviour comes back with, where nothing reads it. */
const CORE: Line = { text: "core" };

/** Whether a hook with `matcher` runs for a call of `tool`. */
const runs = (matcher: Matcher | undefined, tool: string) =>
	matcher === undefined ||
	(Predicate.isString(matcher.tool) ? matcher.tool === tool : matcher.tool.test(tool));

/**
 * The mod, loaded into a session of its own over a Loopback that gives `answers`, with the person's
 * `switches` for the plugin, its options as Claude Code hands them over: none set leaves each switch at its default.
 */
const load = (answers: Answers = {}, switches: JsonObject = {}) => {
	const calls: Array<readonly [string, string, JsonObject | undefined]> = [];
	const connects: Array<string> = [];
	const printed: Array<string> = [];
	const submitted: Array<string> = [];
	const sleeps: Array<{ ms: number; signal: AbortSignal | undefined; wake: () => void }> = [];

	const $: EngineInterface = {
		clock: {
			sleep: (ms, options) =>
				new Promise((wake, fail) => {
					options?.signal?.addEventListener("abort", () => fail(new Error("aborted")));
					sleeps.push({ ms, signal: options?.signal, wake });
				}),
		},
		mcp: {
			connect: (server) => {
				connects.push(server);

				return (answers.connect ?? (() => Promise.resolve(CONNECTED)))();
			},
			call: (server, tool, args) => {
				calls.push([server, tool, args]);

				switch (tool) {
					case "open_inbox":
						return (answers.openInbox ?? (() => Promise.resolve(answer("https://x/inbox"))))();
					case "terminal_answered":
						return (
							answers.terminalAnswered ?? (() => Promise.resolve(answer('{"v":1,"refused":null}')))
						)();
					case "session_project":
						return (answers.sessionProject ?? (() => Promise.resolve(answer(""))))();
					default:
						throw new Error(`The mod calls no ${tool}`);
				}
			},
		},
		// The commands the mod runs, run: git, in the repositories this file makes.
		process: {
			run: (argv, init) => {
				const [command = "", ...args] = argv;
				const ran = spawnSync(command, args, { cwd: init?.cwd, encoding: "utf8" });

				return ran.error === undefined
					? Promise.resolve({ exitCode: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr })
					: Promise.reject(ran.error);
			},
		},
		prompt: {
			submit: ({ text }) => {
				submitted.push(text);

				return (answers.submit ?? (() => Promise.resolve({})))();
			},
		},
		session: {
			id: answers.session ?? (() => Promise.resolve(SESSION)),
			root: answers.root ?? (() => Promise.resolve(checkout)),
			cwd: answers.cwd ?? answers.root ?? (() => Promise.resolve(checkout)),
		},
		ui: { log: (text) => void printed.push(text) },
	};

	const hooks: Hooks = {
		"prompt.submit": [],
		"session.end": [],
		"tool.call": [],
		"tool.check": [],
		"tool.judge": [],
		"turn.complete": [],
	};

	const on: On = (event, ...registered) => {
		hooks[event].push(
			registered.length === 1
				? { matcher: undefined, hook: registered[0] }
				: { matcher: registered[0], hook: registered[1] },
		);
	};

	register(on, switches);

	/** Passes an event through the mod's hooks on it, to `core`, Claude Code's own behaviour. */
	const fire = async <Event extends keyof Events>(
		event: Event,
		e: Events[Event]["input"],
		core: () => Promise<Events[Event]["result"]>,
		tool = "",
	) => {
		const matching = hooks[event].filter(({ matcher }) => runs(matcher, tool));

		const from = (at: number): Promise<Events[Event]["result"]> =>
			matching[at]?.hook($, e, () => from(at + 1)) ?? core();

		return await from(0);
	};

	return {
		/** Each hook registered: its event, and the tools it is for. */
		events: Object.entries(hooks).flatMap(([event, each]) =>
			each.map(({ matcher }) => [event, String(matcher?.tool)] as const),
		),
		calls,
		connects,
		printed,
		submitted,
		sleeps,
		/** The input of each terminal_answered call. */
		answered: () => calls.flatMap(([, tool, args]) => (tool === "terminal_answered" ? [args] : [])),
		/** The input of each session_project call. */
		named: () => calls.flatMap(([, tool, args]) => (tool === "session_project" ? [args] : [])),
		toolCall: (e: Call, core: () => Promise<ToolCallResult> = () => Promise.resolve({})) =>
			fire("tool.call", e, core, e.tool),
		/** A tool about to run, as Claude Code decides whether it may, which it decides as `verdict`. */
		checked: (tool: string, agentId?: string, verdict: ToolCheckResult = { decision: "allow" }) =>
			fire(
				"tool.check",
				agentId === undefined ? { tool, input: {} } : { tool, input: {}, agentId },
				() => Promise.resolve(verdict),
				tool,
			),
		/** A call auto mode asks its classifier about, which answers `verdict`, or fails. */
		judged: (tool: string, verdict: () => Promise<ToolJudgeResult>, agentId?: string) =>
			fire(
				"tool.judge",
				agentId === undefined
					? { tool, input: { command: "rm -rf build" }, tool_use_id: "toolu_1" }
					: { tool, input: { command: "rm -rf build" }, tool_use_id: "toolu_1", agentId },
				verdict,
				tool,
			),
		turn: async (e: Partial<TurnCompleteInput> = {}) => {
			const result = await fire("turn.complete", { answer: "Done.", reason: "answer", ...e }, () =>
				Promise.resolve(CORE),
			);

			await settled();

			return result;
		},
		/** A prompt entering, from `kind`, over or into a running turn where `turnId` names one. */
		prompt: (kind: string, turnId?: string, entered: PromptSubmitResult = { text: "Go on." }) => {
			const prompt = { text: "Go on.", origin: { kind } };

			return fire("prompt.submit", turnId === undefined ? prompt : { ...prompt, turnId }, () =>
				Promise.resolve(entered),
			);
		},
		end: () => fire("session.end", { reason: "clear" }, () => Promise.resolve(CORE)),
	};
};

/** A connection Claude Code couldn't make, by its one word for why. */
const refused = (reason: string) => () =>
	Promise.resolve({ isConnected: false, reason, message: `loopback is ${reason}.` } as const);

/** A tool of Loopback's by the names its servers can have: the plugin's own, and one the person added. */
const named = (tool: string) =>
	["mcp__plugin_loopback_loopback__", "mcp__loopback__", "mcp__inbox__"].map(
		(server) => `${server}${tool}`,
	);

const QUESTIONS = [
	{
		question: "Which port?",
		header: "Port",
		multiSelect: false,
		options: [
			{ label: "3000", description: "The default" },
			{ label: "8080", description: "The other" },
		],
	},
];

const ASKED = { tool: "AskUserQuestion", questions: QUESTIONS };

/** terminal_answered's input as the server's schema reads it, refusing any field it doesn't take. */
const decode = Schema.decodeUnknownExit(TerminalAnsweredInput, { onExcessProperty: "error" });

/** session_project's input as the server's schema reads it, refusing any field it doesn't take. */
const decodeNamed = Schema.decodeUnknownExit(SessionProjectInput, { onExcessProperty: "error" });

/** Lets every wait the mod has begun run out. */
const runOut = async (mod: ReturnType<typeof load>) => {
	for (const { wake } of mod.sleeps) {
		wake();
	}

	await settled();
};

/** The dialog, as Claude Code shows it and the person answers it. */
const dialog = () => {
	const answered = { result: { answers: { "Which port?": "3000" } } };
	const shown = { times: 0 };

	return {
		answered,
		shown,
		core: () => {
			shown.times += 1;

			return Promise.resolve(answered);
		},
	};
};

/** A question of the agent's, in its words. */
const worded = (question: string) => ({ ...ASKED, questions: [{ question }] });

/** What goes without Loopback, as every line but a plan's own says. */
const STAYS = "Questions, plans and permission prompts stay in this terminal.";

const REDIRECT = {
	deny: "Ask this with Loopback's ask_question instead: it takes the same questions. Name the same project as in your other calls.",
};

describe("a question of Claude Code's own", () => {
	it.each([
		[true, 0, ["open_inbox"]],
		[false, 1, []],
	])("is turned to Loopback only while ask_in_loopback is on (%s)", async (on, dialogs, called) => {
		const mod = load({}, { ask_in_loopback: on });
		const { core, shown } = dialog();
		const asked = await mod.toolCall(ASKED, core);
		await settled();
		expect(JSON.stringify(asked) === JSON.stringify(REDIRECT)).toBe(on);
		expect(shown.times).toBe(dialogs);
		expect(mod.calls.map(([, tool]) => tool)).toEqual(called);
	});

	it("is turned to Loopback's ask_question, while Loopback takes asks", async () => {
		const mod = load();
		const { core, shown } = dialog();
		expect(await mod.toolCall(ASKED, core)).toEqual(REDIRECT);
		await settled();
		expect(shown.times).toBe(0);
		expect(mod.calls).toEqual([["plugin:loopback:loopback", "open_inbox", {}]]);
		expect(mod.printed).toEqual([]);
	});

	it("is the dialog's, with one line printed, while Loopback can't take asks", async () => {
		const cases: ReadonlyArray<readonly [Answers, string]> = [
			[{ connect: refused("auth") }, `Not signed in to Loopback: run /mcp. ${STAYS}`],
			[{ connect: refused("failed") }, `Not connected to Loopback: run /mcp to see why. ${STAYS}`],
			[{ openInbox: () => Promise.reject(new Error("gone")) }, `Loopback didn't answer. ${STAYS}`],
			[
				{
					openInbox: () =>
						Promise.resolve(
							answer(JSON.stringify(refusal("plan.limit", "Your asks ran out.")), true),
						),
				},
				"Your asks ran out.",
			],
			[
				{ openInbox: () => Promise.resolve(answer("ECONNRESET: closed", true)) },
				`Loopback couldn't take the plugin's call. If it goes on, update the Loopback server. ${STAYS}`,
			],
		];

		for (const [answers, line] of cases) {
			const mod = load(answers);
			const { core, shown, answered } = dialog();
			// oxlint-disable-next-line no-await-in-loop -- one session after another
			expect(await mod.toolCall(ASKED, core)).toBe(answered);
			// oxlint-disable-next-line no-await-in-loop -- one session after another
			expect(await mod.toolCall({ ...ASKED, questions: [{ question: "Another?" }] }, core)).toBe(
				answered,
			);
			expect(shown.times).toBe(2);
			expect(mod.printed).toEqual([line]);
		}
	});

	it.each<readonly [string, Answers]>([
		["connecting", { connect: never }],
		["the call", { openInbox: never }],
	])(
		"is the dialog's after three seconds, with one line printed, as %s hangs",
		async (_, answers) => {
			const mod = load(answers);
			const { core, shown, answered } = dialog();
			const asked = mod.toolCall(ASKED, core);
			await settled();
			expect(shown.times).toBe(0);
			expect(mod.sleeps.map(({ ms }) => ms)).toEqual([3000]);
			await runOut(mod);
			expect(await asked).toBe(answered);
			expect(mod.printed).toEqual([
				"Loopback didn't answer. Questions, plans and permission prompts stay in this terminal.",
			]);
		},
	);

	it.each<readonly [string, NonNullable<Answers["openInbox"]>]>([
		["took the check again", () => Promise.resolve(answer("https://x/inbox"))],
		[
			"refused it",
			() => Promise.resolve(answer(JSON.stringify(refusal("plan.limit", "None left.")), true)),
		],
		[
			"failed on it, a defect",
			() => Promise.resolve(answer(JSON.stringify(refusal("server.defect", "It failed.")), true)),
		],
		[
			"refused its arguments",
			() => Promise.resolve(answer(JSON.stringify(refusal("request.invalid", "Too long.")), true)),
		],
		["hangs", never],
	])(
		"is the dialog's when the agent comes back with it, as ask_question %s",
		async (_, openInbox) => {
			let redirected = false;

			const mod = load({
				openInbox: () => (redirected ? openInbox() : Promise.resolve(answer("https://x/inbox"))),
			});

			const { core, shown, answered } = dialog();
			expect(await mod.toolCall(ASKED, core)).toEqual(REDIRECT);
			redirected = true;
			await mod.checked("mcp__plugin_loopback_loopback__ask_question");
			const asked = mod.calls.length;

			// Whatever Loopback says now, it isn't asked, and the question is never turned away again.
			for (const times of [1, 2]) {
				// oxlint-disable-next-line no-await-in-loop -- one call after another
				expect(await mod.toolCall(ASKED, core)).toBe(answered);
				expect(shown.times).toBe(times);
			}

			expect(mod.calls).toHaveLength(asked);
			expect(mod.printed).toEqual([]);
		},
	);

	it("is turned away once, when the agent asks two at once", async () => {
		const mod = load();
		const { core, answered } = dialog();
		const other = { ...ASKED, questions: [{ question: "Which host?" }] };
		const asked = await Promise.all([mod.toolCall(ASKED, core), mod.toolCall(other, core)]);
		expect(asked).toEqual([REDIRECT, answered]);
	});

	it("is turned to Loopback once it takes asks again, the dialog having had it before", async () => {
		let connected = false;

		const mod = load({
			connect: () => (connected ? Promise.resolve(CONNECTED) : refused("failed")()),
		});

		const { core, answered } = dialog();
		expect(await mod.toolCall(ASKED, core)).toBe(answered);
		connected = true;
		expect(await mod.toolCall(ASKED, core)).toEqual(REDIRECT);
	});

	it("is turned to Loopback once in a turn, whatever its words, so nothing can loop", async () => {
		let limited = false;

		const mod = load({
			openInbox: () =>
				Promise.resolve(
					limited
						? answer(JSON.stringify(refusal("plan.limit", "None left.")), true)
						: answer("https://x/inbox"),
				),
		});

		const { core, answered, shown } = dialog();
		expect(await mod.toolCall(worded("Which port?"), core)).toEqual(REDIRECT);
		// ask_question refuses it.
		await mod.checked("mcp__plugin_loopback_loopback__ask_question");
		limited = true;
		expect(await mod.toolCall(worded("Which port do I use?"), core)).toBe(answered);
		await mod.checked("mcp__plugin_loopback_loopback__ask_question");
		limited = false;
		expect(await mod.toolCall(worded("Port 3000 or 8080?"), core)).toBe(answered);
		expect(shown.times).toBe(2);
		expect(mod.printed).toEqual([]);
	});

	it("is each agent's own: another's is turned to Loopback", async () => {
		const mod = load();
		const { core, answered } = dialog();
		expect(await mod.toolCall(ASKED, core)).toEqual(REDIRECT);
		expect(await mod.toolCall({ ...ASKED, agentId: "a1" }, core)).toEqual(REDIRECT);
		expect(await mod.toolCall({ ...ASKED, agentId: "a1" }, core)).toBe(answered);
		expect(await mod.toolCall({ ...ASKED, agentId: "a2" }, core)).toEqual(REDIRECT);
		// An agent's turn ending starts its own over, and no other's.
		await mod.turn({ agentId: "a1" });
		expect(await mod.toolCall({ ...ASKED, agentId: "a1" }, core)).toEqual(REDIRECT);
		expect(await mod.toolCall({ ...ASKED, agentId: "a2" }, core)).toBe(answered);
		expect(await mod.toolCall(ASKED, core)).toBe(answered);
		await mod.turn();
		expect(await mod.toolCall(ASKED, core)).toEqual(REDIRECT);
		expect(await mod.toolCall({ ...ASKED, agentId: "a2" }, core)).toBe(answered);
	});

	it("starts over in the next session", async () => {
		const mod = load();
		const { core } = dialog();
		await mod.toolCall(ASKED, core);
		await mod.end();
		expect(await mod.toolCall(ASKED, core)).toEqual(REDIRECT);
	});

	it("is the dialog's, with nothing printed, when the server connected is one the person added", async () => {
		const mod = load({ connect: () => Promise.resolve(THEIRS) });
		const { core, answered } = dialog();
		expect(await mod.toolCall(ASKED, core)).toBe(answered);
		expect(await mod.toolCall({ ...ASKED, agentId: "a1" }, core)).toBe(answered);
		expect(mod.printed).toEqual([]);
	});

	it("tells Loopback nothing of the dialog", async () => {
		const mod = load({ connect: refused("failed") });
		await mod.toolCall(ASKED, dialog().core);
		await settled();
		expect(mod.calls).toEqual([]);
	});

	it("leaves no wait behind it once Loopback answers", async () => {
		const mod = load();
		await mod.toolCall(ASKED, dialog().core);
		expect(mod.sleeps.map(({ ms, signal }) => [ms, signal?.aborted])).toEqual([[3000, true]]);
	});

	it("fails as the dialog does, when it does", async () => {
		const mod = load({ connect: refused("failed") });
		const failed = new Error("Interrupted");
		await expect(mod.toolCall(ASKED, () => Promise.reject(failed))).rejects.toBe(failed);
	});
});

describe("a plan", () => {
	const plan = "# Plan: create hello.txt\n";

	it("tells Loopback once the terminal approved it, with the plan that went ahead", async () => {
		const mod = load();
		const result = { result: { plan, isAgent: false } };

		expect(
			await mod.toolCall({ tool: "ExitPlanMode", plan: "# An older one" }, () =>
				Promise.resolve(result),
			),
		).toBe(result);
		await settled();
		expect(mod.answered()).toEqual([{ v: 1, event: "plan", session: SESSION, agent: "", plan }]);
	});

	it("names the subagent whose plan it is", async () => {
		const mod = load();
		await mod.toolCall({ tool: "ExitPlanMode", agentId: "a1" }, () =>
			Promise.resolve({ result: { plan } }),
		);
		await settled();
		expect(mod.answered()).toMatchObject([{ event: "plan", agent: "a1" }]);
	});

	it.each<readonly [string, ToolCallResult]>([
		["refused", { deny: "Keep planning" }],
		["failed", { result: { plan }, isError: true }],
		["without a plan", { result: { plan: null } }],
		["with an empty plan", { result: { plan: "" } }],
		["with nothing", {}],
		["with a text", { result: "Approved" }],
	])("tells Loopback nothing when its call came back %s", async (_, result) => {
		const mod = load();
		expect(await mod.toolCall({ tool: "ExitPlanMode", plan }, () => Promise.resolve(result))).toBe(
			result,
		);
		await settled();
		expect(mod.calls).toEqual([]);
	});

	it("never waits for Loopback", async () => {
		const mod = load({ connect: never });
		const result = { result: { plan } };
		expect(await mod.toolCall({ tool: "ExitPlanMode" }, () => Promise.resolve(result))).toBe(
			result,
		);
	});
});

describe("a turn's end", () => {
	it.each(["answer", "aborted", "refusal", "error"] as const)(
		"tells Loopback, so its permission asks close, when it ended by %s",
		async (reason) => {
			const mod = load();
			expect(await mod.turn({ reason })).toBe(CORE);
			expect(mod.answered()).toEqual([{ v: 1, event: "turn", session: SESSION }]);
		},
	);

	it("tells Loopback of a subagent's turn as that subagent's", async () => {
		const mod = load();
		await mod.turn({ agentId: "a89929ac7415966fb", answer: "Shall I go on?" });
		expect(mod.answered()).toEqual([
			{ v: 1, event: "subagent_turn", session: SESSION, agent: "a89929ac7415966fb" },
		]);
		expect(mod.submitted).toEqual([]);
	});

	it("never waits for Loopback", async () => {
		const mod = load({ connect: never });
		expect(await mod.turn()).toBe(CORE);
		expect(await mod.turn({ agentId: "a1" })).toBe(CORE);
		const other = load({ terminalAnswered: never });
		expect(await other.turn()).toBe(CORE);
	});
});

describe("a tool of Loopback's, or any other", () => {
	// A hook on tool.call that may match a tool, even one that only passes it on, keeps Claude Code from
	// moving it to the background (2.1.331's types), where a question waits for the person.
	it("runs with no hook of the mod's on its call, but the two dialogs of Claude Code's own", () => {
		expect(
			load()
				.events.filter(([event]) => event === "tool.call")
				.map(([, tool]) => tool),
		).toEqual(["AskUserQuestion", "ExitPlanMode"]);
	});
});

/** What auto mode's classifier says of a call it would block, as Claude Code passes it on. */
const BLOCKED: ToolJudgeResult = { decision: "deny", reason: "[Irreversible Local Destruction]" };

describe("a call auto mode's classifier would block", () => {
	it.each([
		[true, { decision: "ask", reason: "[Irreversible Local Destruction]" }],
		[false, BLOCKED],
	])(
		"is put to the person only while auto_mode_blocks_as_prompts is on (%s)",
		async (on, verdict) => {
			const mod = load({}, { auto_mode_blocks_as_prompts: on });
			expect(await mod.judged("Bash", () => Promise.resolve(BLOCKED))).toEqual(verdict);
		},
	);

	it.each(["Bash", "Edit", "WebFetch", "mcp__github__create_pull_request"])(
		"is put to the person instead, as %s's permission prompt, with the classifier's reason",
		async (tool) => {
			const mod = load();
			expect(await mod.judged(tool, () => Promise.resolve(BLOCKED))).toEqual({
				decision: "ask",
				reason: "[Irreversible Local Destruction]",
			});
			// Nothing waits on Loopback here: the prompt's own hook takes it there.
			expect(mod.calls).toEqual([]);
		},
	);

	it("is put to the person from a subagent too", async () => {
		expect(await load().judged("Bash", () => Promise.resolve(BLOCKED), "a1")).toEqual({
			decision: "ask",
			reason: "[Irreversible Local Destruction]",
		});
	});

	it("is put to the person with no reason where the classifier gave none", async () => {
		expect(await load().judged("Bash", () => Promise.resolve({ decision: "deny" }))).toEqual({
			decision: "ask",
		});
	});

	it("leaves another plugin's refusal standing, as only the classifier's block is put to the person", async () => {
		const guarded: ToolJudgeResult = {
			decision: "deny",
			reason: "Not on Fridays.",
			plugin: "guard",
		};

		expect(await load().judged("Bash", () => Promise.resolve(guarded))).toBe(guarded);
	});

	it("leaves a call the classifier allows to run", async () => {
		const allowed: ToolJudgeResult = { decision: "allow", reason: "Reads the project's tests." };
		expect(await load().judged("Bash", () => Promise.resolve(allowed))).toBe(allowed);
	});

	it("leaves a call the classifier gave no verdict on to Claude Code, as auto mode decides it", async () => {
		const none: ToolJudgeResult = { decision: "ask", reason: "Classifier unavailable" };
		expect(await load().judged("Bash", () => Promise.resolve(none))).toBe(none);
	});

	it("fails as the classifier does, never answering in its place, so Claude Code skips the hook", async () => {
		await expect(
			load().judged("Bash", () => Promise.reject(new Error("classifier down"))),
		).rejects.toThrow("classifier down");
	});
});

/** A call Claude Code will put to the person: its permission check's verdict. */
const ASK: ToolCheckResult = { decision: "ask" };

describe("the session's project", () => {
	it.each<readonly [string, () => string, string]>([
		["its repository's main checkout", () => checkout, "acme"],
		["a folder in its checkout", () => inside, "acme"],
		["a worktree in its checkout", () => worktree, "acme"],
		["a subagent's worktree", () => subagent, "acme"],
		["a worktree beside its checkout", () => beside, "acme"],
		["a submodule", () => submodule, "lib"],
		["a repository kept apart from its .git", () => apart, "solo"],
		["a folder in no repository", () => loose, "notes"],
	])(
		"is told to Loopback before the first call put to the person, for a session started in %s, as the agent is told it",
		async (_, start, project) => {
			const mod = load({ root: () => Promise.resolve(start()) });
			expect(await mod.checked("Bash", undefined, ASK)).toEqual(ASK);
			expect(mod.named()).toEqual([{ v: 1, session: SESSION, project }]);
			expect(projectSh(start())).toBe(project);
			expect(mod.calls.map(([server]) => server)).toEqual(["plugin:loopback:loopback"]);
			expect(mod.printed).toEqual([]);
		},
	);

	it("is where the session started, wherever the agent's shell has gone since", async () => {
		const mod = load({ root: () => Promise.resolve(checkout), cwd: () => Promise.resolve(loose) });
		await mod.checked("Bash", undefined, ASK);
		expect(mod.named()).toEqual([{ v: 1, session: SESSION, project: "acme" }]);
	});

	it("is told once, however many calls, of the main agent's or a subagent's, are put to the person", async () => {
		const mod = load();
		await mod.checked("Bash", undefined, ASK);
		await mod.checked("Edit", "a1", ASK);
		await mod.checked("ExitPlanMode", undefined, ASK);
		expect(mod.named()).toHaveLength(1);
	});

	it("is told for a subagent's call, as its session's", async () => {
		const mod = load({ root: () => Promise.resolve(checkout) });
		await mod.checked("Bash", "a1", ASK);
		expect(mod.named()).toEqual([{ v: 1, session: SESSION, project: "acme" }]);
	});

	it("is told only once a call is to be put to the person", async () => {
		const mod = load();
		expect(await mod.checked("Bash")).toEqual({ decision: "allow" });
		expect(await mod.checked("Bash", undefined, { decision: "deny" })).toEqual({
			decision: "deny",
		});
		expect(mod.named()).toEqual([]);
	});

	it("holds the call put to the person until Loopback has heard it", async () => {
		const { promise, resolve: heard } = Promise.withResolvers<McpToolResult>();
		const mod = load({ sessionProject: () => promise });
		let checked = false;

		const checking = mod.checked("Bash", undefined, ASK).then((verdict) => {
			checked = true;

			return verdict;
		});

		await settled();
		expect(mod.named()).toHaveLength(1);
		expect(checked).toBe(false);
		heard(answer(""));
		expect(await checking).toEqual(ASK);
	});

	it("holds the call no more than three seconds, then puts it as before, and is told again at the next", async () => {
		let times = 0;

		const mod = load({
			sessionProject: () => {
				times += 1;

				return times === 1 ? never() : Promise.resolve(answer(""));
			},
		});

		const checking = mod.checked("Bash", undefined, ASK);
		await settled();
		expect(mod.sleeps.map(({ ms }) => ms).toSorted((a, b) => a - b)).toEqual([3000, 10_000]);
		await runOut(mod);
		expect(await checking).toEqual(ASK);
		await mod.checked("Bash", undefined, ASK);
		await mod.checked("Bash", undefined, ASK);
		expect(mod.named()).toHaveLength(2);
		expect(mod.printed).toEqual([]);
	});

	it("is told again at the next call while Loopback can't be reached, printing nothing", async () => {
		const mod = load({ connect: refused("failed") });
		expect(await mod.checked("Bash", undefined, ASK)).toEqual(ASK);
		expect(await mod.checked("Bash", undefined, ASK)).toEqual(ASK);
		expect(mod.connects).toEqual(["loopback", "loopback"]);
		expect(mod.printed).toEqual([]);
	});

	it("is told once to a server before session_project, which refuses it, printing nothing", async () => {
		const mod = load({
			sessionProject: () => Promise.resolve(answer("Unknown tool: session_project", true)),
		});

		expect(await mod.checked("Bash", undefined, ASK)).toEqual(ASK);
		expect(await mod.checked("Bash", undefined, ASK)).toEqual(ASK);
		expect(mod.named()).toHaveLength(1);
		expect(mod.printed).toEqual([]);
	});

	it("is told anew once /cd takes the session to another project", async () => {
		const roots = [checkout, checkout, loose];
		const mod = load({ root: () => Promise.resolve(roots.shift() ?? loose) });
		await mod.checked("Bash", undefined, ASK);
		await mod.checked("Bash", undefined, ASK);
		await mod.checked("Bash", undefined, ASK);
		expect(mod.named().map((sent) => sent?.["project"])).toEqual(["acme", "notes"]);
	});

	it("is told anew in the next session", async () => {
		let current = "s1";
		const mod = load({ session: () => Promise.resolve(current) });
		await mod.checked("Bash", undefined, ASK);
		await mod.end();
		current = "s2";
		await mod.checked("Bash", undefined, ASK);
		expect(mod.named().map((sent) => sent?.["session"])).toEqual(["s1", "s2"]);
	});
});

describe("what the mod sends", () => {
	it("fits the server's schema for terminal_answered", async () => {
		const mod = load();
		await mod.toolCall({ tool: "ExitPlanMode" }, () => Promise.resolve({ result: { plan: "p" } }));
		await mod.turn();
		await mod.turn({ agentId: "a1" });

		expect(mod.answered()).toHaveLength(3);

		for (const sent of mod.answered()) {
			expect(Exit.isSuccess(decode(sent)), JSON.stringify(sent)).toBe(true);
		}
	});

	it("fits the server's schema for session_project", async () => {
		const told = await Promise.all(
			[checkout, worktree, subagent, submodule, loose].map(async (start) => {
				const mod = load({ root: () => Promise.resolve(start) });
				await mod.checked("Bash", undefined, ASK);
				await mod.checked("Edit", "a1", ASK);

				return mod.named();
			}),
		);

		expect(told.flat()).toHaveLength(5);

		for (const sent of told.flat()) {
			expect(Exit.isSuccess(decodeNamed(sent)), JSON.stringify(sent)).toBe(true);
		}
	});

	it("goes to the plugin's own server, by the name Claude Code runs it under", async () => {
		const mod = load({
			connect: () => Promise.resolve({ isConnected: true, server: "my-loopback" }),
		});

		await mod.turn();
		expect(mod.connects).toEqual(["loopback"]);
		expect(mod.calls.map(([server]) => server)).toEqual(["my-loopback"]);
	});
});

/** A turn's end that asks the person in the conversation. */
const ASKING = { answer: "The tests pass.\n\nShall I push?" };

describe("a turn that ends asking the person in the conversation", () => {
	it.each([
		[true, 1],
		[false, 0],
	])("is sent back only while send_back_questions is on (%s)", async (on, sent) => {
		const mod = load({}, { send_back_questions: on });
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(sent);
		// Loopback still hears the turn end, so a permission prompt the terminal answered closes.
		expect(mod.answered()).toMatchObject([{ event: "turn" }]);
	});

	it("is sent back, naming the tools that put a question to them", async () => {
		const mod = load();
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);

		for (const tool of ["ask_question", "request_review", "request_action"]) {
			expect(mod.submitted[0]).toContain(tool);
		}
	});

	it("is let end, with nothing printed, when the server connected is one the person added", async () => {
		const mod = load({ connect: () => Promise.resolve(THEIRS) });
		await mod.turn(ASKING);
		expect(mod.submitted).toEqual([]);
		expect(mod.printed).toEqual([]);
		// It is still told, as an ask of the agent's may be there.
		expect(mod.answered()).toMatchObject([{ event: "turn" }]);
	});

	it("is let end when the person typed it at the terminal, where they are", async () => {
		const mod = load();
		expect(await mod.prompt("composer")).toEqual({ text: "Go on." });
		await mod.turn(ASKING);
		expect(mod.submitted).toEqual([]);
		// Loopback is still told it ended, as an ask of the agent's may be there.
		expect(mod.answered()).toMatchObject([{ event: "turn" }]);
	});

	it.each([
		"task-notification",
		"bridge",
		"sdk",
		"peer",
		"scheduled-trigger",
		"plugin",
		"unclassified",
		"one Claude Code adds later",
	])("is sent back when %s started it", async (kind) => {
		const mod = load();
		await mod.prompt(kind);
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it("is sent back when no prompt started it that the mod heard of", async () => {
		const mod = load();
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it("is sent back once a reply from Loopback starts one, after turns they typed", async () => {
		const mod = load();
		await mod.prompt("composer");
		await mod.turn(ASKING);
		await mod.prompt("task-notification");
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it("is let end when they typed it and a reply from Loopback came into it", async () => {
		const mod = load();
		await mod.prompt("composer");
		await mod.prompt("task-notification", "t1");
		await mod.turn(ASKING);
		expect(mod.submitted).toEqual([]);
	});

	it("is let end when they typed over it, and the one that starts is too", async () => {
		const mod = load();
		await mod.prompt("task-notification");
		await mod.prompt("composer", "t1");
		await mod.turn(ASKING);
		await mod.turn(ASKING);
		expect(mod.submitted).toEqual([]);
	});

	it("is sent back when what they typed was dropped, and so started nothing", async () => {
		const mod = load();
		await mod.prompt("task-notification");
		await mod.prompt("composer", undefined, { drop: "blocked" });
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it("is sent back in the session after one they typed in", async () => {
		const mod = load();
		await mod.prompt("composer");
		await mod.end();
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it("is let end on a statement", async () => {
		const mod = load();
		await mod.turn({ answer: "Done." });
		expect(mod.submitted).toEqual([]);
	});

	it.each(["aborted", "refusal", "error"] as const)("is let end by %s", async (reason) => {
		const mod = load();
		await mod.turn({ ...ASKING, reason });
		expect(mod.submitted).toEqual([]);
	});

	it.each(ASKING_OPERATIONS.flatMap((tool) => named(tool)))(
		"is let end when %s put a question to them in it",
		async (tool) => {
			const mod = load();
			expect(await mod.checked(tool)).toEqual({ decision: "allow" });
			await mod.turn(ASKING);
			expect(mod.submitted).toEqual([]);
			// The next turn is its own.
			await mod.turn(ASKING);
			expect(mod.submitted).toHaveLength(1);
		},
	);

	it("is let end when Claude Code's own question was put to them in it", async () => {
		const mod = load();
		await mod.toolCall(ASKED);
		// Turned to Loopback, it has been put to nobody; asked again, the dialog put it to them.
		await mod.toolCall(ASKED);
		await mod.turn(ASKING);
		expect(mod.submitted).toEqual([]);
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it("is sent back when Claude Code's own question was turned to Loopback and never put there", async () => {
		const mod = load();
		await mod.toolCall(ASKED);
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it.each([
		...Object.keys(AGENT_OPERATIONS)
			.filter((tool) => !ASKING_OPERATIONS.some((asking) => asking === tool))
			.flatMap((tool) => named(tool)),
		...named("ask_question_later"),
		"ask_question",
		"Read",
	])("is sent back when %s was called in it, which asks nothing", async (tool) => {
		const mod = load();
		await mod.checked(tool);
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it("is sent back after a subagent's own question", async () => {
		const mod = load();
		await mod.checked("mcp__loopback__ask_question", "a1");
		await mod.toolCall({ ...ASKED, agentId: "a1" });
		await mod.toolCall({ ...ASKED, agentId: "a1" });
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
	});

	it("is let end when it asked through Loopback, whatever a subagent's turn did meanwhile", async () => {
		const mod = load();
		await mod.checked("mcp__loopback__ask_question");
		await mod.turn({ agentId: "a1" });
		await mod.turn(ASKING);
		expect(mod.submitted).toEqual([]);
	});

	it("is let end when it was sent back already, so it can never loop, then starts over", async () => {
		const mod = load();
		await mod.turn(ASKING);
		await mod.turn({ agentId: "a1", ...ASKING });
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(1);
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(2);
	});

	it("is sent back in a session of its own, whatever the one before it did", async () => {
		const asked = load();
		await asked.toolCall({ tool: "AskUserQuestion" });
		await asked.end();
		await asked.turn(ASKING);
		expect(asked.submitted).toHaveLength(1);

		const sentBack = load();
		await sentBack.turn(ASKING);
		await sentBack.end();
		await sentBack.turn(ASKING);
		expect(sentBack.submitted).toHaveLength(2);
	});

	it.each<readonly [string, NonNullable<Answers["submit"]>]>([
		["dropped", () => Promise.resolve({ drop: "the session was stopped" })],
		["refused", () => Promise.reject(new Error("no"))],
	])("is sent back the next time, when the prompt was %s", async (_, submit) => {
		const mod = load({ submit });
		await mod.turn(ASKING);
		await mod.turn(ASKING);
		expect(mod.submitted).toHaveLength(2);
		expect(mod.printed).toEqual([]);
	});

	it.each<readonly [string, Answers]>([
		["isn't connected", { connect: refused("failed") }],
		["doesn't answer", { terminalAnswered: () => Promise.reject(new Error("gone")) }],
		[
			"refuses new asks",
			{
				terminalAnswered: () =>
					Promise.resolve(
						answer(JSON.stringify({ v: 1, refused: refusal("plan.limit", "No asks left.") })),
					),
			},
		],
		[
			"refuses the call",
			{
				terminalAnswered: () =>
					Promise.resolve(answer(JSON.stringify(refusal("core.retry_later", "Later.")), true)),
			},
		],
		["is older than the plugin", { terminalAnswered: () => Promise.resolve(answer("")) }],
	])("is let end while Loopback %s", async (_, answers) => {
		const mod = load(answers);
		await mod.turn(ASKING);
		expect(mod.submitted).toEqual([]);
		expect(mod.printed).toHaveLength(1);
	});
});

/** The lines a person reads over two turns' ends. */
const lines = async (answers: Answers) => {
	const mod = load(answers);
	await mod.turn();
	await mod.turn();

	return mod.printed;
};

/** Loopback answering terminal_answered with a text. */
const told = (text: string, isError = false): Answers => ({
	terminalAnswered: () => Promise.resolve(answer(text, isError)),
});

describe("when Loopback can't take a call", () => {
	const NOT_TAKEN =
		"Loopback couldn't take the plugin's call. If it goes on, update the Loopback server. Questions, plans and permission prompts stay in this terminal.";

	it.each<readonly [string, Answers, string]>([
		[
			"it needs a sign-in",
			{ connect: refused("auth") },
			"Not signed in to Loopback: run /mcp. Questions, plans and permission prompts stay in this terminal.",
		],
		...[
			"failed",
			"disabled",
			"unlisted",
			"unapproved",
			"policy",
			"a reason of a later version",
		].map(
			(reason) =>
				[
					`it isn't connected (${reason})`,
					{ connect: refused(reason) },
					"Not connected to Loopback: run /mcp to see why. Questions, plans and permission prompts stay in this terminal.",
				] as const,
		),
		[
			"the connection fails outright",
			{ connect: () => Promise.reject(new Error("Boom")) },
			"Loopback didn't answer. Questions, plans and permission prompts stay in this terminal.",
		],
		[
			"a call fails outright",
			{ terminalAnswered: () => Promise.reject(new Error("Boom")) },
			"Loopback didn't answer. Questions, plans and permission prompts stay in this terminal.",
		],
		[
			"new asks are refused",
			told(JSON.stringify({ v: 1, refused: refusal("plan.limit", "Your asks ran out.") })),
			"Your asks ran out.",
		],
		[
			"the call is refused",
			told(JSON.stringify(refusal("plan.paused", "Loopback is paused.")), true),
			"Loopback is paused.",
		],
		[
			"the call is refused, not by a plan",
			told(JSON.stringify(refusal("core.retry_later", "Loopback is being updated.")), true),
			"Loopback is being updated. Questions, plans and permission prompts stay in this terminal.",
		],
		[
			"the server no longer serves the plugin's version",
			told(
				JSON.stringify({ ...refusal("plugin.version_unsupported", "Not served."), supported: [2] }),
				true,
			),
			"This plugin is older than the Loopback server takes: update the plugin. Questions, plans and permission prompts stay in this terminal.",
		],
		["the server's error isn't its JSON", told('Invalid arguments: "v"', true), NOT_TAKEN],
		["the connection dropped under the call", told("ECONNRESET: closed", true), NOT_TAKEN],
		["the server's error is JSON of another shape", told('{"error":"no"}', true), NOT_TAKEN],
		["the server's error is no object", told("null", true), NOT_TAKEN],
		["the server's error names no message", told('{"v":1,"code":"x"}', true), NOT_TAKEN],
		["the server answers nothing", told(""), NOT_TAKEN],
		["the server's answer says nothing of refusals", told('{"v":1}'), NOT_TAKEN],
		["the server's refusal has another shape", told('{"v":1,"refused":{"code":7}}'), NOT_TAKEN],
	])("prints one line, once, when %s", async (_, answers, line) => {
		expect(await lines(answers)).toEqual([line]);
	});

	it("prints each cause of its own", async () => {
		let reason = "auth";
		const mod = load({ connect: () => refused(reason)() });
		await mod.turn();
		reason = "failed";
		await mod.turn();
		await mod.turn();
		expect(mod.printed).toHaveLength(2);
	});

	it("prints that a call failed and that one wasn't taken each once", async () => {
		let failing = true;

		const mod = load({
			terminalAnswered: () =>
				failing ? Promise.reject(new Error("gone")) : Promise.resolve(answer("no", true)),
		});

		await mod.turn();
		failing = false;
		await mod.turn();
		await mod.turn();
		expect(mod.printed).toHaveLength(2);
	});

	it("prints again in the next session", async () => {
		const mod = load({ connect: refused("auth") });
		await mod.turn();
		expect(await mod.end()).toBe(CORE);
		await mod.turn();
		expect(mod.printed).toHaveLength(2);
	});

	it("prints nothing while it takes calls", async () => {
		expect(await lines({})).toEqual([]);
	});

	it.each<readonly [string, Answers]>([
		["connecting rejects", { connect: () => Promise.reject(new Error("Boom")) }],
		[
			"connecting throws",
			{
				connect: () => {
					throw new Error("Boom");
				},
			},
		],
		["the session has no id", { session: () => Promise.reject(new Error("Boom")) }],
		[
			"every call rejects",
			{
				openInbox: () => Promise.reject(new Error("Boom")),
				terminalAnswered: () => Promise.reject(new Error("Boom")),
			},
		],
		[
			"an answer is empty",
			{ terminalAnswered: () => Promise.resolve({ content: [], isError: false }) },
		],
	])("fails no hook and prints one line when %s", async (_, answers) => {
		const mod = load(answers);
		const result = { result: { plan: "p" } };
		const core = () => Promise.resolve(result);

		expect(await mod.toolCall({ tool: "ExitPlanMode" }, core)).toBe(result);
		expect(await mod.turn()).toBe(CORE);
		expect(mod.printed).toHaveLength(1);
	});
});

describe("when Loopback hangs", () => {
	const LINE =
		"Loopback didn't answer. Questions, plans and permission prompts stay in this terminal.";

	const hung: ReadonlyArray<readonly [string, Answers]> = [
		["connecting", { connect: never }],
		["every call", { openInbox: never, terminalAnswered: never }],
		["naming the session", { session: never }],
	];

	it.each(hung)(
		"a turn's end holds nothing and prints one line, as %s hangs",
		async (_, answers) => {
			const mod = load(answers);
			expect(await mod.turn(ASKING)).toBe(CORE);
			expect(mod.sleeps.map(({ ms }) => ms)).toEqual([10_000]);
			expect(mod.printed).toEqual([]);
			await runOut(mod);
			expect(mod.printed).toEqual([LINE]);
			expect(mod.submitted).toEqual([]);
		},
	);

	it("a plan holds nothing and prints one line", async () => {
		const mod = load({ terminalAnswered: never });
		const result = { result: { plan: "p" } };
		expect(await mod.toolCall({ tool: "ExitPlanMode" }, () => Promise.resolve(result))).toBe(
			result,
		);
		await settled();
		await runOut(mod);
		expect(mod.printed).toEqual([LINE]);
	});

	it("one line is the session's, as one call fails outright and the next hangs", async () => {
		const mod = load({
			openInbox: never,
			terminalAnswered: () => Promise.reject(new Error("gone")),
		});

		await mod.turn();
		const asked = mod.toolCall(ASKED, dialog().core);
		await settled();
		await runOut(mod);
		await asked;
		expect(mod.printed).toEqual([LINE]);
	});

	it("leaves no wait behind a call that was answered", async () => {
		const mod = load();
		await mod.toolCall({ tool: "ExitPlanMode" }, () => Promise.resolve({ result: { plan: "p" } }));
		await mod.turn();
		expect(mod.sleeps.map(({ signal }) => signal?.aborted)).toEqual([true, true]);
	});

	it("says nothing of an answer that comes after the wait for it", async () => {
		const { promise, resolve: late } = Promise.withResolvers<McpToolResult>();
		const mod = load({ terminalAnswered: () => promise });
		await mod.turn(ASKING);
		await runOut(mod);
		late(answer(JSON.stringify(refusal("plan.paused", "Paused.")), true));
		await settled();
		expect(mod.printed).toEqual([LINE]);
	});
});
