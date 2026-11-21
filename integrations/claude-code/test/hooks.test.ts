import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_OPERATIONS } from "@loopbacktools/server/edge";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The plugin's hooks, run as Claude Code runs them: a process given the event's JSON on stdin, in
 * real repositories, whose stdout is what Claude Code reads.
 */

const hooks = join(import.meta.dirname, "..", "hooks");

/**
 * Every tool of Loopback's, as the server the plugin is tested against serves them: the vendored
 * release's agent operations, each one an MCP tool of the same name.
 */
const TOOLS = Object.keys(AGENT_OPERATIONS);

/** The tools of Loopback's that a hook's text names, in the order `TOOLS` gives them. */
const toolsIn = (text: string) => TOOLS.filter((tool) => text.includes(tool));

/** The event's JSON a hook reads on stdin: the fields these cases give it. */
interface HookEvent {
	readonly cwd?: string;
	readonly hook_event_name?: string;
	readonly tool_name?: string;
	readonly tool_input?: {
		readonly project: string;
		readonly questions: ReadonlyArray<{ readonly question: string }>;
	};
	readonly permission_mode?: string;
	readonly last_assistant_message?: string;
	readonly stop_hook_active?: boolean;
	readonly background_tasks?: ReadonlyArray<{ readonly description: string }>;
}

/** What a hook printed, parsed, or `undefined` when it printed nothing and let the event through. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
const run = (hook: string, input: HookEvent): Record<string, unknown> | undefined => {
	const result = spawnSync("bash", [join(hooks, hook)], {
		input: JSON.stringify(input),
		encoding: "utf8",
	});

	expect(result.stderr).toBe("");
	expect(result.status).toBe(0);

	// SAFETY: a hook prints one JSON object, or nothing when it lets the event through.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what a hook prints, read as a JSON object; checking it would add a refusal. And it is a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	return result.stdout === "" ? undefined : (JSON.parse(result.stdout) as Record<string, unknown>);
};

const git = (cwd: string, ...args: Array<string>) =>
	execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
		cwd,
		stdio: "pipe",
	});

let root: string;

/** A repository's main checkout, a worktree of it elsewhere, and a folder in no repository. */
let checkout: string;
let worktree: string;
let loose: string;

beforeAll(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "loopback-hooks-")));
	checkout = join(root, "acme");
	mkdirSync(join(checkout, "src"), { recursive: true });
	git(checkout, "init", "--quiet");
	git(checkout, "commit", "--quiet", "--allow-empty", "--message", "Start");
	worktree = join(root, "agent-a0102882");
	git(checkout, "worktree", "add", "--quiet", worktree);
	loose = join(root, "notes");
	mkdirSync(loose);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const projectFrom = (cwd: string) => {
	const output = run("ask-through-loopback.sh", { cwd });
	// SAFETY: ask-through-loopback.sh denies with its reason in hookSpecificOutput.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hook's output, read as this shape; checking it would add a refusal.
	const hook = output?.["hookSpecificOutput"] as { permissionDecisionReason: string };

	return /project: "([^"]*)"/.exec(hook.permissionDecisionReason)?.[1];
};

describe("the project an ask names", () => {
	it("is the folder the repository is checked out in, from anywhere inside it", () => {
		expect(projectFrom(checkout)).toBe("acme");
		expect(projectFrom(join(checkout, "src"))).toBe("acme");
	});

	it("is the main checkout's from a worktree, so one project is never two in the inbox", () => {
		expect(projectFrom(worktree)).toBe("acme");
	});

	it("is the working directory's outside a repository", () => {
		expect(projectFrom(loose)).toBe("notes");
	});
});

const context = (cwd: string) => {
	const output = run("session-context.sh", { cwd, hook_event_name: "SessionStart" });
	// SAFETY: session-context.sh answers with hookSpecificOutput's strings.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hook's output, read as this shape; checking it would add a refusal.
	const hook = output?.["hookSpecificOutput"] as Record<string, string>;
	expect(hook["hookEventName"]).toBe("SessionStart");

	return hook["additionalContext"] ?? "";
};

