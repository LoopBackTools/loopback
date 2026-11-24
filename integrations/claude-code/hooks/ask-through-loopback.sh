#!/usr/bin/env bash
# Turns Claude Code's built-in question prompt away and points the agent at Loopback instead, so
# every question lands in the person's inbox, named by the project it comes from. By what the
# session's calls of Loopback's tools last showed (state.sh):
#
# - out: Loopback can't take a call, so it gives no opinion, and Claude Code asks in the terminal,
#   as without the plugin;
# - working: it turns every question away to Loopback;
# - unknown, before the session has called any of Loopback's tools: it turns the question away to
#   Loopback, saying to make the same call again if Loopback's tools aren't in the session, as in one
#   signed out from the start, and lets that same call through within ten minutes. That call says
#   they aren't, so the session is out from then on.
set -euo pipefail
source "$(dirname "$0")/project.sh"
source "$(dirname "$0")/state.sh"

input=$(cat)
state=$(state_of "$input")

[ "$state" = out ] && exit 0

project=$(project_of "$input")
reason="Ask through Loopback's \`ask_question\`, with the same \`questions\` (it takes the same shape) and \`project: \"$project\"\`."

if [ "$state" = unknown ]; then
	# The question turned away last, kept beside the session's state, its fields in one order.
	asked="$(state_file "$input").asked"
	call=$(jq -cS '.tool_input // {}' <<<"$input")

	if [ -n "$(find "$asked" -prune ! -mmin +10 2>/dev/null)" ] &&
		[ "$(cat "$asked" 2>/dev/null)" = "$call" ]; then
		# The agent came back with it, so Loopback's tools aren't here: step aside from now on.
		set_state "$input" out 2>/dev/null || true
		exit 0
	fi

	# Offered only where the call can be kept, so the same call again can be let through.
	if { mkdir -p "${asked%/*}" && printf '%s' "$call" >"$asked"; } 2>/dev/null; then
		reason+=" If Loopback's tools aren't in this session, make this same call again to ask here."
	fi
fi

jq -n --arg reason "$reason" '{
	hookSpecificOutput: {
		hookEventName: "PreToolUse",
		permissionDecision: "deny",
		permissionDecisionReason: $reason
	}
}'
