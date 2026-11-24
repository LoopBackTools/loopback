#!/usr/bin/env bash
# When the agent ends its turn by asking the person something in the conversation, sends it back to
# ask through Loopback instead, where the person is answering. Not while Loopback can't take a call,
# as the session's calls of its tools last showed (state.sh): the turn then ends as without the
# plugin. Before the session has called any of them, it says to stop again if Loopback's tools
# aren't in the session, as in one signed out from the start. Its stopping again says they aren't,
# so the session is out from then on.
set -euo pipefail
source "$(dirname "$0")/project.sh"
source "$(dirname "$0")/state.sh"

input=$(cat)
state=$(state_of "$input")

[ "$state" = out ] && exit 0

# Where a session that has called none of Loopback's tools keeps that this hook sent its turn back.
blocked=
[ "$state" = unknown ] && blocked="$(state_file "$input").blocked"

# Already continuing because of a stop hook: let it stop, so it can never loop. When this hook sent it
# back, not another, the agent's stopping again says Loopback's tools aren't here.
if [ "$(jq -r '.stop_hook_active // false' <<<"$input")" = "true" ]; then
	if [ -n "$blocked" ] && [ -e "$blocked" ]; then
		set_state "$input" out 2>/dev/null || true
	fi

	exit 0
fi

# A turn's first stop: what was kept of an earlier one's says nothing of this one.
if [ -n "$blocked" ]; then
	rm -f -- "$blocked" 2>/dev/null || true
fi

# A Loopback ask is already waiting on the person in the background: the question has been asked.
# Its tools are the server's ASKING_OPERATIONS, every one that answers with a task but send_update,
# whose update asks nothing (test/hooks.test.ts holds this list to them), matched by name, as
# `server/tool` or `mcp__server__tool`, whatever the server was added as.
jq -e '.background_tasks // [] | tostring
	| test("(/|__)(ask_question|request_review|request_action|update_ask)\\b")' \
	<<<"$input" >/dev/null && exit 0

# Whether the last paragraph of the agent's final message asks the person something. Code and quoted
# text are someone else's words, not the agent's: a fenced block goes, inline code reads as a word,
# and a quoted line goes. A sentence asks when it ends in a question mark (a lone `?` in a table cell
# or `?code=` in a URL doesn't), or when it hands the person a decision in so many words.
asks='\S\?([*_)]*\s|[*_)"'"'"']*(\n|$))'
asks+='|\blet me know\b|\btell me (which|what|if|whether|how)\b|\bwhich (one|option|would you)\b'
asks+='|\b(do|would) you (want|like|prefer|rather)\b|\bwant me to\b|\b(should|shall|may) I\b'
asks+='|\bsay the word\b|\bsay (so )?if you\b|\b(it'"'"'?s|that'"'"'?s) your call\b'
jq -e --arg asks "$asks" '
	.last_assistant_message // ""
	| gsub("```[\\s\\S]*?```"; "")
	| gsub("`[^`\n]*`"; "code")
	| [splits("\n")] | map(select(test("^\\s*>") | not)) | join("\n")
	| [splits("\n[ \t]*\n")] | map(select(test("\\S"))) | last // ""
	| test($asks; "i")' <<<"$input" >/dev/null || exit 0

project=$(project_of "$input")
reason="You ended your turn asking the person something in this conversation, but they answer from their Loopback inbox, not this terminal. Put that question to them with Loopback's ask_question tool (mcp__loopback__ask_question, where its MCP server was added as loopback), with any choices you offered as options and project: \"$project\", or use its request_review tool if you are asking them to look at something, or its request_action tool if you need them to do something."

if [ "$state" = unknown ]; then
	reason+=" If Loopback's tools aren't in this session, stop again to ask here."
	{ mkdir -p "${blocked%/*}" && : >"$blocked"; } 2>/dev/null || true
else
	reason+=" If Loopback's tools are not in this session, you may stop."
fi

jq -n --arg reason "$reason" '{ decision: "block", reason: $reason }'
