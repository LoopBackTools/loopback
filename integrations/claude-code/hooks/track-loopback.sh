#!/usr/bin/env bash
# Keeps what each call of one of Loopback's agent tools showed of Loopback (state.sh), after it.
# hooks.json runs it on PostToolUse and PostToolUseFailure for those tools alone, by both names they
# can have, and never for the authenticate and complete_authentication tools Claude Code adds to a
# server that needs a sign-in, which say nothing of whether Loopback takes a call:
#
# - a call that went through (PostToolUse) marks the session working;
# - one that failed as one does when Loopback can't take it marks it out;
# - any other failure, such as an argument the tool refuses, changes nothing.
#
# Claude Code passes a hook only the failure's text (`.error`: the tool result's text blocks, joined
# by new lines, or its own words for a call that got no result), never a code, so a failure is told
# by its words, each a line of `.error` (measured in Claude Code 2.1.331, FO-1 step 1).
#
# It follows a call already made, so it never fails that call, and nothing it does is shown: any
# error in it is swallowed, and it prints nothing.
exec >/dev/null 2>&1
trap 'exit 0' EXIT
set -euo pipefail
source "$(dirname "$0")/state.sh"

# The lines a failure has when Loopback can't take a call, each where it comes from.
cant_take=(
	# Refused. The edge answers a refused call with the deployment's words, as they are
	# (loopback-server packages/server/src/edge/mcp/server.ts: `noContext` under a refusal of all,
	# the thrown message under one of new asks). Hosted's plan wall ends each of its refusals in one of
	# two ways (hosted apps/app/src/worker/plan.ts: `refusalFor`'s three, and
	# `UNREADABLE_PLAN`): as production words them, and as its next release words `refusalFor`'s, which
	# are then true of a read too. The measurement saw the wall alone, and with a second text block on
	# a line of its own after it.
	"This wasn't sent\\.\$"
	"Loopback didn't take this call\\.\$"
	# Refused by hosted's limit on a workspace's requests, a refusal of all
	# (hosted apps/app/src/worker/limits.ts, `limitWorkspace`).
	'^Too many requests for this workspace\. Try again in [0-9]+ seconds\.$'
	# Refused new asks to a token that isn't an agent's (hosted
	# apps/app/src/worker/admission.ts, `AGENT_ONLY`).
	'^Agents open asks with their own connection\.$'
	# Refused every call while the person is removed from the workspace, or it is erased
	# (loopback-server packages/server/src/core/domain/errors.ts, `ERASING_MESSAGE`).
	'^You are being removed from this workspace, or it is erased\.$'
	# Signed out: Claude Code's words when a 401's refresh fails, then for each call after it
	# (measured: "needs you to sign in again (run /mcp to re-authenticate)", "needs authentication").
	'^MCP server "[^"]+" needs (you to sign in again|authentication)'
	# Signed out of a deployment behind tokens, whose 401 Claude Code answers with an OAuth sign-in
	# the deployment doesn't offer (measured: "Dynamic Client Registration rejected (HTTP 405):").
	'^Dynamic Client Registration rejected \(HTTP [0-9]+\)'
	# Unreachable: the connection refused, then the transport closed (measured: "ECONNREFUSED: Unable
	# to connect. Is the computer able to access the url?", then "is not connected").
	'Unable to connect\. Is the computer able to access the url\?$'
	'^MCP server "[^"]+" is not connected$'
	# Timed out, past MCP_TOOL_TIMEOUT (measured: `tool "ask_question" timed out after 5s`).
	'^MCP server "[^"]+" tool "[^"]+" timed out after [0-9]+s$'
)

input=$(cat)

case "$(jq -r '.hook_event_name // empty' <<<"$input")" in
PostToolUse)
	set_state "$input" working
	;;
PostToolUseFailure)
	pattern=$(
		IFS='|'
		printf '%s' "${cant_take[*]}"
	)

	if jq -e --arg pattern "$pattern" \
		'.error // "" | tostring | [splits("\n")] | any(test($pattern))' <<<"$input"; then
		set_state "$input" out
	fi
	;;
esac
