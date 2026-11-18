#!/usr/bin/env bash
# Turns Claude Code's built-in question prompt away and points the agent at Loopback instead, so
# every question lands in the person's inbox, named by the project it comes from.
set -euo pipefail
source "$(dirname "$0")/project.sh"

input=$(cat)
project=$(project_of "$input")

reason="Ask through Loopback's \`ask_question\`, with the same \`questions\` (it takes the same shape) and \`project: \"$project\"\`."

jq -n --arg reason "$reason" '{
	hookSpecificOutput: {
		hookEventName: "PreToolUse",
		permissionDecision: "deny",
		permissionDecisionReason: $reason
	}
}'
