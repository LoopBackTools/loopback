#!/usr/bin/env bash
# Tells the agent, as its session starts, that the person answers from Loopback, and how to tell when
# Loopback isn't connected. When to use each tool is in the tool's own description.
#
# It also tells the person, and the agent, of an MCP server of their own named loopback, from before
# the plugin brought Loopback's. Claude Code connects one server per deployment, one the person added
# before a plugin's, so where both reach the same Loopback the plugin's server, the one every hook
# calls, is left out and the hooks reach nothing. Their own is found where `claude mcp add` writes it:
# the account's .claude.json for user scope, under the project there for local scope, and the
# project's .mcp.json for project scope.
#
# It also removes what the hooks kept of sessions that have ended (state.sh).
set -euo pipefail
source "$(dirname "$0")/project.sh"
source "$(dirname "$0")/state.sh"

input=$(cat)
project=$(project_of "$input")
forget_stale_states

context="The person answers from their Loopback inbox, across all their projects, not from this terminal. Reach them through Loopback's tools, with project: \"$project\" in every call: anything you would ask them, or need them to approve or do, goes there and not in your reply. Each tool's description says when to use it. The tools come from the MCP server the Loopback plugin brings, plugin:loopback:loopback: mcp__plugin_loopback_loopback__ask_question and the rest. If this session has none of them, Loopback isn't connected here: ask in your reply instead, and tell the person it isn't connected."

cwd=$(jq -r '.cwd // empty' <<<"$input")
cwd=${cwd:-$PWD}
top=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null || printf '%s' "$cwd")
config="${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json"

scope=
if jq -e '.mcpServers.loopback' "$config" >/dev/null 2>&1; then
	scope=user
elif jq -e --arg cwd "$cwd" --arg top "$top" \
	'.projects[$cwd].mcpServers.loopback // .projects[$top].mcpServers.loopback' \
	"$config" >/dev/null 2>&1; then
	scope=local
elif jq -e '.mcpServers.loopback' "$top/.mcp.json" >/dev/null 2>&1; then
	scope=project
fi

if [ -z "$scope" ]; then
	jq -n --arg context "$context" '{
		hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: $context }
	}'
	exit 0
fi

message="Claude Code has an MCP server of your own named loopback ($scope scope), from before the Loopback plugin brought its own. Where both reach the same Loopback, Claude Code connects yours and leaves out the plugin's, plugin:loopback:loopback, and Loopback's hooks then reach nothing: plans and permission prompts stay in the terminal. Remove it with \`claude mcp remove loopback --scope $scope\`, then sign in to plugin:loopback:loopback with /mcp."

jq -n --arg context "$context" --arg message "$message" '{
	systemMessage: $message,
	hookSpecificOutput: {
		hookEventName: "SessionStart",
		additionalContext: "\($context)\n\nThe person was told this as the session started: \($message)"
	}
}'
