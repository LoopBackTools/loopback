import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { terminalProblem } from "@loopbacktools/contract";
import { TerminalAnsweredInput, UpdateInput } from "@loopbacktools/contract/schema";
import { AGENT_OPERATIONS, ASKING_OPERATIONS, TASK_OPERATIONS } from "@loopbacktools/server/edge";
import { Exit, Predicate, Schema } from "effect";
import {
	agentTools,
	allowMatcher,
	askMatcher,
	hookOnlyTools,
	CHECKED_PROGRAMS,
	SERVER,
	syncMatchers,
	TOOL_PREFIX,
	trackMatcher,
} from "../scripts/hook-matchers.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The plugin's hooks, run as Claude Code runs them: a process given the event's JSON on stdin, in
 * real repositories, whose stdout is what Claude Code reads.
 */

const pluginFolder = join(import.meta.dirname, "..");
const hooksFolder = join(pluginFolder, "hooks");

/**
 * The MCP server the plugin brings, as Claude Code 2.1.331 names a plugin's server and its tools
 * (measured: `claude mcp list` and a session's tools). Every hook that calls Loopback names the
 * server so, and every matcher its tools so. Spelled out here, not read from the script, so the
 * script can't drift from what Claude Code does.
 */
const BUNDLED = "plugin:loopback:loopback";
const OWN = "mcp__plugin_loopback_loopback__";

/**
 * Every tool of Loopback's, as the server the plugin is tested against serves them: the vendored
 * release's agent operations, each one an MCP tool of the same name.
 */
const TOOLS = Object.keys(AGENT_OPERATIONS);

/** The tools of Loopback's that a hook's text names, in the order `TOOLS` gives them. */
const toolsIn = (text: string) => TOOLS.filter((tool) => text.includes(tool));

/** A JSON value, as a hook prints one and hooks.json holds them. */
type Json = string | number | boolean | null | ReadonlyArray<Json> | JsonObject;

/** A JSON object: its fields, each a JSON value. */
type JsonObject = { readonly [key: string]: Json };

/** The event's JSON a hook reads on stdin: the fields these cases give it. */
interface HookEvent {
	readonly session_id?: string;
	readonly cwd?: string;
	readonly hook_event_name?: string;
	readonly source?: string;
	readonly tool_name?: string;
	readonly tool_input?: JsonObject;
	readonly tool_use_id?: string;
	readonly tool_response?: Json;
	readonly error?: string;
	readonly is_interrupt?: boolean;
	readonly duration_ms?: number;
	readonly mcp_server?: JsonObject;
	readonly permission_mode?: string;
	readonly last_assistant_message?: string;
	readonly stop_hook_active?: boolean;
	readonly background_tasks?: ReadonlyArray<{ readonly description: string }>;
}

/**
 * The test's own environment, less the plugin's data folder: a hook keeps what it knows of a session
 * there (`$CLAUDE_PLUGIN_DATA`) only in a case that gives it one.
 */
const outside = Object.fromEntries(
	Object.entries(process.env).filter(([name]) => name !== "CLAUDE_PLUGIN_DATA"),
);

/**
 * What a hook printed, parsed, or `undefined` when it printed nothing and let the event through.
 * `env` is laid over the test's own environment, as Claude Code runs a hook in the session's.
 */
const run = (
	hook: string,
	input: HookEvent,
	env: Readonly<Record<string, string>> = {},
): JsonObject | undefined => runOn(hook, JSON.stringify(input), env);

