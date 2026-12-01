# Loopback for Claude Code

A Claude Code plugin that puts everything the agent needs from you in your Loopback inbox, without
your having to ask it to: its questions, the plan it would leave plan mode with, and every permission
prompt. It brings Loopback's MCP server, which you sign in to once, the hooks that use it, and a mod, a
hooks module Claude Code runs as part of itself (2.1.326 or later). Installing it is all there is to do.

## What it does

- **When a session starts**, the agent is told that you answer from your Loopback inbox, not the
  terminal, and to reach you through Loopback's tools, naming the project. It is also told how to
  tell when Loopback isn't connected, and to ask in its reply then. When to use each tool is in the
  tool's own description.
- **Claude Code's built-in question prompt** (`AskUserQuestion`) is turned to Loopback. The plugin first
  asks Loopback whether it takes asks, for three seconds at most. If it does, the agent is told to ask
  with `ask_question`, which takes the same `questions`. If it doesn't, the prompt asks you in the
  terminal, as without the plugin. One question is turned away in a turn: any the agent asks after it,
  as when `ask_question` failed, asks you in the terminal. Claude Code shows a question turned away as
  an error, and the agent takes one more step to ask it in Loopback.
- **A turn that ends with a question in the conversation** is sent back once, to ask it through
  Loopback, while Loopback takes asks. One you typed at the terminal isn't: you are there, so the question
  waits for you in the conversation. A turn that put a question to you, in Loopback or in the
  terminal's prompt, is left alone: an `ask_question`, `request_review`, `request_action` or
  `update_ask`, as Loopback's server lists them. An update asks you nothing, so it doesn't count.
- **When Loopback can't take a call, the plugin says so and steps aside.** It prints one line, once in
  a session for each reason: not signed in, not connected, out of asks (in Loopback's own words), no
  answer, or a call Loopback couldn't take. Questions, plans and permission prompts are then Claude
  Code's own, in the terminal. Nothing is blocked, nothing fails, and every call the plugin's mod makes
  is bounded: three seconds before a question, ten seconds for what holds nothing up.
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
- **Loopback's own agent tools are allowed** without asking you. They write only to your Loopback
  inbox, so asking your permission for one would only ask you twice. What they write reaches you, and
  everyone you shared that ask with: an update on a shared ask reaches your colleagues too. The five tools only the plugin calls (`review_plan`,
  `ask_permission`, `permission_denied`, `terminal_answered` and `session_project`) are not: the agent
  never calls them, and the first three are kept from it. Nor is a command a Loopback tool hands back, such as the upload
  `create_upload` gives. One hook allows the agent tools twice, from one list:
  - **Before Claude Code's own check** (PreToolUse), so in auto mode its classifier never judges
    one. Without this, it blocks an agent's update to you as unsanctioned communication.
  - **On the prompt plan mode still shows** after that (PermissionRequest), as it asks permission
    for every call that isn't read-only. Without this, an agent's question would reach you first as
    a permission ask. A prompt your own `ask` rule asks for, in any other mode, is left to you.
- **A call auto mode's classifier would block is put to you** as a permission prompt, as any other
  is: Allow or Deny, in your inbox and in the terminal. The mod's `tool.judge` hook (Claude Code 2.1.326
  and later) turns the classifier's block into an ask, so the prompt's own hook (PermissionRequest)
  brings it to Loopback; the terminal's dialog shows the classifier's reason. Another plugin's refusal
  stands. A call it allows runs as before. Where nobody can be asked, as in a session with no terminal, the ask is a block. Your own
  `autoMode.hard_deny` rules come through as prompts too while the plugin is on, as the classifier's
  verdict doesn't say which rule it matched: a `permissions.deny` rule still blocks before the
  classifier is asked. Claude Code marks the mods surface `tool.judge` belongs to as early access,
  which may change between its releases.
- **When auto mode blocks a call with no verdict** (PermissionDenied), as when its classifier is
  unavailable, you're told in an update through `permission_denied`, "Auto mode blocked: <tool>", with
  the call's input and the reason. It asks nothing, and the block stands: Claude Code isn't asked to
  retry the call, and the agent carries on as it would.
