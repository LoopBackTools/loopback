#!/usr/bin/env bash
# Tells the agent, as its session starts, that the person answers from Loopback, and how to tell when
# Loopback isn't connected. When to use each tool is in the tool's own description.
#
# It also removes what the hooks kept of sessions that have ended (state.sh).
set -euo pipefail
source "$(dirname "$0")/project.sh"
source "$(dirname "$0")/state.sh"

input=$(cat)
project=$(project_of "$input")
forget_stale_states

context="The person answers from their Loopback inbox, across all their projects, not from this terminal. Reach them through Loopback's tools, with project: \"$project\" in every call: anything you would ask them, or need them to approve or do, goes there and not in your reply. Each tool's description says when to use it. The tools come from Loopback's MCP server, added as loopback: mcp__loopback__ask_question and the rest. If this session has none of them, Loopback isn't connected here: ask in your reply instead, and tell the person it isn't connected."

jq -n --arg context "$context" '{
	hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: $context }
}'