describe("as a session starts", () => {
	it("tells the agent to reach the person through Loopback's tools, naming the project", () => {
		const text = context(checkout);
		expect(text).toContain(`project: "acme"`);
		expect(text).toContain("Loopback inbox");
		expect(text).toContain("mcp__loopback__ask_question");
	});

	it("says only what the hook can, leaving when to use each tool to its description", () => {
		const text = context(checkout);
		expect(text.length).toBeLessThan(1500);
		// ask_question only shows how the tools are named.
		expect(toolsIn(text)).toEqual(["ask_question"]);
	});

	it("says how to tell Loopback isn't connected, and to ask in the reply then", () => {
		expect(context(checkout)).toMatch(/isn't connected[^.]*: ask in your reply/);
	});

	it("is the same for every project but for its name", () => {
		const acme = context(checkout);
		const notes = context(loose);
		expect(notes).not.toBe(acme);
		expect(notes.replaceAll(`"notes"`, `"acme"`)).toBe(acme);
	});
});

describe("Claude Code's built-in question prompt", () => {
	it("is turned away, to ask with Loopback's ask_question in the same shape", () => {
		const output = run("ask-through-loopback.sh", { cwd: checkout, tool_name: "AskUserQuestion" });
		expect(output?.["hookSpecificOutput"]).toEqual({
			hookEventName: "PreToolUse",
			permissionDecision: "deny",
			permissionDecisionReason:
				'Ask through Loopback\'s `ask_question`, with the same `questions` (it takes the same shape) and `project: "acme"`.',
		});
	});
});

describe("every hook that calls Loopback", () => {
	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooks, "hooks.json"), "utf8")) as {
		// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
		hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
	};

	/** The tool each `mcp_tool` hook calls, on every event. */
	const called = Object.values(config.hooks).flatMap((matchers) =>
		matchers
			.flatMap(({ hooks }) => hooks)
			.filter((hook) => hook["type"] === "mcp_tool")
			.map((hook) => hook["tool"]),
	);

	it("calls a tool the server has", () => {
		expect(called.length).toBeGreaterThan(0);
		expect(called.filter((tool) => !TOOLS.some((name) => name === tool))).toEqual([]);
	});
});

/** Whether Claude Code runs a matcher's hooks for a tool, read as its hooks reference says. */
const matches = (matcher: string | undefined, tool: string) =>
	matcher === undefined || matcher === "" || matcher === "*"
		? true
		: /^[\w\s,|-]+$/.test(matcher)
			? matcher.split(/[|,]/).some((name) => name.trim() === tool)
			: new RegExp(matcher).test(tool);

describe("plan mode and permission prompts", () => {
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	type Matcher = { matcher: string; hooks: Array<Record<string, unknown>> };

	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooks, "hooks.json"), "utf8")) as {
		hooks: Record<string, Array<Matcher>>;
	};

	const requests = config.hooks["PermissionRequest"] ?? [];

	/** The hooks Claude Code runs when it would ask permission for a tool. */
	const hooksFor = (tool: string) =>
		requests.filter(({ matcher }) => matches(matcher, tool)).flatMap(({ hooks }) => hooks);

	it("puts the plan ExitPlanMode would leave with to the person, for up to an hour", () => {
		expect(hooksFor("ExitPlanMode")).toEqual([
			{
				type: "mcp_tool",
				server: "loopback",
				tool: "review_plan",
				timeout: 3600,
				input: {
					plan: "${tool_input.plan}",
					planFile: "${tool_input.planFilePath}",
					session: "${session_id}",
					agent: "${agent_id}",
					cwd: "${cwd}",
				},
			},
		]);
	});

	it.each([
		"Bash",
		"Edit",
		"Write",
		"WebFetch",
		"NotebookEdit",
		"WebSearch",
		"Monitor",
		"PowerShell",
		"mcp__github__create_pull_request",
	])("asks the person's permission for %s, for up to an hour", (tool) => {
		expect(hooksFor(tool)).toEqual([
			{
				type: "mcp_tool",
				server: "loopback",
				tool: "ask_permission",
				timeout: 3600,
				input: {
					tool: "${tool_name}",
					input: "${tool_input}",
					session: "${session_id}",
					agent: "${agent_id}",
					cwd: "${cwd}",
				},
			},
		]);
	});

	it("leaves AskUserQuestion to the hook that turns it away", () => {
		expect(hooksFor("AskUserQuestion")).toEqual([]);
	});

	it("asks permission for tools whose names only contain those it leaves out", () => {
		for (const tool of [
			"ExitPlanModeLater",
			"mcp__x__AskUserQuestion",
			"mcp__loopback-hosted__ask_question",
			"mcp__x__mcp__loopback__ask_question",
		]) {
			expect(hooksFor(tool).map((hook) => hook["tool"])).toEqual(["ask_permission"]);
		}
	});

	it.each([
		"mcp__loopback__ask_question",
		"mcp__loopback__update_ask",
		"mcp__loopback__create_upload",
	])("allows Loopback's own %s at once, and never asks the person about it", (tool) => {
		expect(hooksFor(tool)).toEqual([
			{
				type: "command",
				command: '"${CLAUDE_PLUGIN_ROOT}/hooks/allow-loopback.sh"',
				shell: "bash",
			},
		]);
	});

	it("allows a Loopback tool with exactly an allow, changing nothing about the call", () => {
		const input = {
			hook_event_name: "PermissionRequest",
			tool_name: "mcp__loopback__ask_question",
			tool_input: { project: "acme", questions: [{ question: "Which port?" }] },
			permission_mode: "plan",
		};

		expect(run("allow-loopback.sh", input)).toEqual({
			hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
		});
	});
});

