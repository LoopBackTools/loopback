# Loopback for Claude Code

A Claude Code plugin that puts everything the agent needs from you in your Loopback inbox, without
your having to ask it to: its questions, the plan it would leave plan mode with, and every permission
prompt. It holds only hooks. The connection to Loopback is Claude Code's own MCP server, which you add
once, named `loopback`.

## The hooks

- **When a session starts**, the agent is told that you answer from your Loopback inbox, not the
  terminal, and to reach you through Loopback's tools, naming the project. It is also told how to
  tell when Loopback isn't connected, and to ask in its reply then. When to use each tool is in the
  tool's own description.
- **Claude Code's built-in question prompt** (`AskUserQuestion`) is turned away. The agent asks with
  Loopback's `ask_question` instead, which takes the same `questions`.
- **A turn that ends with a question in the conversation** is sent back once, to ask it through
  Loopback. A turn whose ask is already waiting on you in the background is left alone: an
  `ask_question`, `request_review`, `request_action` or `update_ask`, the tools whose task waits on
  you, as Loopback's server lists them. An update in the background asks you nothing, so it doesn't
  count.
- **When Loopback can't take a call, the plugin steps aside until it can again.** When the agent's
  call of one of Loopback's tools is refused (out of asks, say), finds you signed out, can't reach
  Loopback, or times out, Claude Code then behaves as if the plugin weren't installed: its question
  prompt asks you in the terminal, and a turn that ends with a question ends there. The next call
  that goes through brings Loopback back, and every question goes to it again. Any other failure,
  such as an argument a tool refuses, changes nothing.
  - **Before the agent has called any of Loopback's tools** in a session, as in one signed out from
    the start, which has none, the question prompt is turned away once, saying to make the same call
    again if Loopback's tools aren't there: the same call within ten minutes reaches the terminal's
    prompt. A turn that ends with a question is sent back once, saying to stop again then. Either way,
    the agent's coming back says Loopback isn't there, and the plugin steps aside from then on, until
    a call goes through: no later question or turn in that session is sent to it.
  - **Signed out, Claude Code still shows a line** such as "Stop hook failed" for a hook that calls
    Loopback itself, such as the one that closes the asks the terminal answered as a turn ends. The
    call never reaches Loopback, so neither the plugin nor Loopback's server can take the line away:
    sign in again with `/mcp` to end it.
  - **What it keeps.** After each call of Loopback's tools, a hook keeps whether Loopback took it, on
    this machine alone: one word in a file of the session's, in the plugin's data folder. It sends
    nothing, never fails the call and prints nothing. Before the first such call, the folder also
    holds the last question prompt that was turned away, and that a turn was sent back. A session's
    files a day old are removed as a session starts; a younger one may be a session still running.
- **Plan mode.** When the agent would leave plan mode, its plan comes to you as a review, through
  `review_plan`:
  - **Approve it**, and the agent goes ahead with the plan as you approved it. Your comment and notes
    are added to the plan under "Notes from review". It works on in the mode you choose with your
    approval: asking first, accepting edits, or `auto`.
  - **Request changes**, and the agent revises the plan and puts it to you again, as the review's
    next round.
  - **Ask it something**, and it answers before you decide.
- **Permission prompts.** When Claude Code would ask your permission for a tool call, the call comes
  to you as a question with Allow and Deny, through `ask_permission`. It might be a command, an edit,
  a fetch or another MCP server's tool. Only Allow allows: words without it deny, and the agent reads
  them. `ExitPlanMode` and `AskUserQuestion` are left to the hooks above, and Loopback's own agent tools to
  the next.
- **Loopback's own agent tools are allowed** without asking you. They only reach you, so asking your
  permission for one would only ask you twice. The three tools only the hooks call (`review_plan`,
  `ask_permission` and `terminal_answered`) are not: the agent never calls them, and a call of one
  asks like any other. So does a command a Loopback tool hands back, such as the upload
  `create_upload` gives. One hook allows the agent tools twice, from one list:
  - **Before Claude Code's own check** (PreToolUse), so in auto mode its classifier never judges
    one. Without this, it blocks an agent's update to you as unsanctioned communication.
  - **On the prompt Claude Code still shows** after that (PermissionRequest): in plan mode, which
    asks permission for every call that isn't read-only, and for a tool an `ask` rule of yours
    names. Without this, an agent's question would reach you first as a permission ask.
