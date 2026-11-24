/**
 * What hooks.json says of Loopback's server and its tools, generated: the server every `mcp_tool` hook
 * calls, which is the one the plugin brings, and the matchers that name its tools, from the server the
 * plugin is tested against: its agent operations, less the plugin's own (`HOOK_OPERATIONS`).
 * allow-loopback.sh allows them before Claude Code's own check and on the prompt it still shows, from
 * the one list, and ask_permission asks for every other tool. Run after a re-vendor of the server:
 *
 *     pnpm hooks:sync
 *
 * test/hooks.test.ts fails while hooks.json differs from what this prints.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_OPERATIONS, HOOK_OPERATIONS } from "@loopbacktools/server/edge";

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

interface Config {
	hooks: Record<string, Array<Entry>>;
}

/** The tools an agent calls, which hooks.json allows at once. */
export const agentTools = (): ReadonlyArray<string> =>
	Object.keys(AGENT_OPERATIONS).filter((tool) => !HOOK_OPERATIONS.some((own) => own === tool));

/** The tools' full names, as Claude Code names the plugin's own server's tools, anchored at the end. */
const own = () => `${TOOL_PREFIX}(${agentTools().join("|")})$`;

/**
 * Matches exactly Loopback's agent tools on the plugin's own server: a server named `loopback__x`,
 * and one the person added as `loopback` themselves, are not it.
 */
export const allowMatcher = () => `^${own()}`;

/** Matches every tool but the two with a hook of their own and Loopback's agent tools. */
export const askMatcher = () => `^(?!(ExitPlanMode|AskUserQuestion)$|${own()})`;

/** Whether an entry runs allow-loopback.sh, which allows Loopback's agent tools. */
const allows = (entry: Entry) =>
	entry.hooks.some((hook) => hook.command?.endsWith('/allow-loopback.sh"') === true);

/**
 * hooks.json's text with its server and its matchers of Loopback's tools as this script prints them;
 * the file's own if they are.
 */
export const syncMatchers = (text: string): string => {
	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(text) as Config;

	for (const entry of Object.values(config.hooks).flat()) {
		for (const hook of entry.hooks) {
			if (hook.type === "mcp_tool") {
				hook.server = SERVER;
			}
		}

		if (allows(entry)) {
			entry.matcher = allowMatcher();
		} else if (entry.hooks.some((hook) => hook.tool === "ask_permission")) {
			entry.matcher = askMatcher();
		}
	}

	return `${JSON.stringify(config, null, "\t")}\n`;
};

if (import.meta.main) {
	const path = join(import.meta.dirname, "..", "hooks", "hooks.json");
	writeFileSync(path, syncMatchers(readFileSync(path, "utf8")));
}
