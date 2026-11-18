#!/usr/bin/env bash
# Allows Loopback's own tools without asking: they only reach the person, so asking their permission
# would only ask them twice. In plan mode Claude Code asks for every call that isn't read-only, so
# without this, an agent's question would come to the person first as a permission ask. A command a
# Loopback tool hands back, such as create_upload's, is a separate call and keeps its own permission.
set -euo pipefail
cat >/dev/null

jq -n '{ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }'
