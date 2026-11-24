/**
 * What hooks.json says of Loopback's server and its tools, generated: the server every `mcp_tool`
 * hook calls, which is the one the plugin brings, the hooks that send the server a command that may
 * reach outside the machine, one for each of `CHECKED_PROGRAMS`, and the matchers that name its
 * tools, from the server the plugin is tested against: its agent operations, less the tools that only
 * the plugin's own hooks call. allow-loopback.sh allows them before Claude Code's own check and on
 * the prompt it still shows, from the one list; ask_permission asks for every other tool; and
 * track-loopback.sh keeps, after each call of one, whether Loopback took it. Run after a re-vendor of
 * the server:
 *
 *     pnpm hooks:sync
 *
 * test/hooks.test.ts fails while hooks.json differs from what this prints.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_OPERATIONS, TASK_OPERATIONS } from "@loopbacktools/server/edge";

interface Entry {
	matcher: string;
	hooks: ReadonlyArray<{ type: string; server?: string; tool?: string; command?: string }>;
}

/**
 * The server the plugin brings, `loopback` in its .mcp.json, by the name Claude Code registers a
 * plugin's server under, `plugin:<plugin>:<server>` (2.1.331, measured). An `mcp_tool` hook names it
 * so: by its bare name it reaches nothing ("MCP server 'loopback' not connected").
 */
export const SERVER = "plugin:loopback:loopback";

/** The start of the names Claude Code gives its tools: `mcp__plugin_<plugin>_<server>__`. */
export const TOOL_PREFIX = "mcp__plugin_loopback_loopback__";

/**
 * The start of the names of the tools of a server the person added as `loopback` themselves, before
 * the plugin brought its own: `mcp__<server>__`. Where both reach the same Loopback, Claude Code
 * connects theirs in place of the plugin's (session-context.sh), and the agent calls Loopback by these.
 */
export const ADDED_TOOL_PREFIX = "mcp__loopback__";

/**
 * The programs whose commands the plugin sends Loopback's server before they run (PreToolUse): the
 * programs of the commands that reach outside the machine (a push, a secret read, a deploy, a
 * publish, a pull request or a release), and a shell, `env` or `command` that runs one. The server
 * holds the list of those commands, reads each command line as a shell would, and asks the person
 * only about one on it. Any other command it answers with no opinion, and keeps nothing of. Each
 * program is a hook's `if`, as `Bash(git *)`, which names only the program, so Claude Code doesn't run
 * the hook on every line that holds `$()`, as a rule naming more than a program would.
 */
export const CHECKED_PROGRAMS = [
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
] as const;

/**
 * The hook that sends a command of `program` to Loopback's server through ask_permission before it
 * runs. It names its event, so Loopback answers in PreToolUse's shape, and at once: no opinion for a
 * command that stays on the machine. One that doesn't it puts to the person, and denies until they
 * decide, naming the ask, so the agent waits for them with read_ask and makes the same call again,
 * which takes their decision: allow, deny with their words or, with none, ask, which falls to the
 * terminal's own prompt and never to auto mode's classifier. So the hook gives up after five seconds,
 * and a server that is down or slow costs a command no more than that: a hook that fails or gives up
 * leaves it to Claude Code's own judgement, as without the plugin.
 */
export const askBefore = (program: string) => ({
	type: "mcp_tool",
	server: SERVER,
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
});

interface Config {
	hooks: Record<string, Array<Entry>>;
}

const parse = (text: string): Config => {
	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	return JSON.parse(text) as Config;
};

/**
 * The tools only the plugin's hooks call: every tool an `mcp_tool` hook of hooks.json names, but an
 * agent's own ask, as the server lists those (`TASK_OPERATIONS`). The agent never calls them, so
 * nothing allows them unasked. A hook may also send what an agent would, as PermissionDenied's sends
 * an update with `send_update`, which stays the agent's. Read from the file, so a tool the server
 * renames is renamed in one place.
 */