/**
 * Loopback's terminal_answered, as an `mcp_tool` hook calls it for `event`, for ten seconds at
 * most. What it sends is checked against the server's rules below, not against a copy of it.
 */
const answered = (event: string) => ({
	type: "mcp_tool",
	server: "loopback",
	tool: "terminal_answered",
	timeout: 10,
	input: expect.objectContaining({ event }),
});

describe("when Claude Code's own prompt answers first", () => {
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	type Matcher = { matcher?: string; hooks: Array<Record<string, unknown>> };

	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooks, "hooks.json"), "utf8")) as {
		hooks: Record<string, Array<Matcher>>;
	};

	/** The hooks Claude Code runs on `event`, for a tool on a tool event. */
	const hooksOn = (event: string, tool = "") =>
		(config.hooks[event] ?? [])
			.filter(({ matcher }) => matches(matcher, tool))
			.flatMap(({ hooks }) => hooks);

	it("sends the plan ExitPlanMode went ahead with", () => {
		expect(hooksOn("PostToolUse", "ExitPlanMode")).toEqual([answered("plan")]);
	});

	it.each([
		"Bash",
		"Write",
		"Edit",
		"MultiEdit",
		"NotebookEdit",
		"WebFetch",
		"WebSearch",
		"Read",
		"mcp__github__create_pull_request",
		"mcp__loopback__ask_question",
	])(
		"sends nothing after a %s call, ran or failed: no tool's input leaves after it runs",
		(tool) => {
			expect(hooksOn("PostToolUse", tool)).toEqual([]);
			expect(hooksOn("PostToolUseFailure", tool)).toEqual([]);
		},
	);

	it("sends the main agent's turn when it ends, beside the hook that keeps it asking through Loopback", () => {
		expect(hooksOn("Stop")).toEqual([
			{
				type: "command",
				command: '"${CLAUDE_PLUGIN_ROOT}/hooks/stop-if-asking.sh"',
				shell: "bash",
			},
			answered("turn"),
		]);
	});

	it("sends the main agent's turn from Stop alone, which fires only in the main agent", () => {
		// StopFailure, a turn's end on an API error, fires in a subagent too (Claude Code 2.1.329 runs
		// it from every agent's loop, with that agent's agent_id), where a turn would close the main
		// agent's asks while its prompt may still be waiting. So it sends a subagent's turn instead.
		const turns = Object.entries(config.hooks).filter(([, matchers]) =>
			matchers
				.flatMap(({ hooks }) => hooks)
				.some(
					(hook) =>
						hook["tool"] === "terminal_answered" &&
						// SAFETY: an mcp_tool hook's input in hooks.json is an object.
						// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- a hook's input in hooks.json, read as an object; checking it would add a refusal. And it is a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
						(hook["input"] as Record<string, unknown>)["event"] === "turn",
				),
		);

		expect(turns.map(([event]) => event)).toEqual(["Stop"]);
	});

	it.each(["SubagentStop", "TeammateIdle"])(
		"sends a subagent's turn when a %s turn ends, whatever agent fired it",
		(event) => {
			expect(hooksOn(event, "Explore")).toEqual([answered("subagent_turn")]);
			expect(hooksOn(event, "")).toEqual([answered("subagent_turn")]);
		},
	);

	it("sends a subagent's turn when a turn ends on an API error (StopFailure), whatever the error", () => {
		for (const error of ["rate_limit", "server_error", "invalid_request", "unknown"]) {
			expect(hooksOn("StopFailure", error), error).toEqual([answered("subagent_turn")]);
		}
	});

	describe("what it sends, as Claude Code fills it in, fits the server's rules for its event", () => {
		/**
		 * A hook's input as Claude Code fills it in from its event's JSON, as 2.1.329's `mcp_tool`
		 * hooks do: each `${path}` in a string is the value at that dotted path, a string as it is,
		 * anything else as its JSON, and "" when it is absent or null. Every key is kept, so a field
		 * the event lacks is sent as "".
		 */
		// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, quality/no-unknown-returns, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- a hook's input is any JSON, filled in as it is; any type for it is a dictionary of a union. And it is a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
		const fill = (value: unknown, from: Record<string, unknown>): unknown => {
			// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Claude Code fills in any JSON by its kind, and only typeof tells a string or an object apart there.
			if (typeof value === "string") {
				return value.replaceAll(/\$\{([a-zA-Z_][a-zA-Z0-9_.]*)\}/g, (_, path: string) => {
					let at: unknown = from;

					for (const key of path.split(".")) {
						at =
							// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Claude Code fills in any JSON by its kind, and only typeof tells a string or an object apart there.
							at !== null && typeof at === "object"
								? // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- an object the template reads by key; a read any other way would change what an inherited key gives. And it is a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks. SAFETY: `at` is a non-null object here, which the template reads by key.
									(at as Record<string, unknown>)[key]
								: undefined;
					}

					if (at === undefined || at === null) {
						return "";
					}

					// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Claude Code fills in any JSON by its kind, and only typeof tells a string or an object apart there.
					return typeof at === "string" ? at : JSON.stringify(at);
				});
			}

			if (Array.isArray(value)) {
				return value.map((each) => fill(each, from));
			}

			// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Claude Code fills in any JSON by its kind, and only typeof tells a string or an object apart there.
			if (value !== null && typeof value === "object") {
				return Object.fromEntries(
					Object.entries(value).map(([key, each]) => [key, fill(each, from)]),
				);
			}

			return value;
		};

		const SESSION = "4e67e9aa-2f9c-4756-bf7a-65d45b36923e";
		const PLAN = "# Plan: create hello.txt\n\n1. Write `hello.txt` containing `hi`.\n";

		/**
		 * Who a hook fires in, as its event's JSON says: the main agent, whose JSON carries no
		 * `agent_id` (as Claude Code sends it, Stop and StopFailure alike), or an empty one, which
		 * fills in the same; a subagent, with its own; and an agent team teammate whose TeammateIdle
		 * carries none, which its reference allows.
		 */
		const AGENTS = new Map([
			["the main agent with no agent_id", {}],
			['the main agent with agent_id ""', { agent_id: "" }],
			["a subagent", { agent_id: "a89929ac7415966fb", agent_type: "Explore" }],
			["a teammate with no agent_id", {}],
		]);

		/** What each event's JSON carries beside the fields every event has, as its reference says. */
		const EVENTS = new Map([
			[
				"PostToolUse",
				{
					tool_name: "ExitPlanMode",
					tool_input: {},
					tool_response: { plan: PLAN, isAgent: false, filePath: "/Users/ada/.claude/plans/a.md" },
					tool_use_id: "toolu_013G4uHeAAx6vD7MX7ALLDp1",
				},
			],
			[
				"Stop",
				{
					stop_hook_active: false,
					last_assistant_message: "Done.",
					background_tasks: [],
					session_crons: [],
				},
			],
			[
				"SubagentStop",
				{
					stop_hook_active: false,
					agent_transcript_path: `/Users/ada/.claude/projects/acme/${SESSION}/subagents/a.jsonl`,
					last_assistant_message: "Done.",
					background_tasks: [],
					session_crons: [],
				},
			],
			[
				"StopFailure",
				{
					error: "unknown",
					last_assistant_message: "API Error: 400 The request is invalid.",
				},
			],
			["TeammateIdle", { teammate_name: "researcher", team_name: "session-a1b2c3d4" }],
		]);

		/** The JSON Claude Code gives a hook on `event` that fired in `agent`. */
		const payload = (event: string, agent: string) => ({
			session_id: SESSION,
			transcript_path: `/Users/ada/.claude/projects/acme/${SESSION}.jsonl`,
			cwd: "/Users/ada/projects/acme",
			permission_mode: "default",
			hook_event_name: event,
			...AGENTS.get(agent),
			...EVENTS.get(event),
		});

		/**
		 * What loopback-server's terminal_answered takes for each event (its `terminalProblem`), and
		 * its schema's: a known `event`, a `session`, and no field but `agent` and `plan`, each a
		 * string. A subagent's turn must name its agent here, though the server takes one naming none
		 * for a no-op: a hook that never named it would close nothing. A plan names its agent too, as
		 * its review was opened for that agent.
		 */
		const RULES = new Map([
			["plan", { names: ["plan", "agent"], namesNo: [] }],
			["turn", { names: [], namesNo: ["agent", "plan"] }],
			["subagent_turn", { names: ["agent"], namesNo: ["plan"] }],
		]);

		/** Why what a hook sent, filled in from `from`, doesn't fit its event, if it doesn't. */
		// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
		const problems = (sent: Record<string, unknown>, from: Record<string, unknown>) => {
			const event = String(sent["event"]);
			const rules = RULES.get(event);
			// SAFETY: tool_response, where an event has one, is an object.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- the event's tool_response, read as this shape; checking it would add a refusal. And it is a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
			const response = from["tool_response"] as Record<string, unknown> | undefined;

			return [
				...(rules === undefined ? [`"${event}" is no event terminal_answered takes`] : []),
				...Object.keys(sent)
					.filter((key) => !["event", "session", "agent", "plan"].includes(key))
					.map((key) => `it sends ${key}, which terminal_answered refuses`),
				...Object.entries(sent)
					// oxlint-disable-next-line anti-slop/no-runtime-typeof -- the server takes each field the hook sends only as a string, and this checks the JSON it would send.
					.filter(([, value]) => typeof value !== "string")
					.map(([key]) => `its ${key} isn't a string`),
				...(sent["session"] === from["session_id"] && sent["session"] !== ""
					? []
					: [`its session isn't the session's id`]),
				...(rules?.names ?? [])
					.filter((key) => !(key in sent))
					.map((key) => `a "${event}" names its ${key}`),
				...(rules?.namesNo ?? [])
					.filter((key) => key in sent)
					.map((key) => `a "${event}" names no ${key}`),
				...("agent" in sent && sent["agent"] !== (from["agent_id"] ?? "")
					? [`its agent isn't the agent's id`]
					: []),
				...("plan" in sent && (sent["plan"] === "" || sent["plan"] !== response?.["plan"])
					? [`its plan isn't the plan that went ahead`]
					: []),
			];
		};

		/** Every hook that calls terminal_answered, with the event it is on. */
		const answering = Object.entries(config.hooks).flatMap(([event, matchers]) =>
			matchers
				.flatMap(({ hooks }) => hooks)
				.filter((hook) => hook["tool"] === "terminal_answered")
				.map((hook) => ({
					event,
					// SAFETY: an mcp_tool hook's input in hooks.json is an object.
					// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- a hook's input in hooks.json, read as an object; checking it would add a refusal. And it is a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
					input: hook["input"] as Record<string, unknown>,
				})),
		);

		it("is checked for every hook that calls it", () => {
			expect(answering.map(({ event }) => event)).toEqual([
				"PostToolUse",
				"Stop",
				"StopFailure",
				"SubagentStop",
				"TeammateIdle",
			]);
		});

		it.each(
			answering.flatMap(({ event, input }) =>
				[...AGENTS.keys()].map((agent) => [event, agent, input] as const),
			),
		)("on %s, fired in %s", (event, agent, input) => {
			const from = payload(event, agent);
			// SAFETY: filling in keeps the template's shape, and the template is an object.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- the filled-in input, an object as its template is; checking it would add a refusal. And it is a hook's JSON, or hooks.json's, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
			const sent = fill(input, from) as Record<string, unknown>;
			expect(problems(sent, from), JSON.stringify(sent)).toEqual([]);
		});
	});
});

