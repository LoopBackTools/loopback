# What a session's own calls of Loopback's agent tools last showed of Loopback, for the hooks that
# send the agent to Loopback: while it can't take a call, they step aside, and Claude Code behaves as
# if the plugin weren't installed. One file for each session, named by its id, in the plugin's data
# folder (Claude Code's $CLAUDE_PLUGIN_DATA: one for the plugin, shared by every session), holding
# one of:
#
#   out      the session's last call failed as one does when Loopback can't take it: refused,
#            signed out, unreachable or timed out (track-loopback.sh says how each is told), or it has
#            made none, and its agent came back after it was turned to Loopback;
#   working  its last call went through.
#
# A session with no file is `unknown`: it has called none of them yet, as one signed out from the
# start, which has none, never does. Such a session is turned to Loopback once, by its question prompt
# or by the end of a turn. Its agent coming back, with the same question or by ending the turn again,
# says Loopback isn't there, so it is out from then on. Sourced; each function reads the hook's JSON
# input from $1.

# The folder the states are kept in, or a failure when Claude Code gives the plugin no data folder.
states_folder() {
	[ -n "${CLAUDE_PLUGIN_DATA:-}" ] || return 1
	printf '%s/sessions\n' "$CLAUDE_PLUGIN_DATA"
}

# The session's file, or a failure where none can be kept: no data folder, or a session id that isn't
# one. An id names a file, so it is only letters, digits, - and _ (Claude Code's are UUIDs).
state_file() {
	local folder session
	folder=$(states_folder) || return 1
	session=$(jq -r '.session_id // empty' <<<"$1" 2>/dev/null) || return 1
	[[ $session =~ ^[A-Za-z0-9_-]+$ ]] || return 1
	printf '%s/%s\n' "$folder" "$session"
}

# The session's state: out, working or unknown. Where none can be kept it is working, so the hooks
# behave as they did before they kept one. Reading it keeps its file young, so a session that runs
# for days keeps its own (forget_stale_states).
state_of() {
	local file state
	file=$(state_file "$1") || {
		echo working
		return 0
	}
	state=$(cat "$file" 2>/dev/null) || state=
	case $state in
	out | working)
		touch -c "$file" 2>/dev/null || true
		echo "$state"
		;;
	*) echo unknown ;;
	esac
}

# Sets the session's state to $2, replacing its file whole, so no hook reads half of one.
set_state() {
	local file
	file=$(state_file "$1") || return 1
	mkdir -p "${file%/*}"
	printf '%s\n' "$2" >"$file.$$"
	mv -f "$file.$$" "$file"
}

# Removes the files of sessions that have ended: those a day old. A younger one may be another
# session's, live, so it is never touched. Run as each session starts; it never fails.
forget_stale_states() {
	local folder
	folder=$(states_folder) || return 0
	[ -d "$folder" ] || return 0
	find "$folder" -mindepth 1 -maxdepth 1 -type f -mmin +1440 -delete 2>/dev/null || true
}