- **When you answer in the terminal first,** the ask in your inbox closes, through
  `terminal_answered`:
  - **A plan you approved there** closes its review at once, as "Approved in the terminal.", with the
    plan it went ahead with.
  - **A permission prompt you answered there** closes when the agent's turn ends, as "Closed when the
    agent's turn ended.": the main agent's, or a subagent's when its own ends. An interrupt and an API
    error end a turn too. The main agent's turn leaves a subagent's asks open, as its prompt may still
    be waiting.
  - **Until then the ask stays in your inbox.** An Allow you give it there before the turn ends
    reaches the next identical call in that turn, from the same directory, as the same call again
    rejoins its ask. Once the turn's end closes it, nothing you give it reaches a call: the close
    voids any answer no call took, so the same call in a later turn asks you afresh.
  - An ask closed so can't be answered any more, and nothing you do on it reaches the agent. The same
    call again asks you afresh. A plan review still owed to the agent, such as one you asked changes
    on that it hasn't seen yet, is left open for its next call, as a review can span turns. A
    permission prompt never is, as its call ended with its turn. One the hooks never close closes an
    hour after anything last waited on it.

For a plan or a permission prompt, Claude Code's own prompt still shows in the terminal while you're
asked in the inbox, and the first answer wins. With no terminal (`claude -p`), a permission prompt waits
for your answer in the inbox, where Claude Code alone would refuse the call at once. A plan review or permission ask you dismiss gives no
decision, so the terminal's prompt decides. The plan and permission hooks wait up to an hour. A
deployment's own limit on a wait can end it sooner; then the agent calls again and rejoins the same
ask.

**What the plugin sends Loopback.** Nothing beyond what you're asked about or told, and `v`, the
version of its calls. Before a question it asks Loopback whether it takes asks (`open_inbox`), naming nothing.

| When                                | Calls               | Sends                                             |
| ----------------------------------- | ------------------- | ------------------------------------------------- |
| Claude Code would leave plan mode   | `review_plan`       | `{ v, plan, planFile, session, agent, cwd }`      |
| Claude Code would ask permission    | `ask_permission`    | `{ v, tool, input, session, agent, cwd }`         |
| Auto mode's classifier blocked one  | `permission_denied` | `{ v, tool, input, session, agent, cwd, reason }` |
| A plan was approved in the terminal | `terminal_answered` | `{ v, event: "plan", session, agent, plan }`      |
| The main agent's turn ended         | `terminal_answered` | `{ v, event: "turn", session }`                   |
| A subagent's turn ended             | `terminal_answered` | `{ v, event: "subagent_turn", session, agent }`   |
| A call is first put to you          | `session_project`   | `{ v, session, project }`                         |

- `plan` is the plan (`${tool_input.plan}`, and `${tool_response.plan}` once it has gone ahead),
  and `planFile` its file (`${tool_input.planFilePath}`). `tool` is the tool's name
  (`${tool_name}`), and `input` its whole input (`${tool_input}`). These are what the inbox shows
  you.
- A plan review's answer names the file as the call's own `planFile`, never one stored with the
  ask. A sharee is view-only on a hook's ask: someone a permission prompt or a plan is shared with
  who answers it is refused with 403 `ask.denied`. The owner keeps answering.
- `session` is the session's id (`${session_id}`), and `agent` the subagent's or teammate's id
  (`${agent_id}`), empty for the main agent. They only keep each agent's asks apart, and the inbox
  shows neither.
- `cwd` is the working directory (`${cwd}`). Loopback shows a path inside it from there. A permission
  prompt is told apart by it too, so the same call from another directory asks you afresh.
- `project` is the session's project, worked out as below.
- No tool's input is sent after it runs.

**The project an ask names.** An agent names its own asks' project as Loopback's instructions say:
the folder the session's repository is checked out in, the main checkout's from a worktree, or the
working directory's outside a repository. A hook can't name its call's project that way, as Claude
Code fills a hook's call in from the event alone, and its `cwd` moves wherever the agent's shell goes.
So the mod works the project out by the same rule from where the session started, which a shell's
`cd` doesn't move (a `/cd` does), and tells Loopback once, through `session_project`, before the first
call that is put to you. A plan review, a permission prompt and a blocked call's update then appear
under the agent's own project, a subagent's in its own worktree too. The first such call waits up to
three seconds for Loopback to hear it; one that can't wait so long, and any call against a Loopback
server older than `session_project`, is filed under the last folder of its `cwd`, as before.