const stop = (message: string, more: HookEvent = {}) =>
	run("stop-if-asking.sh", { cwd: checkout, last_assistant_message: message, ...more });

describe("a turn that ends", () => {
	it.each([
		["a question", "Shall I deploy?"],
		["a question and what follows it", "Want me to render it? It'd be 1080 wide."],
		["a question in bold", "Is it **Monday 19 Oct**?"],
		["a question about some code", "Run `pnpm test`?"],
		["a question after the work", "The tests pass.\n\nShould I push?"],
		["a list of questions", "Two things:\n1. Which port?\n2. Which region?"],
		["a decision handed over", "That's your call."],
		["an offer to wait on", "Next is L1.5. Say the word and I'll start it."],
		["an offer, said plainly", "Say if you'd like the orange icon in the top bar too."],
		["a request for permission", "May I drive your Chrome for it"],
	])("asking %s is sent back to ask through Loopback", (_, message) => {
		expect(stop(message)).toEqual({
			decision: "block",
			reason: expect.stringMatching(/ask_question tool .*project: "acme"/),
		});
	});

	it("is sent back naming the tools that put something to the person, and only those", () => {
		// SAFETY: the stop hook blocks a question with its reason.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hook's output, read as this shape; checking it would add a refusal.
		const reason = (stop("Shall I deploy?") as { reason: string }).reason;

		for (const tool of ["ask_question", "request_review", "request_action"]) {
			expect(reason).toContain(`${tool} tool`);
		}

		expect(toolsIn(reason)).toEqual(["ask_question", "request_review", "request_action"]);
	});

	it.each([
		["with a statement", "Done. The tests pass."],
		["with a question asked earlier in it", "Should I?\n\nNo: the tests already cover it."],
		["with code holding a question mark", 'Run this:\n\n```\ncurl "$U/?x=1"\n```'],
		["with a link holding a question mark", "Open `http://localhost/cb?code=1` to finish."],
		["with a table cell that is only a question mark", "| Plan | ? |\n| --- | --- |"],
		["with a quoted question", "The draft:\n\n> Any questions? Just reply and let me know."],
		["with a question in a title", 'The "Invited to one?" line stays as it is.'],
		["saying what it's waiting on", "Waiting on your call in Loopback."],
		["empty", ""],
	])("%s is let stop", (_, message) => {
		expect(stop(message)).toBeUndefined();
	});

	it("is let stop when this hook already sent it back once, so it can never loop", () => {
		expect(stop("Shall I deploy?", { stop_hook_active: true })).toBeUndefined();
	});

	it.each([
		["a server added as loopback", "loopback/request_review"],
		["a server added under another name", "inbox/update_ask"],
		["a tool's full name", "mcp__loopback__request_action"],
		["a tool's full name, under another server name", "mcp__inbox__ask_question"],
	])("is let stop while a Loopback ask from %s waits in the background", (_, task) => {
		expect(stop("Shall I deploy?", { background_tasks: [{ description: task }] })).toBeUndefined();
	});

	it("is still sent back when the only task in the background is an update, which waits on no one", () => {
		const tasks = [{ description: "mcp__loopback__send_update" }];
		expect(stop("Shall I deploy?", { background_tasks: tasks })).toMatchObject({
			decision: "block",
		});
	});

	it("is still sent back when a background task only mentions Loopback", () => {
		const tasks = [{ description: "pnpm dev in /Users/z/projects/hosted" }];
		expect(stop("Shall I deploy?", { background_tasks: tasks })).toMatchObject({
			decision: "block",
		});
	});
});