- **When auto mode's classifier blocks a call** (PermissionDenied), you're told in an update through
  `send_update`, "Auto mode blocked: <tool>", with the call's input and the classifier's reason. It
  asks nothing, and the block stands: Claude Code isn't asked to retry the call, and the agent
  carries on as it would. Its project is the session's whole working directory, until Loopback's
  server takes one for it (see "The project an ask names"). If the update can't be sent, the hook
  fails quietly, and nothing reaches the agent.
- **When you answer in the terminal first,** the ask in your inbox closes, through
  `terminal_answered`:
  - **A plan you approved there** closes its review at once, as "Approved in the terminal.": the
    hook after ExitPlanMode (PostToolUse) sends the plan it went ahead with.
  - **A permission prompt you answered there** closes when the agent's turn ends, as "Closed when
    the agent's turn ended.": the main agent's when it stops (Stop), a subagent's when it finishes
    (SubagentStop) or its turn ends on an API error (StopFailure), and an agent team teammate's when
    it goes idle (TeammateIdle). The main agent's turn leaves a subagent's asks open, as its prompt
    may still be waiting.
  - **Until then the ask stays in your inbox.** An Allow you give it there before the turn ends
    reaches the next identical call in that turn, from the same directory, as the same call again
    rejoins its ask. Once the turn's end closes it, nothing you give it reaches a call: the close
    voids any answer no call took, so the same call in a later turn asks you afresh.
  - **A turn that ends on an API error** runs StopFailure instead of Stop or SubagentStop, in a
    subagent as in the main agent. The plugin sends it as a subagent's turn, naming the agent it
    ran in: a subagent's prompts close, and the main agent's, which names none, closes nothing, as
    it can't be told from a subagent's that names none.
  - **The main agent's API error, and an interrupt, leave the ask open.** Claude Code runs no hook
    when you interrupt a turn with Esc. After either, a prompt you answered in the terminal stays
    open in your inbox until that agent's next turn ends, or for the hour. An Allow you give it
    meanwhile can reach an identical call in the next turn, until that turn ends.
  - An ask closed so can't be answered any more, and nothing you do on it reaches the agent. The same
    call again asks you afresh. A plan review still owed to the agent, such as one you asked changes
    on that it hasn't seen yet, is left open for its next call, as a review can span turns. A
    permission prompt never is, as its call ended with its turn. One the hooks never close closes an
    hour after anything last waited on it.

Claude Code's own prompt still shows in the terminal while you're asked in the inbox, and the first
answer wins. A plan review or permission ask you dismiss gives no decision, so the terminal's prompt
decides. Either hook waits up to an hour. A deployment's own limit on a wait can end it sooner; then
the agent calls again and rejoins the same ask.

**What the hooks send Loopback.** Nothing beyond what you're asked about or told. Each hook that
calls Loopback sends exactly these fields, which Claude Code fills in from the event: the plan hook
to `review_plan`, the permission hook to `ask_permission`, the hook on a blocked call to
`send_update`, and the rest to `terminal_answered`.

| Hook                                    | Sends                                        |
| --------------------------------------- | -------------------------------------------- |
| PermissionRequest on ExitPlanMode       | `{ plan, planFile, session, agent, cwd }`    |
| PermissionRequest on other tools        | `{ tool, input, session, agent, cwd }`       |
| PermissionDenied                        | `{ title, body, project }`                   |
| PostToolUse on ExitPlanMode             | `{ event: "plan", session, agent, plan }`    |
| Stop                                    | `{ event: "turn", session }`                 |
| SubagentStop, StopFailure, TeammateIdle | `{ event: "subagent_turn", session, agent }` |

- `plan` is the plan (`${tool_input.plan}`, and `${tool_response.plan}` once it has gone ahead),
  and `planFile` its file (`${tool_input.planFilePath}`). `tool` is the tool's name
  (`${tool_name}`), and `input` its whole input (`${tool_input}`). These are what the inbox shows
  you.
- A blocked call's update is titled `Auto mode blocked: ${tool_name}`. Its `body` is the call's
  whole input as a JSON block (`${tool_input}`), then the classifier's reason (`${reason}`), and its
  `project` the working directory, whole (`${cwd}`).
- A plan review's answer names the file as the call's own `planFile`, never one stored with the
  ask. A sharee is view-only on a hook's ask: someone a permission prompt or a plan is shared with
  who answers it is refused with 403 `ask.denied`. The owner keeps answering.
- `session` is the session's id (`${session_id}`), and `agent` the subagent's or teammate's id
  (`${agent_id}`), empty for the main agent. They only keep each agent's asks apart, and the inbox
  shows neither.
