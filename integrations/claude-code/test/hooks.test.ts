import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The plugin's hooks, run as Claude Code runs them: a process given the event's JSON on stdin, in
 * real repositories, whose stdout is what Claude Code reads.
 */

const hooks = join(import.meta.dirname, "..", "hooks");

/** What a hook printed, parsed, or `undefined` when it printed nothing and let the event through. */
const run = (hook: string, input: object): Record<string, unknown> | undefined => {
	const result = spawnSync("bash", [join(hooks, hook)], {
		input: JSON.stringify(input),
		encoding: "utf8",
	});
	expect(result.stderr).toBe("");
	expect(result.status).toBe(0);
	return result.stdout === "" ? undefined : (JSON.parse(result.stdout) as Record<string, unknown>);
};

const git = (cwd: string, ...args: string[]) =>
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

describe("the project an ask names", () => {
	const projectFrom = (cwd: string) => {
		const output = run("ask-through-loopback.sh", { cwd });
		const hook = output?.["hookSpecificOutput"] as { permissionDecisionReason: string };
		return /project: "([^"]*)"/.exec(hook.permissionDecisionReason)?.[1];
	};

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

describe("as a session starts", () => {
	const context = (cwd: string) => {
		const output = run("session-context.sh", { cwd, hook_event_name: "SessionStart" });
		const hook = output?.["hookSpecificOutput"] as Record<string, string>;
		expect(hook["hookEventName"]).toBe("SessionStart");
		return hook["additionalContext"] ?? "";
	};

	it("tells the agent to reach the person through Loopback's tools, naming the project", () => {
		const text = context(checkout);
		expect(text).toContain(`project: "acme"`);
		expect(text).toContain("Loopback inbox");
		expect(text).toContain("mcp__loopback__ask_question");
		expect(text).not.toContain("mcp__plugin_loopback");
	});

	it("says only what the hook can, leaving when to use each tool to its description", () => {
		const text = context(checkout);
		expect(text.length).toBeLessThan(1500);
		expect(text).not.toContain("send_briefing");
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

describe("plan mode and permission prompts", () => {
	type Matcher = { matcher: string; hooks: Record<string, unknown>[] };
	const config = JSON.parse(readFileSync(join(hooks, "hooks.json"), "utf8")) as {
		hooks: Record<string, Matcher[]>;
	};
	const requests = config.hooks["PermissionRequest"] ?? [];

	/** Whether Claude Code runs a matcher's hooks for a tool, read as its hooks reference says. */
	const matches = (matcher: string, tool: string) =>
		matcher === "" || matcher === "*"
			? true
			: /^[\w\s,|-]+$/.test(matcher)
				? matcher.split(/[|,]/).some((name) => name.trim() === tool)
				: new RegExp(matcher).test(tool);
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

describe("when Claude Code's own prompt answers first", () => {
	type Matcher = { matcher?: string; hooks: Record<string, unknown>[] };
	const config = JSON.parse(readFileSync(join(hooks, "hooks.json"), "utf8")) as {
		hooks: Record<string, Matcher[]>;
	};

	/** Whether Claude Code runs a matcher's hooks for a tool, read as its hooks reference says. */
	const matches = (matcher: string | undefined, tool: string) =>
		matcher === undefined || matcher === "" || matcher === "*"
			? true
			: /^[\w\s,|-]+$/.test(matcher)
				? matcher.split(/[|,]/).some((name) => name.trim() === tool)
				: new RegExp(matcher).test(tool);
	/** The hooks Claude Code runs on `event`, for a tool on a tool event. */
	const hooksOn = (event: string, tool = "") =>
		(config.hooks[event] ?? [])
			.filter(({ matcher }) => matches(matcher, tool))
			.flatMap(({ hooks }) => hooks);

	/**
	 * What each hook sends Loopback's terminal_answered, exactly: the server's tests of it
	 * (`packages/server/test/core/hooks.test.ts` in loopback-server) send these same three, with
	 * Claude Code's substitution, an absent field substituting as "".
	 */
	const SENDS = {
		plan: {
			event: "plan",
			session: "${session_id}",
			agent: "${agent_id}",
			plan: "${tool_response.plan}",
		},
		turn: { event: "turn", session: "${session_id}" },
		subagentTurn: { event: "subagent_turn", session: "${session_id}", agent: "${agent_id}" },
	};

	/** Loopback's terminal_answered, as an `mcp_tool` hook calls it, for ten seconds at most. */
	const answered = (input: Record<string, string>) => ({
		type: "mcp_tool",
		server: "loopback",
		tool: "terminal_answered",
		timeout: 10,
		input,
	});

	it("sends the plan ExitPlanMode went ahead with, from its response, as its input is empty then", () => {
		expect(hooksOn("PostToolUse", "ExitPlanMode")).toEqual([answered(SENDS.plan)]);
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

	it("sends the main agent's session alone when its turn ends, beside the hook that keeps it asking through Loopback", () => {
		expect(hooksOn("Stop")).toEqual([
			{
				type: "command",
				command: '"${CLAUDE_PLUGIN_ROOT}/hooks/stop-if-asking.sh"',
				shell: "bash",
			},
			answered(SENDS.turn),
		]);
	});

	it.each(["SubagentStop", "TeammateIdle"])(
		"sends the session and the agent's id when a %s turn ends, whatever agent fired it",
		(event) => {
			expect(hooksOn(event, "Explore")).toEqual([answered(SENDS.subagentTurn)]);
			expect(hooksOn(event, "")).toEqual([answered(SENDS.subagentTurn)]);
		},
	);

	it("sends terminal_answered only these three inputs, and names the agent on every other hook that calls Loopback", () => {
		const calls = Object.values(config.hooks)
			.flat()
			.flatMap(({ hooks }) => hooks)
			.filter((hook) => hook["type"] === "mcp_tool");
		const terminal = calls.filter((hook) => hook["tool"] === "terminal_answered");
		expect(terminal.map((hook) => hook["input"])).toEqual([
			SENDS.plan,
			SENDS.turn,
			SENDS.subagentTurn,
			SENDS.subagentTurn,
		]);
		for (const hook of calls.filter((each) => each["tool"] !== "terminal_answered")) {
			expect((hook["input"] as Record<string, string>)["agent"], String(hook["tool"])).toBe(
				"${agent_id}",
			);
		}
	});
});

describe("a turn that ends", () => {
	const stop = (message: string, more: object = {}) =>
		run("stop-if-asking.sh", { cwd: checkout, last_assistant_message: message, ...more });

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
		const reason = (stop("Shall I deploy?") as { reason: string }).reason;
		for (const tool of ["ask_question", "request_review", "request_action"]) {
			expect(reason).toContain(`${tool} tool`);
		}
		expect(reason).not.toContain("send_briefing");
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
		["the plugin's server", "plugin:loopback:loopback/ask_question"],
		["a server added as loopback", "loopback/request_review"],
		["a server added under another name", "inbox/update_ask"],
		["a tool's full name", "mcp__loopback__request_action"],
	])("is let stop while a Loopback ask from %s waits in the background", (_, task) => {
		expect(stop("Shall I deploy?", { background_tasks: [{ description: task }] })).toBeUndefined();
	});

	it.each([
		["a briefing, which Loopback no longer has", "mcp__loopback__send_briefing"],
		["an update, which waits on no one", "mcp__loopback__send_update"],
	])("is still sent back when the only task in the background is %s", (_, task) => {
		expect(stop("Shall I deploy?", { background_tasks: [{ description: task }] })).toMatchObject({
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