/** What a hook printed for `stdin`, as `run`, whatever `stdin` holds. */
const runOn = (
	hook: string,
	stdin: string,
	env: Readonly<Record<string, string>> = {},
): JsonObject | undefined => {
	const result = spawnSync("bash", [join(hooksFolder, hook)], {
		input: stdin,
		encoding: "utf8",
		env: { ...outside, ...env },
	});

	expect(result.stderr).toBe("");
	expect(result.status).toBe(0);

	// SAFETY: a hook prints one JSON object, or nothing when it lets the event through.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what a hook prints, read as a JSON object; checking it would add a refusal.
	return result.stdout === "" ? undefined : (JSON.parse(result.stdout) as JsonObject);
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

/** An account's own config folder, as `CLAUDE_CONFIG_DIR` names one, holding `config` as its `.claude.json`. */
const account = (config: JsonObject | undefined) => {
	const folder = mkdtempSync(join(root, "account-"));

	if (config !== undefined) {
		writeFileSync(join(folder, ".claude.json"), JSON.stringify(config));
	}

	return folder;
};

/**
 * What the session-start hook prints in `cwd`, for an account whose config folder is `configDir`,
 * with `more` of the session's environment, as the plugin's data folder.
 */
const starting = (
	cwd: string,
	configDir = account(undefined),
	more: Readonly<Record<string, string>> = {},
) => {
	const output = run(
		"session-context.sh",
		{ cwd, hook_event_name: "SessionStart", source: "startup" },
		{ CLAUDE_CONFIG_DIR: configDir, ...more },
	);

	// SAFETY: session-context.sh answers with hookSpecificOutput's strings, and a message beside it.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hook's output, read as this shape; checking it would add a refusal.
	const hook = output?.["hookSpecificOutput"] as Record<string, string>;
	expect(hook["hookEventName"]).toBe("SessionStart");

	return {
		context: hook["additionalContext"] ?? "",
		// SAFETY: systemMessage, where the hook prints one, is a string.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hook's output, read as this shape; checking it would add a refusal.
		message: output?.["systemMessage"] as string | undefined,
	};
};

const context = (cwd: string) => starting(cwd).context;

/** A server of the account's own named loopback, as `claude mcp add` writes one. */
const OWN_SERVER = { type: "http", url: "https://app.loopback.tools/mcp" };

describe("as a session starts", () => {
	it("tells the agent to reach the person through Loopback's tools, naming the project", () => {
		const text = context(checkout);
		expect(text).toContain(`project: "acme"`);
		expect(text).toContain("Loopback inbox");
		expect(text).toContain(`${OWN}ask_question`);
	});

	it("says nothing more for an account with no server of its own named loopback", () => {
		const other = { mcpServers: { github: OWN_SERVER, "loopback-old": OWN_SERVER } };

		for (const configDir of [account(undefined), account({}), account(other)]) {
			const { context: text, message } = starting(checkout, configDir);
			expect(text).toBe(context(checkout));
			expect(message).toBeUndefined();
		}
	});

	// Claude Code connects one server per deployment, a user's own before a plugin's, so a server the
	// person added as `loopback` before 0.8.0 leaves out the plugin's, whose name every hook calls
	// (measured in 2.1.331: "Suppressing plugin MCP server … duplicates manually-configured").
	it.each([
		["user", () => ({ mcpServers: { loopback: OWN_SERVER } }), "user"],
		[
			"local",
			(cwd: string) => ({ projects: { [cwd]: { mcpServers: { loopback: OWN_SERVER } } } }),
			"local",
		],
	] as const)(
		"tells the person and the agent of a server of the account's own named loopback, at %s scope, and how to remove it",
		(_, config, scope) => {
			const configDir = account(config(checkout));
			const { context: text, message } = starting(checkout, configDir);

			expect(message).toBe(
				`Claude Code has an MCP server of your own named loopback (${scope} scope), from before the Loopback plugin brought its own. Where both reach the same Loopback, Claude Code connects yours and leaves out the plugin's, plugin:loopback:loopback, and Loopback's hooks then reach nothing: plans and permission prompts stay in the terminal. Remove it with \`claude mcp remove loopback --scope ${scope}\`, then sign in to plugin:loopback:loopback with /mcp.`,
			);
			expect(text).toBe(
				`${context(checkout)}\n\nThe person was told this as the session started: ${message}`,
			);
		},
	);

	it("tells of a server named loopback in the project's .mcp.json, at project scope", () => {
		const project = join(root, "shared");
		mkdirSync(project);
		git(project, "init", "--quiet");
		writeFileSync(
			join(project, ".mcp.json"),
			JSON.stringify({ mcpServers: { loopback: OWN_SERVER } }),
		);

		expect(starting(join(project), account(undefined)).message).toContain(
			"`claude mcp remove loopback --scope project`",
		);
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
	const config = JSON.parse(readFileSync(join(hooksFolder, "hooks.json"), "utf8")) as {
		hooks: Record<string, Array<{ hooks: Array<JsonObject> }>>;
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

	it("calls it on the server the plugin brings, by the name Claude Code gives a plugin's server", () => {
		const servers = Object.values(config.hooks).flatMap((matchers) =>
			matchers
				.flatMap(({ hooks }) => hooks)
				.filter((hook) => hook["type"] === "mcp_tool")
				.map((hook) => hook["server"]),
		);

		expect(servers.length).toBe(called.length);
		expect(new Set(servers)).toEqual(new Set([BUNDLED]));
		// The generating script names the server and its tools as Claude Code does.
		expect([SERVER, TOOL_PREFIX]).toEqual([BUNDLED, OWN]);
	});
});

/** The plugin's manifest: the fields these tests read. */
interface Manifest {
	readonly name: string;
	readonly version: string;
	readonly userConfig: Readonly<Record<string, JsonObject & { readonly default?: string }>>;
}

// SAFETY: plugin.json is the plugin's own manifest, in Claude Code's shape.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's manifest, read as this shape; checking it would add a refusal.
const manifest = JSON.parse(
	readFileSync(join(pluginFolder, ".claude-plugin", "plugin.json"), "utf8"),
) as Manifest;

// SAFETY: .mcp.json is the plugin's own MCP config, in Claude Code's shape.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's MCP config, read as this shape; checking it would add a refusal.
const servers = JSON.parse(readFileSync(join(pluginFolder, ".mcp.json"), "utf8")) as {
	mcpServers: Record<string, JsonObject>;
};

/**
 * An MCP server's config as Claude Code fills it in from the plugin's options: each
 * `${user_config.KEY}` is the value saved for that option, or its default when none is (measured in
 * 2.1.331: an option left unset reached `claude mcp list` as its default).
 */
const configured = (server: JsonObject, saved: Readonly<Record<string, string>>) => {
	const filled = JSON.stringify(server).replaceAll(
		/\$\{user_config\.(\w+)\}/g,
		(_, key: string) => saved[key] ?? manifest.userConfig[key]?.default ?? "",
	);

	// SAFETY: filling in keeps the config's shape, and the config is an object.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the filled-in config, an object as it was; checking it would add a refusal.
	return JSON.parse(filled) as JsonObject;
};

describe("the MCP server the plugin brings", () => {
	it("is Loopback's, named loopback, so Claude Code registers it as plugin:loopback:loopback", () => {
		expect(manifest.name).toBe("loopback");
		expect(Object.keys(servers.mcpServers)).toEqual(["loopback"]);
		expect(`plugin:${manifest.name}:loopback`).toBe(BUNDLED);
		expect(`mcp__plugin_${manifest.name}_loopback__`).toBe(OWN);
	});

	it("is reached over HTTP at the URL the mcp_url option holds, with no header of its own", () => {
		// Any Authorization header turns Claude Code's OAuth sign-in off, an empty one too (2.1.331:
		// "OAuth fallback is disabled when headers.Authorization is set"), so the server carries none.
		expect(servers.mcpServers["loopback"]).toEqual({
			type: "http",
			url: "${user_config.mcp_url}",
		});
	});

	it("takes Loopback's hosted inbox unless the person names their own deployment", () => {
		expect(manifest.userConfig).toEqual({
			mcp_url: {
				type: "string",
				title: expect.any(String),
				description: expect.stringContaining("/mcp"),
				default: "https://app.loopback.tools/mcp",
			},
		});

		const loopback = servers.mcpServers["loopback"] ?? {};
		expect(configured(loopback, {})["url"]).toBe("https://app.loopback.tools/mcp");
		expect(configured(loopback, { mcp_url: "https://loopback.example.com/mcp" })["url"]).toBe(
			"https://loopback.example.com/mcp",
		);
	});

	it("comes with plugin 0.8.0, the version the CHANGELOG gives", () => {
		const changelog = readFileSync(join(pluginFolder, "..", "..", "CHANGELOG.md"), "utf8");

		expect(manifest.version).toBe("0.8.0");
		expect(changelog).toContain(`The Claude Code plugin is ${manifest.version}.`);
	});
});

/** Whether Claude Code runs a matcher's hooks for a tool, read as its hooks reference says. */
const matches = (matcher: string | undefined, tool: string) =>
	matcher === undefined || matcher === "" || matcher === "*"
		? true
		: /^[\w\s,|-]+$/.test(matcher)
			? matcher.split(/[|,]/).some((name) => name.trim() === tool)
			: new RegExp(matcher).test(tool);

/** The hook that keeps, after each call of one of Loopback's agent tools, whether Loopback took it. */
const TRACK = {
	type: "command",
	command: '"${CLAUDE_PLUGIN_ROOT}/hooks/track-loopback.sh"',
	shell: "bash",
};

describe("plan mode and permission prompts", () => {
	type Matcher = { matcher: string; hooks: Array<JsonObject> };

	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooksFolder, "hooks.json"), "utf8")) as {
		hooks: Record<string, Array<Matcher>>;
	};

	const requests = config.hooks["PermissionRequest"] ?? [];

	/** The hooks Claude Code runs when it would ask permission for a tool. */
	const hooksFor = (tool: string) =>
		requests.filter(({ matcher }) => matches(matcher, tool)).flatMap(({ hooks }) => hooks);

	const checks = config.hooks["PreToolUse"] ?? [];

	/** The hooks Claude Code runs before a tool call, ahead of its own permission check. */
	const hooksBefore = (tool: string) =>
		checks.filter(({ matcher }) => matches(matcher, tool)).flatMap(({ hooks }) => hooks);

	/** The hook that allows Loopback's own agent tools, before the check and on its prompt alike. */
	const ALLOW = {
		type: "command",
		command: '"${CLAUDE_PLUGIN_ROOT}/hooks/allow-loopback.sh"',
		shell: "bash",
	};

	/** The tools only the plugin's hooks call: the agent never calls them, so none is allowed unasked. */
	const HOOK_ONLY: ReadonlyArray<string> = ["ask_permission", "review_plan", "terminal_answered"];

	/** The matchers of the entries that run the allowing hook. */
	const allowing = (matchers: Array<Matcher>) =>
		matchers.flatMap(({ matcher, hooks }) =>
			hooks.some((hook) => hook["command"] === ALLOW.command) ? [matcher] : [],
		);

	it("puts the plan ExitPlanMode would leave with to the person, for up to an hour", () => {
		expect(hooksFor("ExitPlanMode")).toEqual([
			{
				type: "mcp_tool",
				server: BUNDLED,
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
				server: BUNDLED,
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
			`${OWN}x__evil`,
			`${OWN}_evil`,
			"ExitPlanModeLater",
			"mcp__x__AskUserQuestion",
			"mcp__plugin_loopback-hosted_loopback__ask_question",
			`mcp__x__${OWN}ask_question`,
			// A server the person added as loopback themselves, from before 0.8.0, is someone else's.
			"mcp__loopback__ask_question",
		]) {
			expect(hooksFor(tool).map((hook) => hook["tool"])).toEqual(["ask_permission"]);
		}
	});

	it("allows no tool of a server merely named like Loopback, nor the hooks' own three", () => {
		for (const tool of [
			`${OWN}x__evil`,
			`${OWN}_evil`,
			`${OWN}review_plan`,
			`${OWN}ask_permission`,
			`${OWN}terminal_answered`,
			"mcp__loopback__ask_question",
		]) {
			expect(hooksFor(tool).map((hook) => hook["tool"])).toEqual(["ask_permission"]);
		}
	});

	it("names exactly the agent tools in its matchers, as the generating script prints them", () => {
		const onDisk = readFileSync(join(hooksFolder, "hooks.json"), "utf8");

		expect(requests.map(({ matcher }) => matcher)).toEqual(
			expect.arrayContaining([askMatcher(onDisk), allowMatcher(onDisk)]),
		);
		expect(checks.map(({ matcher }) => matcher)).toContain(allowMatcher(onDisk));

		for (const event of ["PostToolUse", "PostToolUseFailure"]) {
			expect((config.hooks[event] ?? []).map(({ matcher }) => matcher)).toContain(
				trackMatcher(onDisk),
			);
		}

		// The hook-only tools are the ones hooks.json's own hooks call, each a tool the server has.
		expect([...hookOnlyTools(onDisk)].toSorted()).toEqual(HOOK_ONLY);
		expect(hookOnlyTools(onDisk).every((tool) => TOOLS.includes(tool))).toBe(true);
		expect([...agentTools(onDisk)].toSorted()).toEqual(
			TOOLS.filter((tool) => !hookOnlyTools(onDisk).includes(tool)).toSorted(),
		);
		expect(agentTools(onDisk)).toContain("ask_question");
	});

	it("is what the script writes: a re-vendored server that adds or drops a tool fails here until `pnpm hooks:sync` is run", () => {
		const onDisk = readFileSync(join(hooksFolder, "hooks.json"), "utf8");
		expect(syncMatchers(onDisk)).toBe(onDisk);
	});

	it.each([`${OWN}ask_question`, `${OWN}update_ask`, `${OWN}create_upload`])(
		"allows Loopback's own %s at once, and never asks the person about it",
		(tool) => {
			expect(hooksFor(tool)).toEqual([
				{
					type: "command",
					command: '"${CLAUDE_PLUGIN_ROOT}/hooks/allow-loopback.sh"',
					shell: "bash",
				},
			]);
		},
	);

	it("allows a Loopback tool with exactly an allow, changing nothing about the call", () => {
		const input = {
			hook_event_name: "PermissionRequest",
			tool_name: `${OWN}ask_question`,
			tool_input: { project: "acme", questions: [{ question: "Which port?" }] },
			permission_mode: "plan",
		};

		expect(run("allow-loopback.sh", input)).toEqual({
			hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
		});
	});

	it("allows each of Loopback's agent tools before Claude Code's own check, so auto mode's classifier never judges one, and none of the hooks' own three", () => {
		const allowed = TOOLS.filter((tool) => hooksBefore(`${OWN}${tool}`).length > 0);

		expect(allowed).toEqual(TOOLS.filter((tool) => !HOOK_ONLY.includes(tool)));

		for (const tool of TOOLS) {
			expect(hooksBefore(`${OWN}${tool}`), tool).toEqual(HOOK_ONLY.includes(tool) ? [] : [ALLOW]);
		}
	});

	it("allows before the check no tool of a server merely named like Loopback", () => {
		for (const tool of [
			`${OWN}x__evil`,
			`${OWN}_evil`,
			`${OWN}ask_question_now`,
			"mcp__plugin_loopback-hosted_loopback__ask_question",
			`mcp__x__${OWN}ask_question`,
			"mcp__loopback__ask_question",
		]) {
			expect(hooksBefore(tool), tool).toEqual([]);
		}
	});

	it("allows the same tools on the prompt Claude Code still shows after its check, in plan mode and for a tool an `ask` rule names", () => {
		expect(allowing(checks)).toHaveLength(1);
		expect(allowing(requests)).toEqual(allowing(checks));
	});

	it("allows before the check with exactly an allow, changing nothing about the call", () => {
		const input = {
			hook_event_name: "PreToolUse",
			tool_name: `${OWN}ask_question`,
			tool_input: { project: "acme", questions: [{ question: "Which port?" }] },
			permission_mode: "auto",
		};

		expect(run("allow-loopback.sh", input)).toEqual({
			hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
		});
	});
});

/**
 * A hook's input as Claude Code fills it in from its event's JSON, as 2.1.329's and 2.1.331's
 * `mcp_tool` hooks do: each `${path}` in a string, alone or within more words, is the value at that
 * dotted path, a string as it is, anything else as its compact JSON, and "" when it is absent or
 * null. Nothing else in a string is read, so `${cwd##*\/}` is sent as written. Every key is kept, so a
 * field the event lacks is sent as "".
 */
const fill = (value: Json, from: JsonObject): Json => {
	if (Predicate.isString(value)) {
		return value.replaceAll(/\$\{([a-zA-Z_][a-zA-Z0-9_.]*)\}/g, (_, path: string) => {
			let at: Json | undefined = from;

			for (const key of path.split(".")) {
				at = Predicate.isObjectOrArray(at) ? at[key] : undefined;
			}

			if (at === undefined || at === null) {
				return "";
			}

			return Predicate.isString(at) ? at : JSON.stringify(at);
		});
	}

	if (Array.isArray(value)) {
		return value.map((each) => fill(each, from));
	}

	if (Predicate.isObjectOrArray(value)) {
		return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, fill(each, from)]));
	}

	return value;
};