- `cwd` is the working directory (`${cwd}`). Loopback names the plan's or the prompt's project from
  it, its last folder, and shows a path inside it from there. A permission prompt is told apart by it
  too, so the same call from another directory asks you afresh.
- No tool's input is sent after it runs, and no tool call waits on Loopback. Each hook that calls
  Loopback gives up after ten seconds, except the plan and permission hooks, which wait for you.

**The project an ask names.** An agent names its own asks' project as Loopback's instructions say:
the folder the session's repository is checked out in, the main checkout's from a worktree. A hook
can't name its call's project that way, as Claude Code fills a hook's call in from the event alone,
so a plan review or a permission prompt names the project Loopback's server reads from `cwd`: its
last folder. At the top of a main checkout the two agree. In a worktree, or in a subfolder, a plan
review or a permission prompt can appear in your inbox under another project than the agent's own
asks, until Claude Code can pass a hook a project worked out for it. A blocked call's update is
further off: `send_update` takes a project's name, not a directory, and a hook has only `${cwd}`, so
its project is the whole working directory, a path, apart from every other ask, until Loopback's
server takes a working directory for it.

## The tools

The plugin and the agent use these tools of Loopback's:

- **For the agent:** `ask_question`, `request_review`, `request_action`, `send_update`, `update_ask`,
  `close_ask`, `search_asks`, `read_ask`, `create_upload` and `open_inbox`. Each tool's description
  says when to use it.
- **For the hooks:** `review_plan`, `ask_permission` and `terminal_answered`. Agents don't call
  these. The hook on a blocked call sends its update with the agent's `send_update`.

## Install

Add Loopback's MCP server once, for every project, then install the plugin. The plugin needs no URL,
token or sign-in, whichever way your deployment's agents sign in:

```sh
# A deployment with tokens: with your agents token in LOOPBACK_TOKEN.
claude mcp add --scope user --transport http loopback https://<your-worker>/mcp \
  --header "Authorization: Bearer $LOOPBACK_TOKEN"
# A deployment behind a login: then run /mcp in Claude Code and sign in.
claude mcp add --scope user --transport http loopback https://<your-deployment>/mcp

claude plugin install loopback --marketplace LoopBackTools/loopback
```

**Name the server `loopback`.** Every hook that calls Loopback, on PermissionRequest,
PermissionDenied, PostToolUse, Stop, StopFailure, SubagentStop and TeammateIdle, calls it on the
server of that name, and only its
tools are allowed without asking. Under any other name those hooks quietly do nothing: Claude Code's
own prompts decide, and an ask the terminal answered first stays open in your inbox for the hour.
The other hooks name the tools as `mcp__loopback__*`, and recognise a waiting ask by its tool's
name under any server name.

Your deployment's `/llms.txt` gives an agent the same steps, written for that deployment, and its
inbox's _Connect an agent_ page gives them to you. With several Claude Code accounts, run both
commands once for each, with `CLAUDE_CONFIG_DIR` set to that account's directory. The hooks take
effect in sessions started afterwards. They need `jq` and `git` on your PATH.

### Self-hosting: two tokens each

A self-hosted deployment gives each person two tokens in `LOOPBACK_TOKENS`, one for their inbox and
one for their agents:

```json
{ "<name>": { "inbox": "<token>", "agents": "<token>" } }
```

Generate each with `openssl rand -hex 32`. You sign in to your inbox with the inbox token. Give Claude
Code the agents token, in `claude mcp add` above, and never the inbox's. Only the inbox token answers
an ask: the server refuses an agent's reply with 403 `reply.not_a_person`, so an agent can't approve
its own plan or allow its own tool call.

## Tests

`pnpm test` runs each hook as Claude Code does, with the event's JSON on stdin, in real
repositories and worktrees. It reads `hooks.json` as Claude Code matches it, to check which tools
each permission hook covers. What the hooks that tell Loopback the terminal answered first send is
filled in as Claude Code fills it, from each event's JSON as it fires in the main agent, a subagent
and a teammate, and checked against the server's rules for that event. So is the update a blocked
call sends, from PermissionDenied's JSON for a command, another server's tool, Loopback's own and a
subagent's call, against the server's rules for `send_update`. The hook that keeps whether Loopback
took a call runs after each way a call fails when Loopback can't take it, in the words Claude Code
passes a hook, and after other failures and calls that go through; the question prompt's and the
turn's hooks run in each state it keeps.