## Switches

Each of these is on until you turn it off, in `/config`, with `/plugin configure loopback@loopback`,
or as you install, with `--config <switch>=false`. A change takes effect in the next session.

| Switch                        | On                                                                                                      | Off                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `ask_in_loopback`             | The agent asks you in Loopback, and Claude Code's question prompt is turned there                       | The agent asks you in the terminal, and Claude Code's prompt stays there |
| `send_back_questions`         | A turn that ends asking you something, when you didn't type it here, is sent back to ask it in Loopback | It ends as it is                                                         |
| `auto_mode_blocks_as_prompts` | A call auto mode's classifier would block is put to you as a permission prompt                          | The block stands, and you're told in an update                           |

Plans and permission prompts come to Loopback while the plugin is on; to keep them in the terminal,
turn the plugin off with `/plugin disable loopback@loopback`.

## The tools

The plugin and the agent use these tools of Loopback's:

- **For the agent:** `ask_question`, `request_review`, `request_action`, `send_update`, `update_ask`,
  `close_ask`, `search_asks`, `read_ask`, `create_upload` and `open_inbox`. Each tool's description
  says when to use it.
- **For the plugin:** `review_plan`, `ask_permission`, `permission_denied`, `terminal_answered` and
  `session_project`. Agents don't call these.

## Install

**From an earlier version, remove your own server first.** Until 0.8.0 the plugin held only hooks,
and you added Loopback's MCP server yourself, named `loopback`. Remove it, once for each account,
before you install:

```sh
claude mcp remove loopback --scope user
```

While yours is there, Claude Code connects it in place of the plugin's server wherever both reach
the same Loopback, and the hooks, which call the plugin's, reach nothing: questions, plans and
permission prompts stay in the terminal, and an ask the terminal answered first stays open in your inbox for
the hour. A session that starts with it there tells you so, and the agent too.

**Install the plugin from Loopback's marketplace, then sign in:**

```sh
claude plugin install loopback --marketplace LoopBackTools/loopback
```

To sign in, run `/mcp` in Claude Code, choose `plugin:loopback:loopback`, and sign in to Loopback in
your browser. Or sign in from the shell, with `claude mcp login plugin:loopback:loopback`. The
sign-in is kept in your Claude Code account's credential store, so you sign in once for each
account. With several accounts, install and sign in once for each, with `CLAUDE_CONFIG_DIR` set to
that account's directory. The hooks take effect in sessions started afterwards. They need `jq` and
`git` on your PATH.

**Your own deployment.** The plugin connects to Loopback's hosted inbox,
`https://app.loopback.tools/mcp`, unless you give it your deployment's MCP server in its `mcp_url`
option as you install it:

```sh
claude plugin install loopback --marketplace LoopBackTools/loopback \
  --config mcp_url=https://loopback.example.com/mcp
```

Change it later with `/plugin configure loopback@loopback` in Claude Code, or
`claude plugin configure loopback@loopback --values-stdin` from the shell. The server signs in with
OAuth only, so your deployment must sign agents in with OAuth: one behind a login does (see "Agents
sign in with OAuth" in the hosting guide). A deployment that gives agents a token, with
`LOOPBACK_TOKENS`, can't be reached by the plugin's server yet, as the plugin can't send a token
without turning Claude Code's OAuth sign-in off for everyone. Its agents connect as any MCP client
does, with the agents token (see "Connect an agent" in the repository's README), without the plugin.

**The server's name.** Claude Code names the plugin's server `plugin:loopback:loopback`, and its
tools `mcp__plugin_loopback_loopback__ask_question` and the rest. Every hook that calls Loopback
calls that server, and only its agent tools are allowed without asking.

## Tests

`pnpm test` checks the server the plugin brings, its name and its `mcp_url` option, and runs each
hook as Claude Code does, with the event's JSON on stdin, in real repositories and worktrees. It
reads `hooks.json` as Claude Code matches it, to check which tools each permission hook covers and
how long each hook waits on Loopback. The mod's hooks run over a stand-in for Claude Code, through every
way Loopback can answer, refuse, fail or hang.
