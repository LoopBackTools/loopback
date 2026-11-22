/**
 * The two matchers of hooks.json that name Loopback's own tools, generated from the server the
 * plugin is tested against: its agent operations, less the three that only the plugin's own hooks
 * call. Run after a re-vendor of the server:
 *
 *     pnpm hooks:sync
 *
 * test/hooks.test.ts fails while hooks.json differs from what this prints.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_OPERATIONS } from "@loopbacktools/server/edge";

/** The tools only the plugin's hooks call: the agent never does, so nothing allows them unasked. */
export const HOOK_ONLY_TOOLS: ReadonlyArray<string> = [
	"review_plan",
	"ask_permission",
	"terminal_answered",
];

/** The tools an agent calls, which hooks.json allows at once. */
export const agentTools = (): ReadonlyArray<string> =>
	Object.keys(AGENT_OPERATIONS).filter((tool) => !HOOK_ONLY_TOOLS.includes(tool));

/** The tools' full names, as Claude Code names a server `loopback`'s tool, anchored at both ends. */
const own = () => `mcp__loopback__(${agentTools().join("|")})$`;

/** Matches exactly Loopback's agent tools: a server named `loopback__x` or `loopback_` is not one. */
export const allowMatcher = () => `^${own()}`;

/** Matches every tool but the two the plugin handles itself and Loopback's agent tools. */
export const askMatcher = () => `^(?!(ExitPlanMode|AskUserQuestion)$|${own()})`;

interface Entry {
	matcher: string;
	hooks: ReadonlyArray<{ type: string; tool?: string; command?: string }>;
}

/** hooks.json's text with both matchers as this script prints them; the file's own if they are. */
export const syncMatchers = (text: string): string => {
	// SAFETY: hooks.json is the plugin's own config, in Claude Code's hooks shape.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's hooks.json, read as this shape; checking it would add a refusal.
	const config = JSON.parse(text) as { hooks: { PermissionRequest: Array<Entry> } };

	for (const entry of config.hooks.PermissionRequest) {
		if (entry.hooks.some((hook) => hook.tool === "ask_permission")) {
			entry.matcher = askMatcher();
		} else if (entry.hooks.some((hook) => hook.command?.endsWith('/allow-loopback.sh"') === true)) {
			entry.matcher = allowMatcher();
		}
	}

	return `${JSON.stringify(config, null, "\t")}\n`;
};

if (import.meta.main) {
	const path = join(import.meta.dirname, "..", "hooks", "hooks.json");
	writeFileSync(path, syncMatchers(readFileSync(path, "utf8")));
}
