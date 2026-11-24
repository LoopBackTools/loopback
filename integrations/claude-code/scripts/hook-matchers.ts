/**
 * The three matchers of hooks.json that name Loopback's own tools, generated from the server the
 * plugin is tested against: its agent operations, less the tools that only the plugin's own hooks
 * call. allow-loopback.sh allows them before Claude Code's own check and on the prompt it still
 * shows, from the one list; ask_permission asks for every other tool. Run after a re-vendor of the
 * server:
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
	hooks: ReadonlyArray<{ type: string; tool?: string; command?: string }>;
}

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

/** The tools' full names, as Claude Code names a server `loopback`'s tool, anchored at both ends. */
const own = (text: string) => `mcp__loopback__(${agentTools(text).join("|")})$`;

/** Matches exactly Loopback's agent tools: a server named `loopback__x` or `loopback_` is not one. */
export const allowMatcher = (text: string) => `^${own(text)}`;

/** Matches every tool but the two the plugin handles itself and Loopback's agent tools. */
export const askMatcher = (text: string) => `^(?!(ExitPlanMode|AskUserQuestion)$|${own(text)})`;

/** Whether an entry runs allow-loopback.sh, which allows Loopback's agent tools. */
const allows = (entry: Entry) =>
	entry.hooks.some((hook) => hook.command?.endsWith('/allow-loopback.sh"') === true);

/** hooks.json's text with its three matchers as this script prints them; the file's own if they are. */
export const syncMatchers = (text: string): string => {
	const config = parse(text);

	for (const entry of config.hooks["PreToolUse"] ?? []) {
		if (allows(entry)) {
			entry.matcher = allowMatcher(text);
		}
	}

	for (const entry of config.hooks["PermissionRequest"] ?? []) {
		if (entry.hooks.some((hook) => hook.tool === "ask_permission")) {
			entry.matcher = askMatcher(text);
		} else if (allows(entry)) {
			entry.matcher = allowMatcher(text);
		}
	}

	return `${JSON.stringify(config, null, "\t")}\n`;
};

if (import.meta.main) {
	const path = join(import.meta.dirname, "..", "hooks", "hooks.json");
	writeFileSync(path, syncMatchers(readFileSync(path, "utf8")));
}
