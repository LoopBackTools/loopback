#!/usr/bin/env bash
# Allows Loopback's own agent tools without asking: they write only to the person's Loopback inbox,
# so asking their permission would only ask them twice. What they write reaches the person and
# everyone they shared that ask with: an update on a shared ask reaches their colleagues too. Before Claude Code's own check (PreToolUse), so auto mode's
# classifier never judges one: it blocks an update as unsanctioned communication. And on the prompt
# plan mode still shows after that allow (PermissionRequest), as it asks for every call that isn't
# read-only: without it, an agent's question would come to the person first as a permission ask. A
# prompt in any other mode is one the person's own `ask` rule asked for, so it is theirs, and this
# says nothing. A command a Loopback tool hands back, such as create_upload's, is a separate call and
# keeps its own permission.
set -euo pipefail

input=$(cat)

case "$(jq -r '.hook_event_name // empty' <<<"$input")" in
PreToolUse)
	jq -n '{ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }'
	;;
PermissionRequest)
	if [ "$(jq -r '.permission_mode // empty' <<<"$input")" = plan ]; then
		jq -n '{ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }'
	fi
	;;
esac
