#!/usr/bin/env bash
# Allows Loopback's own agent tools without asking: they only reach the person, so asking their
# permission would only ask them twice. It answers twice for a call. Before Claude Code's own check
# (PreToolUse), so auto mode's classifier never judges one: it blocks an update as unsanctioned
# communication. And on the prompt Claude Code still shows after that allow (PermissionRequest): in
# plan mode, which asks for every call that isn't read-only, and for a tool an `ask` rule names.
# Without it, an agent's question would come to the person first as a permission ask. A command a
# Loopback tool hands back, such as create_upload's, is a separate call and keeps its own permission.
set -euo pipefail

case "$(jq -r '.hook_event_name // empty')" in
PreToolUse)
	jq -n '{ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }'
	;;
PermissionRequest)
	jq -n '{ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }'
	;;
esac
