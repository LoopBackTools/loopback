import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_VERSIONS } from "@loopbacktools/contract";
import {
	PermissionDeniedInput,
	PermissionInput,
	PlanReviewInput,
} from "@loopbacktools/contract/schema";
import { AGENT_OPERATIONS, HIDDEN_OPERATIONS, HOOK_OPERATIONS } from "@loopbacktools/server/edge";
import { Exit, Predicate, Schema } from "effect";
import {
	agentTools,
	allowMatcher,
	askMatcher,
	SERVER,
	syncMatchers,
	TOOL_PREFIX,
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
	readonly permission_mode?: string;
}

/**
 * What a hook printed, parsed, or `undefined` when it printed nothing and let the event through.
 * `env` is laid over the test's own environment, as Claude Code runs a hook in the session's.
 */
const run = (
	hook: string,
	input: HookEvent,
	env: Readonly<Record<string, string>> = {},
): JsonObject | undefined => {
	const result = spawnSync("bash", [join(hooksFolder, hook)], {
		input: JSON.stringify(input),
		encoding: "utf8",
		env: { ...process.env, ...env },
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

/** An account's own config folder, as `CLAUDE_CONFIG_DIR` names one, holding `config` as its `.claude.json`. */
const account = (config: JsonObject | undefined) => {
	const folder = mkdtempSync(join(root, "account-"));

	if (config !== undefined) {
		writeFileSync(join(folder, ".claude.json"), JSON.stringify(config));
	}

	return folder;
};

/** What the session-start hook prints in `cwd`, for an account whose config folder is `configDir`. */
const starting = (
	cwd: string,
	configDir = account(undefined),
	options: Readonly<Record<string, string>> = {},
) => {
	const output = run(
		"session-context.sh",
		{ cwd, hook_event_name: "SessionStart", source: "startup" },
		{ CLAUDE_CONFIG_DIR: configDir, ...options },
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

/** The project an agent started in `cwd` is told to name in every call. */
const projectFrom = (cwd: string) => /project: "([^"]*)"/.exec(context(cwd))?.[1];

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
				`Claude Code has an MCP server of your own named loopback (${scope} scope), from before the Loopback plugin brought its own. Where both reach the same Loopback, Claude Code connects yours and leaves out the plugin's, plugin:loopback:loopback, and Loopback's hooks then reach nothing: questions, plans and permission prompts stay in the terminal. Remove it with \`claude mcp remove loopback --scope ${scope}\`, then sign in to plugin:loopback:loopback with /mcp.`,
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

	// Claude Code exports each of the plugin's options to its hooks as CLAUDE_PLUGIN_OPTION_<KEY>.
	it.each([
		["true", true],
		["false", false],
	])(
		"sends the person's questions to Loopback only while ask_in_loopback is on (%s)",
		(value, inLoopback) => {
			const text = starting(checkout, account(undefined), {
				CLAUDE_PLUGIN_OPTION_ASK_IN_LOOPBACK: value,
			}).context;

			expect(/not from this terminal/.test(text)).toBe(inLoopback);
			expect(/answers your questions here, in this conversation/.test(text)).toBe(!inLoopback);
			expect(text).toContain('project: "acme"');
			expect(text).toMatch(/isn't connected[^.]*: ask in your reply/);
		},
	);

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

describe("every hook that calls Loopback", () => {
	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(readFileSync(join(hooksFolder, "hooks.json"), "utf8")) as {
		hooks: Record<string, Array<{ hooks: Array<JsonObject> }>>;
		modules: ReadonlyArray<string>;
	};

	it("is beside the mod, the one module Claude Code loads", () => {
		expect(config.modules).toEqual(["./register.ts"]);
	});

	/** The tool each `mcp_tool` hook calls, on every event. */
	const called = Object.values(config.hooks).flatMap((matchers) =>
		matchers
			.flatMap(({ hooks }) => hooks)
			.filter((hook) => hook["type"] === "mcp_tool")
			.map((hook) => JSON.stringify(hook["tool"]).slice(1, -1)),
	);

	it("calls only the server's own tools for hooks, each kept from the model", () => {
		expect(called.toSorted((a, b) => a.localeCompare(b))).toEqual([
			"ask_permission",
			"permission_denied",
			"review_plan",
		]);
		expect(called.filter((tool) => !HIDDEN_OPERATIONS.includes(tool))).toEqual([]);
	});

	it("is on an event that waits for the person, or that a call was blocked: the mod does the rest", () => {
		expect(Object.keys(config.hooks).toSorted()).toEqual([
			"PermissionDenied",
			"PermissionRequest",
			"PreToolUse",
			"SessionStart",
		]);
		expect(
			(config.hooks["PreToolUse"] ?? [])
				.flatMap(({ hooks }) => hooks)
				.map((hook) => hook["command"]),
		).toEqual(['"${CLAUDE_PLUGIN_ROOT}/hooks/allow-loopback.sh"']);
	});

	it("names the version of the plugin's calls, one the server serves", () => {
		const versions = Object.values(config.hooks).flatMap((matchers) =>
			matchers
				.flatMap(({ hooks }) => hooks)
				.filter((hook) => hook["type"] === "mcp_tool")
				.map(({ input }) => (Predicate.isObject(input) ? input["v"] : undefined)),
		);

		expect(versions).toEqual(called.map(() => 1));
		expect(PLUGIN_VERSIONS).toContain(1);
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
	readonly description: string;
	readonly version: string;
	/** The Claude Code builds it takes, as a semver range. */
	readonly engines?: Readonly<Record<string, string>>;
	readonly userConfig: Readonly<
		Record<string, JsonObject & { readonly default?: string | boolean }>
	>;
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
		(_, key: string) => saved[key] ?? String(manifest.userConfig[key]?.default ?? ""),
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
		expect(manifest.userConfig).toMatchObject({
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

	// Each behaviour the person may want without the others has a switch of its own, on until they
	// turn it off: Claude Code shows each in /config and /plugin configure.
	it("lets the person turn off each behaviour that has a switch, each on by default", () => {
		const switches = Object.fromEntries(
			Object.entries(manifest.userConfig).filter(([key]) => key !== "mcp_url"),
		);

		expect(Object.keys(switches).toSorted()).toEqual([
			"ask_in_loopback",
			"auto_mode_blocks_as_prompts",
			"send_back_questions",
		]);

		for (const [key, option] of Object.entries(switches)) {
			expect(option, key).toEqual({
				type: "boolean",
				title: expect.any(String),
				description: expect.any(String),
				default: true,
			});
		}
	});

	// A hooks module naming an event a build doesn't know is refused whole (2.1.332's types, `On`), and the
	// mod hooks tool.judge, which 2.1.326 brought: so the plugin asks for that build or later, which
	// Claude Code honours from 2.1.323, and says so.
	it("asks for the Claude Code its mod's events need, and says so", () => {
		const changelog = readFileSync(join(pluginFolder, "..", "..", "CHANGELOG.md"), "utf8");
		const readme = readFileSync(join(pluginFolder, "README.md"), "utf8");

		expect(manifest.engines).toEqual({ "claude-code": ">=2.1.326" });
		expect(readme).toContain("(2.1.326 or later)");
		expect(changelog).toContain("The plugin needs Claude Code 2.1.326 or later");
		expect(manifest.description).not.toContain("auto mode blocks comes as an update");
	});

	it("tells the person what it brings in a few lines, and that each switch turns its behaviour off", () => {
		expect(manifest.description.split(/\s+/).length).toBeLessThanOrEqual(90);

		for (const option of Object.keys(manifest.userConfig).filter((key) => key !== "mcp_url")) {
			expect(manifest.description, option).toContain(option);
		}
	});

	it("comes with plugin 0.8.4, the version the CHANGELOG gives", () => {
		const changelog = readFileSync(join(pluginFolder, "..", "..", "CHANGELOG.md"), "utf8");

		expect(manifest.version).toBe("0.8.4");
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

	/** The tools only the plugin calls: the agent never calls them, so none is allowed unasked. */
	const HOOK_ONLY: ReadonlyArray<string> = HOOK_OPERATIONS;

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
					v: 1,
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
					v: 1,
					tool: "${tool_name}",
					input: "${tool_input}",
					session: "${session_id}",
					agent: "${agent_id}",
					cwd: "${cwd}",
				},
			},
		]);
	});

	it("leaves a question of Claude Code's own to the mod", () => {
		expect(hooksFor("AskUserQuestion")).toEqual([]);
		expect(hooksBefore("AskUserQuestion")).toEqual([]);
	});

	it.each([
		["ExitPlanMode", "review_plan", PlanReviewInput],
		["Bash", "ask_permission", PermissionInput],
	] as const)(
		"sends for %s what the server's schema for %s takes, as Claude Code fills it in",
		(tool, operation, schema) => {
			const decode = Schema.decodeUnknownExit(schema, { onExcessProperty: "error" });

			for (const agent of [{}, { agent_id: "a89929ac7415966fb" }]) {
				const sent = fill(hooksFor(tool)[0]?.["input"] ?? null, {
					session_id: "4e67e9aa-2f9c-4756-bf7a-65d45b36923e",
					cwd: "/Users/ada/projects/acme",
					hook_event_name: "PermissionRequest",
					tool_name: tool,
					tool_input: { plan: "# Plan", planFilePath: "/Users/ada/.claude/plans/a.md" },
					...agent,
				});

				expect(hooksFor(tool)[0]?.["tool"]).toBe(operation);
				expect(Exit.isSuccess(decode(sent)), JSON.stringify(sent)).toBe(true);
			}
		},
	);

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

	it("allows no tool of a server merely named like Loopback, nor the plugin's own four", () => {
		for (const tool of [
			`${OWN}x__evil`,
			`${OWN}_evil`,
			...HOOK_ONLY.map((hook) => `${OWN}${hook}`),
			"mcp__loopback__ask_question",
		]) {
			expect(hooksFor(tool).map((hook) => hook["tool"])).toEqual(["ask_permission"]);
		}
	});

	it("names exactly the agent tools in its matchers, as the generating script prints them", () => {
		expect(requests.map(({ matcher }) => matcher)).toEqual(
			expect.arrayContaining([askMatcher(), allowMatcher()]),
		);
		expect(checks.map(({ matcher }) => matcher)).toContain(allowMatcher());

		expect(agentTools()).toEqual(TOOLS.filter((tool) => !HOOK_ONLY.includes(tool)));
		expect(agentTools()).toContain("ask_question");
		expect(HOOK_ONLY.every((tool) => TOOLS.includes(tool))).toBe(true);
	});

	it("is what the script writes: a re-vendored server that adds or drops a tool fails here until `pnpm hooks:sync` is run", () => {
		const onDisk = readFileSync(join(hooksFolder, "hooks.json"), "utf8");
		expect(JSON.parse(syncMatchers(onDisk))).toEqual(JSON.parse(onDisk));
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

	it.each(["default", "acceptEdits", "auto", "bypassPermissions"])(
		"leaves a prompt in %s mode to the person, as only their own `ask` rule asks for one there",
		(mode) => {
			const input = {
				hook_event_name: "PermissionRequest",
				tool_name: `${OWN}send_update`,
				tool_input: { project: "acme", title: "Done" },
				permission_mode: mode,
			};

			expect(run("allow-loopback.sh", input)).toBeUndefined();
		},
	);

	it("still lets a Loopback tool run unasked in default mode, before Claude Code's own check", () => {
		const input = {
			hook_event_name: "PreToolUse",
			tool_name: `${OWN}send_update`,
			tool_input: { project: "acme", title: "Done" },
			permission_mode: "default",
		};

		expect(run("allow-loopback.sh", input)).toEqual({
			hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
		});
		expect(hooksBefore(`${OWN}send_update`)).toEqual([ALLOW]);
	});

	it("allows each of Loopback's agent tools before Claude Code's own check, so auto mode's classifier never judges one, and none of the plugin's own five", () => {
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

	it("allows the same tools on the prompt plan mode still shows after Claude Code's own check", () => {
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

	it.each(["Bash", "Write", "WebFetch", "mcp__warehouse__drop_table", `${OWN}send_update`])(
		"tells Loopback when a %s call is blocked, for ten seconds at most",
		(tool) => {
			expect(hooksOnBlock(tool)).toEqual([
				{
					type: "mcp_tool",
					server: BUNDLED,
					tool: "permission_denied",
					timeout: 10,
					input: {
						v: 1,
						tool: "${tool_name}",
						input: "${tool_input}",
						session: "${session_id}",
						agent: "${agent_id}",
						cwd: "${cwd}",
						reason: "${reason}",
					},
				},
			]);
		},
	);

	it("never asks Claude Code to retry: each of its hooks calls Loopback, and prints nothing of its own", () => {
		const hooks = (config.hooks["PermissionDenied"] ?? []).flatMap((entry) => entry.hooks);

		expect(hooks.length).toBeGreaterThan(0);
		expect(hooks.filter((hook) => hook["type"] !== "mcp_tool")).toEqual([]);
	});

	it.each([
		[
			"a command",
			{
				tool_name: "Bash",
				tool_input: { command: "git push --force origin main", description: "Force-push main" },
				reason: "[Destructive or Unwanted Actions]",
			},
		],
		[
			"another server's tool",
			{
				tool_name: "mcp__warehouse__drop_table",
				tool_input: { table: "events_2019" },
				mcp_server: { name: "warehouse", source: "dynamic" },
				reason: "[Destructive or Unwanted Actions]",
			},
		],
		[
			"a subagent's file, with no reason given",
			{
				tool_name: "Write",
				tool_input: { file_path: "/Users/ada/projects/acme/x.ts", content: "export {};\n" },
				agent_id: "a89929ac7415966fb",
				agent_type: "general-purpose",
				reason: "",
			},
		],
	] satisfies ReadonlyArray<readonly [string, JsonObject]>)(
		"sends for %s what the server's schema takes, as Claude Code fills it in",
		(_, block) => {
			const decode = Schema.decodeUnknownExit(PermissionDeniedInput, { onExcessProperty: "error" });

			const sent = fill(hooksOnBlock("Bash")[0]?.["input"] ?? null, {
				session_id: "f6981ddd-ffbf-497d-b5ba-4abfc2ef5fa8",
				transcript_path: "/Users/ada/.claude/projects/acme/f6981ddd.jsonl",
				cwd: "/Users/ada/projects/acme",
				permission_mode: "auto",
				hook_event_name: "PermissionDenied",
				tool_use_id: "toolu_016uR5s16LATcLLVDL9AcWYb",
				...block,
			});

			const read = decode(sent);

			expect(Exit.isSuccess(read) ? read.value : read).toMatchObject({
				tool: block["tool_name"],
				input: JSON.stringify(block["tool_input"]),
				reason: block["reason"],
			});
		},
	);
});