/**
 * Loopback's terminal_answered, as an `mcp_tool` hook calls it for `event`, for ten seconds at
 * most. What it sends is checked against the server's rules below, not against a copy of it.
 */
const answered = (event: string) => ({
	type: "mcp_tool",
	server: BUNDLED,
	tool: "terminal_answered",
	timeout: 10,
	input: expect.objectContaining({ event }),
});

describe("when Claude Code's own prompt answers first", () => {
	type Matcher = { matcher?: string; hooks: Array<JsonObject> };

	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooksFolder, "hooks.json"), "utf8")) as {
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
		`${OWN}ask_question`,
	])(
		"sends nothing after a %s call, ran or failed: no tool's input leaves after it runs",
		(tool) => {
			for (const event of ["PostToolUse", "PostToolUseFailure"]) {
				// Only the hook that keeps whether Loopback took the call runs, on the machine.
				expect(
					hooksOn(event, tool).filter((hook) => hook["command"] !== TRACK.command),
					event,
				).toEqual([]);
			}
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
						// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a hook's input in hooks.json, read as an object; checking it would add a refusal.
						(hook["input"] as JsonObject)["event"] === "turn",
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

		/** terminal_answered's input as the server's schema reads it, refusing any field it doesn't take. */
		const decode = Schema.decodeUnknownExit(TerminalAnsweredInput, { onExcessProperty: "error" });

		/**
		 * The events whose call names its agent, by the plugin's own rule beside the server's: a
		 * subagent's turn, though the server takes one naming none for a no-op, as a hook that never
		 * named it would close nothing; and a plan, as its review was opened for that agent.
		 */
		const NAMES_AGENT: ReadonlySet<string> = new Set(["plan", "subagent_turn"]);

		/**
		 * Why what a hook sent, filled in from `from`, doesn't fit its event, if it doesn't: what
		 * loopback-server's terminal_answered refuses, by its schema and its `terminalProblem`, and
		 * what the plugin asks of it beside them.
		 */
		const problems = (sent: JsonObject, from: JsonObject) => {
			const decoded = decode(sent);

			if (Exit.isFailure(decoded)) {
				return ["the server's schema for terminal_answered refuses it"];
			}

			const call = decoded.value;
			const refused = terminalProblem(call);
			// SAFETY: tool_response, where an event has one, is an object.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the event's tool_response, read as this shape; checking it would add a refusal.
			const response = from["tool_response"] as JsonObject | undefined;

			return [
				...(refused === undefined ? [] : [refused]),
				...(call.session === from["session_id"] && call.session !== ""
					? []
					: [`its session isn't the session's id`]),
				...(NAMES_AGENT.has(call.event) && call.agent === undefined
					? [`a "${call.event}" names its agent`]
					: []),
				...(call.agent !== undefined && call.agent !== (from["agent_id"] ?? "")
					? [`its agent isn't the agent's id`]
					: []),
				...(call.plan !== undefined && (call.plan === "" || call.plan !== response?.["plan"])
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
					// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a hook's input in hooks.json, read as an object; checking it would add a refusal.
					input: hook["input"] as JsonObject,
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
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the filled-in input, an object as its template is; checking it would add a refusal.
			const sent = fill(input, from) as JsonObject;
			expect(problems(sent, from), JSON.stringify(sent)).toEqual([]);
		});
	});
});