export const hookOnlyTools = (text: string): ReadonlyArray<string> =>
	Array.from(
		new Set(
			Object.values(parse(text).hooks)
				.flat()
				.flatMap((entry) => entry.hooks)
				.flatMap((hook) =>
					hook.type === "mcp_tool" &&
					hook.tool !== undefined &&
					!TASK_OPERATIONS.some((operation) => operation === hook.tool)
						? [hook.tool]
						: [],
				),
		),
	);

/** The tools an agent calls, which hooks.json allows at once. */
export const agentTools = (text: string): ReadonlyArray<string> => {
	const hookOnly = hookOnlyTools(text);

	return Object.keys(AGENT_OPERATIONS).filter((tool) => !hookOnly.includes(tool));
};

/** The tools' full names, as Claude Code names the plugin's own server's tools, anchored at the end. */
const own = (text: string) => `${TOOL_PREFIX}(${agentTools(text).join("|")})$`;

/**
 * Matches exactly Loopback's agent tools on the plugin's own server: a server named `loopback__x`,
 * and one the person added as `loopback` themselves, are not it.
 */
export const allowMatcher = (text: string) => `^${own(text)}`;

/** Matches every tool but the two the plugin handles itself and Loopback's agent tools. */
export const askMatcher = (text: string) => `^(?!(ExitPlanMode|AskUserQuestion)$|${own(text)})`;

/**
 * Matches Loopback's agent tools by both names they can have, the plugin's own server's and a server
 * added as `loopback`, for the hook that keeps whether Loopback took a call of one. Never the hooks'
 * own three, which the agent doesn't call, nor `authenticate` and `complete_authentication`, which
 * Claude Code adds to a server that needs a sign-in (2.1.331, measured): a call of those says nothing
 * of whether Loopback takes a call.
 */
export const trackMatcher = (text: string) =>
	`^(${TOOL_PREFIX}|${ADDED_TOOL_PREFIX})(${agentTools(text).join("|")})$`;

/** Whether an entry runs the hook script `script`. */
const runs = (entry: Entry, script: string) =>
	entry.hooks.some((hook) => hook.command?.endsWith(`/${script}"`) === true);

/** Whether an entry runs allow-loopback.sh, which allows Loopback's agent tools. */
const allows = (entry: Entry) => runs(entry, "allow-loopback.sh");

/**
 * hooks.json's text with its server, its hooks before a command of a checked program and its
 * matchers of Loopback's tools as this script prints them; the file's own if they are.
 */
export const syncMatchers = (text: string): string => {
	const config = parse(text);

	for (const hook of Object.values(config.hooks)
		.flat()
		.flatMap((entry) => entry.hooks)) {
		if (hook.type === "mcp_tool") {
			hook.server = SERVER;
		}
	}

	for (const entry of config.hooks["PreToolUse"] ?? []) {
		if (allows(entry)) {
			entry.matcher = allowMatcher(text);
		} else if (entry.matcher === "Bash") {
			entry.hooks = CHECKED_PROGRAMS.map(askBefore);
		}
	}

	for (const entry of config.hooks["PermissionRequest"] ?? []) {
		if (entry.hooks.some((hook) => hook.tool === "ask_permission")) {
			entry.matcher = askMatcher(text);
		} else if (allows(entry)) {
			entry.matcher = allowMatcher(text);
		}
	}

	for (const entry of [
		...(config.hooks["PostToolUse"] ?? []),
		...(config.hooks["PostToolUseFailure"] ?? []),
	]) {
		if (runs(entry, "track-loopback.sh")) {
			entry.matcher = trackMatcher(text);
		}
	}

	return `${JSON.stringify(config, null, "\t")}\n`;
};

if (import.meta.main) {
	const path = join(import.meta.dirname, "..", "hooks", "hooks.json");
	writeFileSync(path, syncMatchers(readFileSync(path, "utf8")));
}