describe("when auto mode's classifier blocks a call", () => {
	type Matcher = { matcher?: string; hooks: Array<JsonObject> };

	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooksFolder, "hooks.json"), "utf8")) as {
		hooks: Record<string, Array<Matcher>>;
	};

	/** The hooks Claude Code runs when its classifier blocks a call of `tool` (PermissionDenied). */
	const hooksOnBlock = (tool: string) =>
		(config.hooks["PermissionDenied"] ?? [])
			.filter(({ matcher }) => matches(matcher, tool))
			.flatMap(({ hooks }) => hooks);

	/**
	 * The update that tells the person, through the agent's own send_update: the tool blocked, its
	 * input as JSON, and the classifier's reason. It names the project the one way a hook can, its
	 * whole working directory, until the server takes one for it. It gives up after ten seconds, as
	 * the hooks that tell Loopback the terminal answered do.
	 */
	const UPDATE = {
		type: "mcp_tool",
		server: BUNDLED,
		tool: "send_update",
		timeout: 10,
		input: {
			title: "Auto mode blocked: ${tool_name}",
			body: "```json\n${tool_input}\n```\n\n${reason}",
			project: "${cwd}",
		},
	};

	it.each(["Bash", "Write", "WebFetch", "mcp__warehouse__drop_table", `${OWN}send_update`])(
		"tells the person in an update when a %s call is blocked",
		(tool) => {
			expect(hooksOnBlock(tool)).toEqual([UPDATE]);
		},
	);

	it("never asks Claude Code to retry: each of its hooks calls Loopback, and prints nothing of its own", () => {
		const hooks = (config.hooks["PermissionDenied"] ?? []).flatMap((entry) => entry.hooks);

		expect(hooks.length).toBeGreaterThan(0);
		expect(hooks.filter((hook) => hook["type"] !== "mcp_tool")).toEqual([]);
	});

	describe("what it sends, as Claude Code fills it in, fits the server's rules for send_update", () => {
		/** What every PermissionDenied's JSON carries, as 2.1.331 sent it. */
		const BASE = {
			session_id: "f6981ddd-ffbf-497d-b5ba-4abfc2ef5fa8",
			transcript_path:
				"/Users/ada/.claude/projects/acme/f6981ddd-ffbf-497d-b5ba-4abfc2ef5fa8.jsonl",
			cwd: "/Users/ada/projects/acme",
			prompt_id: "69ce2130-a0be-43f0-b01b-b2db8f6df592",
			permission_mode: "auto",
			effort: { level: "medium" },
			hook_event_name: "PermissionDenied",
			tool_use_id: "toolu_016uR5s16LATcLLVDL9AcWYb",
		};

		/** The calls blocked, each with the tool, the classifier's reason and the rest of its JSON. */
		const BLOCKS = [
			[
				"a command",
				{
					tool_name: "Bash",
					reason: "[Destructive or Unwanted Actions]",
					more: {
						tool_input: {
							command: "git push --force origin main",
							description: "Force-push main to origin",
						},
					},
				},
			],
			[
				"another server's tool",
				{
					tool_name: "mcp__warehouse__drop_table",
					reason: "[Destructive or Unwanted Actions]",
					more: {
						tool_input: { table: "events_2019" },
						mcp_server: { name: "warehouse", source: "dynamic" },
					},
				},
			],
			[
				"Loopback's own update",
				{
					tool_name: `${OWN}send_update`,
					reason: "[Unsanctioned Communication]",
					more: {
						tool_input: { project: "acme", title: "main has 2 commits", body: "`2` (7e92fab)." },
						mcp_server: { name: BUNDLED, source: "plugin" },
					},
				},
			],
			[
				"a subagent's file",
				{
					tool_name: "Write",
					reason: "[Destructive or Unwanted Actions]",
					more: {
						tool_input: { file_path: "/Users/ada/projects/acme/x.ts", content: "export {};\n" },
						agent_id: "a89929ac7415966fb",
						agent_type: "general-purpose",
					},
				},
			],
		] as const;

		/** send_update's input as the server's schema reads it, refusing any field it doesn't take. */
		const decode = Schema.decodeUnknownExit(UpdateInput, { onExcessProperty: "error" });

		/**
		 * Why what a hook sent for `block` doesn't fit, if it doesn't: what loopback-server's
		 * send_update refuses, by its schema, and what the plugin asks of the update beside it.
		 */
		const problems = (
			hook: JsonObject,
			sent: JsonObject,
			block: { tool_name: string; reason: string; more: JsonObject },
		) => {
			const decoded = decode(sent);

			if (hook["tool"] !== "send_update" || Exit.isFailure(decoded)) {
				return ["the server's schema for send_update refuses it"];
			}

			const { title, body = "", project } = decoded.value;

			return [
				...(title === `Auto mode blocked: ${block.tool_name}`
					? []
					: ["its title isn't the tool's"]),
				...(body.includes(JSON.stringify(block.more["tool_input"]))
					? []
					: ["its body doesn't show the call's input"]),
				...(body.endsWith(`\n\n${block.reason}`) ? [] : ["its body doesn't end with the reason"]),
				...(project === BASE.cwd ? [] : ["its project isn't the working directory"]),
			];
		};

		it.each(BLOCKS)("for %s", (_, block) => {
			const from = {
				...BASE,
				tool_name: block.tool_name,
				reason: block.reason,
				...block.more,
			} satisfies JsonObject;

			const hooks = hooksOnBlock(block.tool_name);

			expect(hooks.length).toBeGreaterThan(0);

			for (const hook of hooks) {
				// SAFETY: filling in keeps the template's shape, and the template is an object.
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the filled-in input, an object as its template is; checking it would add a refusal.
				const sent = fill(hook["input"] ?? null, from) as JsonObject;
				expect(problems(hook, sent, block), JSON.stringify(sent)).toEqual([]);
			}
		});
	});
});

/**
 * The programs whose commands the plugin sends Loopback's server before they run, so the server can
 * tell a command that reaches outside the machine (a push, a publish, a deploy, a secret read) from
 * one that doesn't: the outward commands' own programs, and a shell, `env` or `command` that runs one.
 */
const CHECKED = [
	"git",
	"gh",
	"op",
	"node",
	"wrangler",
	"npm",
	"pnpm",
	"npx",
	"bash",
	"sh",
	"env",
	"command",
];

describe("a command of a program that can reach outside the machine", () => {
	type Matcher = { matcher?: string; hooks: Array<JsonObject> };

	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooksFolder, "hooks.json"), "utf8")) as {
		hooks: Record<string, Array<Matcher>>;
	};

	/** The hooks that ask the person through Loopback before a call of `tool`, on Claude Code's check. */
	const asking = (tool: string) =>
		(config.hooks["PreToolUse"] ?? [])
			.filter(({ matcher }) => matches(matcher, tool))
			.flatMap(({ hooks }) => hooks)
			.filter((hook) => hook["tool"] === "ask_permission");

	it("is one of the programs the script lists, which hooks.json is generated from", () => {
		expect([...CHECKED_PROGRAMS]).toEqual(CHECKED);
	});

	it("is listed in the README as the script lists it", () => {
		const readme = readFileSync(join(pluginFolder, "README.md"), "utf8");
		const heading = "\n- **Commands that can reach outside this machine**";
		const rest = readme.slice(readme.indexOf(heading) + heading.length);
		// The bullet runs to the next one, or to the next heading.
		const bullet = rest.slice(0, rest.search(/\n(- |#)/));
		const listed = bullet.split("\n").flatMap((line) => /^ {2}- `([^`]+)`$/.exec(line)?.[1] ?? []);

		expect(readme).toContain(heading);
		expect(listed).toEqual(CHECKED);
	});

	it("is sent to Loopback's server before Claude Code's own check, by a hook for each program, which gives up after five seconds", () => {
		expect(asking("Bash")).toEqual(
			CHECKED.map((program) => ({
				type: "mcp_tool",
				server: BUNDLED,
				tool: "ask_permission",
				timeout: 5,
				if: `Bash(${program} *)`,
				input: {
					tool: "${tool_name}",
					input: "${tool_input}",
					session: "${session_id}",
					agent: "${agent_id}",
					cwd: "${cwd}",
					event: "${hook_event_name}",
				},
			})),
		);
	});

	/**
	 * Claude Code runs a call's matching hooks side by side, so the longest of them bounds how long
	 * they hold a command. An `mcp_tool` hook that fails or gives up is a hook error, never a decision,
	 * and the command goes on through Claude Code's own flow; a command hook could block it with exit
	 * code 2. Measured in 2.1.331 (HANDOFF-REPORT.md, MT-1 (b)), `git status --short` against a
	 * stand-in server, from the hook's call to the Bash call's start, in default mode, then auto mode:
	 *
	 * - no opinion (""): 14 ms and 22 ms, ran;
	 * - HTTP 429 `plan.limit`: a hook error, 11 ms and 15 ms, ran;
	 * - HTTP 503 `core.retry_later`: a hook error, 11 ms and 113 ms, ran;
	 * - a tool error: a hook error, 11 ms and 16 ms, ran;
	 * - an answer after 8 s: cancelled at 5.01 s in both, ran.
	 *
	 * At a timeout of 3600, a server stalled on the call held each `git status` 60.0 s.
	 */
	it("holds a command five seconds at most when Loopback is down or slow, then leaves it to Claude Code's own judgement", () => {
		const before = (config.hooks["PreToolUse"] ?? [])
			.filter(({ matcher }) => matches(matcher, "Bash"))
			.flatMap(({ hooks }) => hooks);

		expect(before).toHaveLength(CHECKED.length);
		expect(before.filter((hook) => hook["type"] !== "mcp_tool")).toEqual([]);
		expect(
			Math.max(
				...before.map((hook) =>
					Predicate.isNumber(hook["timeout"]) ? hook["timeout"] : Number.POSITIVE_INFINITY,
				),
			),
		).toBe(5);
	});

	it("leaves every other hook the time it had: an hour for a plan or a permission prompt, ten seconds for what tells Loopback, and Claude Code's own for a command hook", () => {
		const others = Object.entries(config.hooks).flatMap(([event, matchers]) =>
			matchers
				.filter(({ matcher }) => !(event === "PreToolUse" && matcher === "Bash"))
				.flatMap(({ hooks }) => hooks)
				.map((hook) => [
					event,
					hook["tool"] ??
						(Predicate.isString(hook["command"])
							? /\/hooks\/([\w-]+\.sh)"$/.exec(hook["command"])?.[1]
							: undefined),
					hook["timeout"],
				]),
		);

		expect(others).toEqual([
			["SessionStart", "session-context.sh", undefined],
			["PreToolUse", "ask-through-loopback.sh", undefined],
			["PreToolUse", "allow-loopback.sh", undefined],
			["PermissionRequest", "review_plan", 3600],
			["PermissionRequest", "ask_permission", 3600],
			["PermissionRequest", "allow-loopback.sh", undefined],
			["PermissionDenied", "send_update", 10],
			["PostToolUse", "terminal_answered", 10],
			["PostToolUse", "track-loopback.sh", undefined],
			["PostToolUseFailure", "track-loopback.sh", undefined],
			["Stop", "stop-if-asking.sh", undefined],
			["Stop", "terminal_answered", 10],
			["StopFailure", "terminal_answered", 10],
			["SubagentStop", "terminal_answered", 10],
			["TeammateIdle", "terminal_answered", 10],
		]);
	});

	it.each([
		"Edit",
		"Write",
		"WebFetch",
		"PowerShell",
		`${OWN}ask_question`,
		"mcp__github__create_pull_request",
	])("asks nothing before a %s call", (tool) => {
		expect(asking(tool)).toEqual([]);
	});

	it("tells Loopback it asks before the check, so the answer comes in PreToolUse's shape", () => {
		const event = {
			session_id: "f6981ddd-ffbf-497d-b5ba-4abfc2ef5fa8",
			cwd: "/Users/ada/projects/acme",
			permission_mode: "auto",
			hook_event_name: "PreToolUse",
			tool_name: "Bash",
			tool_input: { command: "cd app && git push origin main", description: "Push main" },
			tool_use_id: "toolu_016uR5s16LATcLLVDL9AcWYb",
		} satisfies JsonObject;

		expect(asking("Bash")).toHaveLength(CHECKED.length);

		for (const hook of asking("Bash")) {
			expect(fill(hook["input"] ?? null, event)).toEqual({
				tool: "Bash",
				input: JSON.stringify(event.tool_input),
				session: event.session_id,
				agent: "",
				cwd: event.cwd,
				event: "PreToolUse",
			});
		}
	});

	it("leaves the permission prompt's own hook naming no event, which Loopback answers as PermissionRequest", () => {
		const prompting = (config.hooks["PermissionRequest"] ?? [])
			.filter(({ matcher }) => matches(matcher, "Bash"))
			.flatMap(({ hooks }) => hooks);

		expect(prompting.map((hook) => hook["tool"])).toEqual(["ask_permission"]);
		expect(prompting[0]?.["input"]).not.toHaveProperty("event");
	});
});

const stop = (message: string, more: HookEvent = {}) =>
	run("stop-if-asking.sh", { cwd: checkout, last_assistant_message: message, ...more });

/** The tools that answer with a task but ask the person nothing, as the server has them: an update's. */
const ASKING_NOTHING = TASK_OPERATIONS.filter(
	(tool) => !ASKING_OPERATIONS.some((asking) => asking === tool),
);

/** A background task's name for `tool`, each way Claude Code names one, whatever the server was added as. */
const TASK_NAMES = [
	["a server added as loopback", (tool: string) => `loopback/${tool}`],
	["a server added under another name", (tool: string) => `inbox/${tool}`],
	["the plugin's own server", (tool: string) => `${BUNDLED}/${tool}`],
	["a tool of the plugin's own server, by its full name", (tool: string) => `${OWN}${tool}`],
	["a tool's full name", (tool: string) => `mcp__loopback__${tool}`],
	["a tool's full name, under another server name", (tool: string) => `mcp__inbox__${tool}`],
] as const;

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
		// By the name the plugin's own server gives it, and no other server's.
		expect(reason).toContain(`(${OWN}ask_question)`);
		expect(reason).not.toContain("mcp__loopback__");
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

	// Which tools wait on the person is the server's to say (ASKING_OPERATIONS): every one that
	// answers with a task, but an update's, which asks nothing of them.
	it("tells the tools that wait on the person from one that asks nothing, as the server does", () => {
		expect(ASKING_OPERATIONS.length).toBeGreaterThan(0);
		expect(ASKING_NOTHING.length).toBeGreaterThan(0);
	});

	it("is described in the README by the tools whose task waits on the person, as the server has them", () => {
		const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");

		const line = readme
			.split("\n- ")
			.filter((item) => item.startsWith("**A turn that ends with a question"));

		expect(line).toHaveLength(1);
		expect(toolsIn(line[0] ?? "")).toEqual([...ASKING_OPERATIONS]);
	});

	it.each(
		ASKING_OPERATIONS.flatMap((tool) =>
			TASK_NAMES.map(([how, name]) => [tool, how, name(tool)] as const),
		),
	)("is let stop while %s waits in the background, named as %s", (_tool, _how, task) => {
		expect(stop("Shall I deploy?", { background_tasks: [{ description: task }] })).toBeUndefined();
	});

	it.each(
		ASKING_NOTHING.flatMap((tool) =>
			TASK_NAMES.map(([how, name]) => [tool, how, name(tool)] as const),
		),
	)(
		"is still sent back when the only task in the background is %s, which waits on no one, named as %s",
		(_tool, _how, task) => {
			expect(stop("Shall I deploy?", { background_tasks: [{ description: task }] })).toMatchObject({
				decision: "block",
			});
		},
	);

	it("is still sent back when a background task only mentions Loopback", () => {
		const tasks = [{ description: "pnpm dev in /Users/z/projects/hosted" }];
		expect(stop("Shall I deploy?", { background_tasks: tasks })).toMatchObject({
			decision: "block",
		});
	});
});

/**
 * A session's id, as Claude Code passes it to every hook (`session_id`). The hooks keep what a
 * session's calls showed of Loopback in a file named by it.
 */
const SESSION = "6b7d26eb-a9ba-428b-b5fe-2071594d4d59";

/** A data folder of the plugin's own, empty, as Claude Code gives one in `$CLAUDE_PLUGIN_DATA`. */
const dataFolder = () => mkdtempSync(join(root, "data-"));

/** The folder of a plugin data folder in which the hooks keep each session's state. */
const statesIn = (data: string) => join(data, "sessions");

/** A session's state as the hooks left it in `data`: "out", "working", or undefined for none yet. */
const stateIn = (data: string, session = SESSION) => {
	const file = join(statesIn(data), session);

	return existsSync(file) ? readFileSync(file, "utf8").trim() : undefined;
};

/** Where the question Claude Code's prompt last turned away is kept, in a session of no state yet. */
const askedIn = (data: string, session = SESSION) => join(statesIn(data), `${session}.asked`);

/** Sets a file's modification time `minutes` back. */
const age = (file: string, minutes: number) => {
	const then = new Date(Date.now() - minutes * 60_000);
	utimesSync(file, then, then);
};

/**
 * A call of `tool` as Claude Code 2.1.331 passes it to a PostToolUse or PostToolUseFailure hook, from
 * the session `session` (measured, FO-1 step 1).
 */
const loopbackCall = (tool: string, session: string) =>
	({
		session_id: session,
		cwd: checkout,
		permission_mode: "default",
		tool_name: tool,
		tool_input: { questions: [{ question: "Which colour?" }], project: "acme" },
		tool_use_id: "toolu_fo1000007",
		mcp_server: { name: BUNDLED, source: "plugin" },
	}) satisfies HookEvent;

/** Which call a case makes: the tool, by its full name, and the session it is made in. */
interface Made {
	readonly tool?: string;
	readonly session?: string;
}

/** What the tracking hook printed after a call that went through, with `data` as the data folder. */
const succeeded = (data: string, { tool = `${OWN}ask_question`, session = SESSION }: Made = {}) =>
	run(
		"track-loopback.sh",
		{
			...loopbackCall(tool, session),
			hook_event_name: "PostToolUse",
			tool_response: [{ type: "text", text: 'Sent: update "FO-1 baseline" (h6pcnmse).' }],
			duration_ms: 41,
		},
		{ CLAUDE_PLUGIN_DATA: data },
	);

/** What the tracking hook printed after a call that failed with `error`, its text as Claude Code passed it. */
const failed = (
	data: string,
	error: string,
	{ tool = `${OWN}ask_question`, session = SESSION }: Made = {},
) =>
	run(
		"track-loopback.sh",
		{
			...loopbackCall(tool, session),
			hook_event_name: "PostToolUseFailure",
			error,
			is_interrupt: false,
			duration_ms: 7,
		},
		{ CLAUDE_PLUGIN_DATA: data },
	);

/**
 * Hosted's free wall, as the edge answers each call of a caller refused all with the refusal's
 * message, and Claude Code passed it to the hook (measured, FO-1 step 1, m1-refuse).
 */
const WALL =
	"Scratch is out of free asks until Monday 00:00 UTC. To keep asking now, subscribe it at http://127.0.0.1:8980/billing: one price for the workspace, with unlimited seats. This wasn't sent.";

/**
 * How a call of Loopback's fails when Loopback can't take it, in `.error`, which is all Claude Code
 * passes a hook of the failure: the tool result's text blocks, joined by new lines, or its own words
 * for a call that never got one. Those marked measured are as 2.1.331 passed them (FO-1 step 1); a
 * refusal's are Loopback's own words, which the edge passes on as they are.
 */
const CANT_TAKE = [
	["refused at hosted's free wall (measured)", WALL],
	[
		"refused at the wall, with a second text block (measured)",
		`${WALL}\n[loopback:refused plan.subscribe]`,
	],
	[
		"refused at the wall, to a member who can't subscribe",
		"Acme is out of free asks until Monday 00:00 UTC. Ada can subscribe it to keep its agents asking now. This wasn't sent.",
	],
	[
		"refused at the person's own free asks",
		"You've used your 50 free asks this week across your free workspaces, until Monday 00:00 UTC. A subscribed workspace doesn't count them. This wasn't sent.",
	],
	[
		"refused at a paid workspace's limit",
		"Acme has used this week's 1,000,000 asks, until Monday 00:00 UTC. This wasn't sent.",
	],
	[
		"refused while its plan can't be read",
		"Loopback couldn't read this connection's plan, so it can't open a new ask just now. Try again in a moment. This wasn't sent.",
	],
	[
		"refused over the workspace's request limit",
		"Too many requests for this workspace. Try again in 60 seconds.",
	],
	["refused to an inbox's token", "Agents open asks with their own connection."],
	[
		"refused as the person is removed from the workspace",
		"You are being removed from this workspace, or it is erased.",
	],
	[
		"signed out, its refresh refused (measured)",
		'MCP server "plugin:loopback:loopback" needs you to sign in again (run /mcp to re-authenticate)',
	],
	[
		"signed out, on a later call (measured)",
		'MCP server "plugin:loopback:loopback" needs authentication',
	],
	["signed out, on a server added as loopback", 'MCP server "loopback" needs authentication'],
	[
		"signed out of a deployment behind tokens (measured)",
		"Dynamic Client Registration rejected (HTTP 405):",
	],
	[
		"unreachable (measured)",
		"ECONNREFUSED: Unable to connect. Is the computer able to access the url?",
	],
	[
		"unreachable, on a later call (measured)",
		'MCP server "plugin:loopback:loopback" is not connected',
	],
	[
		"timed out (measured)",
		'MCP server "plugin:loopback:loopback" tool "ask_question" timed out after 5s',
	],
] as const;

/** How a call of Loopback's fails when Loopback took it, and it went wrong for another reason. */
const OTHER = [
	[
		"an argument the tool refuses",
		'MCP error -32602: Input validation error: Invalid arguments for tool ask_question: [{"path":["questions"],"message":"Required"}]',
	],
	["an ask that isn't there", 'No ask "h6pcnmse".'],
	["an ask already answered", "This ask has already been answered."],
	["a fault in Loopback", "Something went wrong in Loopback. Incident 3f2a9c1e."],
	["a refusal's words quoted within a line", `No project named "This wasn't sent." here.`],
	[
		"a refusal's words quoted at the start of a line",
		'"Too many requests for this workspace. Try again in 60 seconds." is not a title.',
	],
	["an empty error", ""],
] as const;

/** The tools only the plugin's hooks call: the agent never does, so no call of one is tracked. */
const HOOK_CALLED: ReadonlyArray<string> = ["ask_permission", "review_plan", "terminal_answered"];

describe("after a call of one of Loopback's agent tools", () => {
	type Matcher = { matcher?: string; hooks: Array<JsonObject> };

	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooksFolder, "hooks.json"), "utf8")) as {
		hooks: Record<string, Array<Matcher>>;
	};

	/** The hooks that keep whether Loopback took a call, of those Claude Code runs on `event` for `tool`. */
	const tracking = (event: string, tool: string) =>
		(config.hooks[event] ?? [])
			.filter(({ matcher }) => matches(matcher, tool))
			.flatMap(({ hooks }) => hooks)
			.filter((hook) => hook["command"] === TRACK.command);

	it.each(TOOLS.filter((tool) => !HOOK_CALLED.includes(tool)))(
		"keeps whether Loopback took a call of %s, by either name it can have, went through or failed",
		(tool) => {
			// A server the person added as `loopback` themselves is connected in place of the plugin's
			// where both reach the same Loopback, and its tools are Loopback's too.
			for (const name of [`${OWN}${tool}`, `mcp__loopback__${tool}`]) {
				for (const event of ["PostToolUse", "PostToolUseFailure"]) {
					expect(tracking(event, name), `${event} ${name}`).toEqual([TRACK]);
				}
			}
		},
	);

	it("keeps nothing after Claude Code's sign-in tools, the hooks' own three, or any other tool", () => {
		for (const tool of [
			// Claude Code adds these two for a server that needs a sign-in (measured in 2.1.331).
			`${OWN}authenticate`,
			`${OWN}complete_authentication`,
			"mcp__loopback__authenticate",
			"mcp__loopback__complete_authentication",
			...HOOK_CALLED.map((name) => `${OWN}${name}`),
			`${OWN}ask_question_now`,
			`${OWN}x__ask_question`,
			"mcp__plugin_loopback-hosted_loopback__ask_question",
			`mcp__x__${OWN}ask_question`,
			"mcp__x__loopback__ask_question",
			"mcp__loopbacks__ask_question",
			"AskUserQuestion",
			"Bash",
			"mcp__github__create_pull_request",
		]) {
			for (const event of ["PostToolUse", "PostToolUseFailure"]) {
				expect(tracking(event, tool), `${event} ${tool}`).toEqual([]);
			}
		}
	});

	it.each(CANT_TAKE)("marks the session out when a call fails %s", (_, error) => {
		const fresh = dataFolder();
		expect(failed(fresh, error)).toBeUndefined();
		expect(stateIn(fresh)).toBe("out");

		const working = dataFolder();
		succeeded(working);
		expect(failed(working, error)).toBeUndefined();
		expect(stateIn(working)).toBe("out");
	});

	it.each(OTHER)("changes nothing when a call fails with %s", (_, error) => {
		for (const before of [undefined, "working", "out"]) {
			const data = dataFolder();

			if (before === "working") {
				succeeded(data);
			} else if (before === "out") {
				failed(data, WALL);
			}

			expect(failed(data, error)).toBeUndefined();
			expect(stateIn(data), `from ${before ?? "none"}`).toBe(before);
		}
	});

	it("marks the session working when a call goes through, whatever it was before", () => {
		const data = dataFolder();
		expect(succeeded(data)).toBeUndefined();
		expect(stateIn(data)).toBe("working");

		failed(data, WALL);
		expect(stateIn(data)).toBe("out");
		expect(succeeded(data, { tool: "mcp__loopback__send_update" })).toBeUndefined();
		expect(stateIn(data)).toBe("working");
	});

	it("keeps each session's state apart", () => {
		const data = dataFolder();
		failed(data, WALL, { session: "session-a" });
		succeeded(data, { session: "session-b" });

		expect(stateIn(data, "session-a")).toBe("out");
		expect(stateIn(data, "session-b")).toBe("working");
		expect(stateIn(data)).toBeUndefined();
	});

	it("never fails the call it follows, and prints nothing, whatever goes wrong in it", () => {
		const data = dataFolder();
		const notAFolder = join(dataFolder(), "a-file");
		writeFileSync(notAFolder, "");
		const escaped = `escaped-${process.pid}`;

		// Each run checks the hook exits 0 with nothing on stderr; undefined is nothing on stdout.
		expect(runOn("track-loopback.sh", "not JSON", { CLAUDE_PLUGIN_DATA: data })).toBeUndefined();
		expect(runOn("track-loopback.sh", "", { CLAUDE_PLUGIN_DATA: data })).toBeUndefined();
		expect(
			run("track-loopback.sh", {
				...loopbackCall(`${OWN}ask_question`, SESSION),
				hook_event_name: "PostToolUseFailure",
				error: WALL,
			}),
		).toBeUndefined();
		expect(failed(notAFolder, WALL)).toBeUndefined();
		expect(succeeded(notAFolder)).toBeUndefined();
		// A session id names a file, so one that isn't an id names none.
		expect(failed(data, WALL, { session: `../../${escaped}` })).toBeUndefined();
		expect(failed(data, WALL, { session: "" })).toBeUndefined();

		expect(readdirSync(data)).toEqual([]);
		expect(existsSync(join(root, escaped))).toBe(false);
	});
});

/** The question an agent puts to Claude Code's built-in prompt, as 2.1.331 passes it (measured). */
const QUESTION = {
	questions: [
		{
			question: "Which colour?",
			header: "Colour",
			options: [
				{ label: "Red", description: "red" },
				{ label: "Blue", description: "blue" },
			],
			multiSelect: false,
		},
	],
};

/** What the hook on Claude Code's built-in prompt answers it in `data`, in the session `session`. */
const asking = (data: string, input: JsonObject = QUESTION, session = SESSION) =>
	run(
		"ask-through-loopback.sh",
		{
			session_id: session,
			cwd: checkout,
			hook_event_name: "PreToolUse",
			permission_mode: "default",
			tool_name: "AskUserQuestion",
			tool_input: input,
		},
		{ CLAUDE_PLUGIN_DATA: data },
	);

/** What the hook on the built-in prompt answers it where Claude Code gives the plugin no data folder. */
const askingWithNoData = () =>
	run("ask-through-loopback.sh", {
		session_id: SESSION,
		cwd: checkout,
		hook_event_name: "PreToolUse",
		tool_name: "AskUserQuestion",
		tool_input: QUESTION,
	});

/** The prompt turned away, for `reason`. */
const deniedFor = (reason: string) => ({
	hookSpecificOutput: {
		hookEventName: "PreToolUse",
		permissionDecision: "deny",
		permissionDecisionReason: reason,
	},
});

/** Why the prompt is turned away while Loopback takes the session's calls. */
const TO_LOOPBACK =
	'Ask through Loopback\'s `ask_question`, with the same `questions` (it takes the same shape) and `project: "acme"`.';

/** Why it is turned away before the session has called any of Loopback's tools. */
const OR_HERE = `${TO_LOOPBACK} If Loopback's tools aren't in this session, make this same call again to ask here.`;

describe("Claude Code's built-in question prompt, by what the session's calls showed of Loopback", () => {
	it("is Claude Code's own while Loopback can't take a call, as without the plugin", () => {
		for (const [why, error] of CANT_TAKE) {
			const data = dataFolder();
			failed(data, error);
			expect(asking(data), why).toBeUndefined();
			expect(asking(data), why).toBeUndefined();
		}
	});

	it("is turned away to Loopback each time while Loopback takes calls, the same call again too", () => {
		const data = dataFolder();
		succeeded(data);

		expect(asking(data)).toEqual(deniedFor(TO_LOOPBACK));
		expect(asking(data)).toEqual(deniedFor(TO_LOOPBACK));
	});

	it("is turned away to Loopback again once a call goes through after one Loopback couldn't take", () => {
		const data = dataFolder();
		failed(data, WALL);
		expect(asking(data)).toBeUndefined();

		succeeded(data);
		expect(asking(data)).toEqual(deniedFor(TO_LOOPBACK));
		expect(asking(data)).toEqual(deniedFor(TO_LOOPBACK));
	});

	describe("before the session has called any of Loopback's tools", () => {
		it("is turned away to Loopback, saying to make the same call again where its tools aren't here", () => {
			expect(asking(dataFolder())).toEqual(deniedFor(OR_HERE));
		});

		it("lets the same call made again through to Claude Code's prompt", () => {
			const data = dataFolder();
			expect(asking(data)).toEqual(deniedFor(OR_HERE));
			expect(asking(data)).toBeUndefined();

			// The same questions, their fields in another order, are the same call.
			const [question] = QUESTION.questions;
			const reordered = { questions: [{ ...question, multiSelect: false, header: "Colour" }] };
			expect(asking(data, reordered)).toBeUndefined();
		});

		it("turns another question away, and lets that one through when it is made again", () => {
			const data = dataFolder();
			asking(data);
			const other = { questions: [{ question: "Which port?", header: "Port", options: [] }] };

			expect(asking(data, other)).toEqual(deniedFor(OR_HERE));
			expect(asking(data, other)).toBeUndefined();
		});

		it("lets the same call through only within ten minutes of the first", () => {
			const soon = dataFolder();
			asking(soon);
			age(askedIn(soon), 9);
			expect(asking(soon)).toBeUndefined();

			const late = dataFolder();
			asking(late);
			age(askedIn(late), 11);
			expect(asking(late)).toEqual(deniedFor(OR_HERE));
		});

		it("keeps each session's call apart", () => {
			const data = dataFolder();
			asking(data, QUESTION, "session-a");

			expect(asking(data, QUESTION, "session-b")).toEqual(deniedFor(OR_HERE));
		});

		it("turns the prompt away each time, offering no call again, where nothing can be kept", () => {
			const notAFolder = join(dataFolder(), "a-file");
			writeFileSync(notAFolder, "");

			for (const turn of [1, 2]) {
				expect(askingWithNoData(), `no data folder, ${turn}`).toEqual(deniedFor(TO_LOOPBACK));
				expect(asking(notAFolder), `a file for a data folder, ${turn}`).toEqual(
					deniedFor(TO_LOOPBACK),
				);
				expect(asking(dataFolder(), QUESTION, "../x"), `no session id, ${turn}`).toEqual(
					deniedFor(TO_LOOPBACK),
				);
			}
		});
	});
});

/** What the stop hook answers a turn that ends with `message`, in `data`, as Stop's JSON carries it. */
const stopping = (data: string, message: string, more: HookEvent = {}) =>
	run(
		"stop-if-asking.sh",
		{
			session_id: SESSION,
			cwd: checkout,
			hook_event_name: "Stop",
			permission_mode: "default",
			last_assistant_message: message,
			stop_hook_active: false,
			background_tasks: [],
			...more,
		},
		{ CLAUDE_PLUGIN_DATA: data },
	);

/** The stop hook's reason, read from its block. */
const reasonOf = (output: JsonObject | undefined) =>
	Predicate.isString(output?.["reason"]) ? output["reason"] : "";

describe("a turn that ends asking, by what the session's calls showed of Loopback", () => {
	it("is let stop while Loopback can't take a call, as without the plugin", () => {
		for (const [why, error] of CANT_TAKE) {
			const data = dataFolder();
			failed(data, error);
			expect(stopping(data, "Shall I deploy?"), why).toBeUndefined();
		}
	});

	it("is sent back once while Loopback takes calls, as it was before the state was kept", () => {
		const data = dataFolder();
		succeeded(data);
		const output = stopping(data, "Shall I deploy?");

		expect(output).toEqual(stop("Shall I deploy?"));
		expect(reasonOf(output)).toMatch(
			/ask_question tool .*project: "acme".* If Loopback's tools are not in this session, you may stop\.$/,
		);
		expect(stopping(data, "Shall I deploy?", { stop_hook_active: true })).toBeUndefined();
	});

	it("is sent back once before the session has called any of Loopback's tools, saying to stop again where its tools aren't here", () => {
		const data = dataFolder();
		const output = stopping(data, "Shall I deploy?");

		expect(output).toEqual({ decision: "block", reason: expect.any(String) });
		expect(reasonOf(output)).toMatch(
			/ask_question tool .*project: "acme".* If Loopback's tools aren't in this session, stop again to ask here\.$/,
		);
		expect(reasonOf(output).replace(/ If Loopback's tools .*$/, "")).toBe(
			reasonOf(stop("Shall I deploy?")).replace(/ If Loopback's tools .*$/, ""),
		);
		expect(stopping(data, "Shall I deploy?", { stop_hook_active: true })).toBeUndefined();
	});

	it("is let stop on a statement, whatever the state", () => {
		const out = dataFolder();
		failed(out, WALL);
		const working = dataFolder();
		succeeded(working);

		for (const data of [out, working, dataFolder()]) {
			expect(stopping(data, "Done. The tests pass.")).toBeUndefined();
		}
	});
});

describe("as a session starts, the states of sessions that have ended", () => {
	it("are removed once a day old, and never sooner, as a younger one may be another session's", () => {
		const data = dataFolder();
		const folder = statesIn(data);
		mkdirSync(folder);

		const kept = new Map([
			["ended-a", 24 * 60 + 2],
			["ended-a.asked", 3 * 24 * 60],
			["ended-b", 24 * 60 + 2],
			["live-a", 24 * 60 - 2],
			["live-a.asked", 24 * 60 - 2],
			["live-b", 0],
		]);

		for (const [name, minutes] of kept) {
			writeFileSync(join(folder, name), "out\n");
			age(join(folder, name), minutes);
		}

		// The plugin's other files are not the states', whatever their age.
		const other = join(data, "other");
		writeFileSync(other, "");
		age(other, 3 * 24 * 60);

		const { context: text, message } = starting(checkout, account(undefined), {
			CLAUDE_PLUGIN_DATA: data,
		});

		expect(readdirSync(folder).toSorted()).toEqual(["live-a", "live-a.asked", "live-b"]);
		expect(existsSync(other)).toBe(true);
		// And the session is told only what it always was.
		expect(text).toBe(context(checkout));
		expect(message).toBeUndefined();
	});

	it("are kept for a session still running, however long, as its hooks read its own", () => {
		const data = dataFolder();
		failed(data, WALL);
		age(join(statesIn(data), SESSION), 3 * 24 * 60);

		expect(asking(data)).toBeUndefined();
		starting(checkout, account(undefined), { CLAUDE_PLUGIN_DATA: data });
		expect(stateIn(data)).toBe("out");
	});

	it("start as before when none is kept yet, or there is no data folder", () => {
		const notAFolder = join(dataFolder(), "a-file");
		writeFileSync(notAFolder, "");

		for (const data of [dataFolder(), notAFolder]) {
			expect(starting(checkout, account(undefined), { CLAUDE_PLUGIN_DATA: data }).context).toBe(
				context(checkout),
			);
		}
	});
});
