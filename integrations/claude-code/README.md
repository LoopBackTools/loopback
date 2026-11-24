# Loopback for Claude Code

A Claude Code plugin that puts everything the agent needs from you in your Loopback inbox, without
your having to ask it to: its questions, the plan it would leave plan mode with, and every permission
prompt. It brings Loopback's MCP server, which you sign in to once, and the hooks that use it.
Installing it is all there is to do.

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
    prompt. A turn that ends with a question is sent back once, saying to stop again then.
  - **Signed out, Claude Code still shows a line** such as "Stop hook failed" for each hook that
    calls Loopback itself (the ones that check a command, put a plan or a permission prompt to you,
    and close an ask the terminal answered). The call never reaches Loopback, so neither the plugin
    nor Loopback's server can take the line away: sign in again with `/mcp` to end it.
  - **What it keeps.** After each call of Loopback's tools, a hook keeps whether Loopback took it, on
    this machine alone: one word in a file of the session's, in the plugin's data folder. It sends
    nothing, never fails the call and prints nothing. A session's file a day old is removed as a
    session starts; a younger one may be a session still running.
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
- **Commands that can reach outside this machine** are put to you in your inbox before they run, in
  every mode: `git push`; `op read`, `op item` and `op run`; `node scripts/deploy.ts`;
  `wrangler deploy` and `wrangler secret`, also through `npx` or `pnpm`; `npm publish` and
  `pnpm publish`; and `gh pr create`, `gh pr merge` and `gh release create`. Your Loopback server
  holds that list. A command of one of the programs below, alone or within a compound line, is sent
  to the server through `ask_permission` before Claude Code's own check (PreToolUse), by a hook for
  each program whose `if` names it, such as `Bash(git *)`:
  - `git`
  - `gh`
  - `op`
  - `node`
  - `wrangler`
  - `npm`
  - `pnpm`
  - `npx`
  - `bash`
  - `sh`
  - `env`
  - `command`

  Commands of these programs are checked by your Loopback server and kept only when they need your
  answer. The server reads the line as a shell would, through `&&`, `;`, pipes, new lines, variables
  set before a command, a path to its program, git's own options and a shell's `-c`, and answers at
  once. It keeps nothing of a command that stays on this machine, and answers it with no opinion, so
  Claude Code decides it as it would have. A line holding a quoted `$VAR` is sent whatever it runs,
  as Claude Code can't tell its program, and gets no opinion unless it reaches out.

  A command that reaches out is put to you, before auto mode's classifier and past an `allow` rule
  of yours, and refused until you decide, naming the ask: the agent is told to wait for your answer
  with Loopback's `read_ask`, then run the same command again, which takes your decision. Allow runs
  it, once: the same command run later asks you afresh. Deny refuses it, and the agent reads your
  words, each time it runs the command until its turn ends. A decision holds for ten minutes from
  your answer, and a run after that asks you afresh. An ask you dismiss gives no decision, and
  Claude Code then asks in the terminal, which only you can answer there: never auto mode's
  classifier, and a session with no terminal (`claude -p`) refuses the command. While the inbox
  asks, the terminal doesn't. With an `ask` rule of your own for the same command, Claude Code's
  prompt still follows your Allow, and its permission hook takes the same Allow, so you're asked
  once.

  When Loopback is down or slow, commands get Claude Code's own judgement, as without the plugin.
  Each of these hooks gives up after five seconds, and a hook that fails or gives up never stops the
  command, so a server that answers nothing holds a command five seconds at most. They need a
  Loopback server that answers them at once (`ask_permission`'s `event`, and its hand-off to
  `read_ask`).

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

For a plan or a permission prompt, Claude Code's own prompt still shows in the terminal while you're
asked in the inbox, and the first answer wins. A plan review or permission ask you dismiss gives no
decision, so the terminal's prompt decides. The plan and permission hooks wait up to an hour. A
deployment's own limit on a wait can end it sooner; then the agent calls again and rejoins the same
ask.

**What the hooks send Loopback.** Nothing beyond what you're asked about or told. Each hook that
calls Loopback sends exactly these fields, which Claude Code fills in from the event: the plan hook
to `review_plan`, the permission hook to `ask_permission`, the hook on a blocked call to
`send_update`, and the rest to `terminal_answered`.

| Hook                                      | Sends                                         |
| ----------------------------------------- | --------------------------------------------- |
| PermissionRequest on ExitPlanMode         | `{ plan, planFile, session, agent, cwd }`     |
| PermissionRequest on other tools          | `{ tool, input, session, agent, cwd }`        |
| PreToolUse on a checked program's command | `{ tool, input, session, agent, cwd, event }` |
| PermissionDenied                          | `{ title, body, project }`                    |
| PostToolUse on ExitPlanMode               | `{ event: "plan", session, agent, plan }`     |
| Stop                                      | `{ event: "turn", session }`                  |
| SubagentStop, StopFailure, TeammateIdle   | `{ event: "subagent_turn", session, agent }`  |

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
- No tool's input is sent after it runs. A command of a checked program waits on Loopback before it
  runs, for the server's answer, which comes at once, and its hook gives up after five seconds. The
  plan and permission hooks wait up to an hour, and every other hook that calls Loopback gives up
  after ten seconds.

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

**From an earlier version, remove your own server first.** Until 0.8.0 the plugin held only hooks,
and you added Loopback's MCP server yourself, named `loopback`. Remove it, once for each account,
before you install:

```sh
claude mcp remove loopback --scope user
```

While yours is there, Claude Code connects it in place of the plugin's server wherever both reach
the same Loopback, and the hooks, which call the plugin's, reach nothing: plans and permission
prompts stay in the terminal, and an ask the terminal answered first stays open in your inbox for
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
how long each hook waits on Loopback. What the hooks that tell Loopback the terminal answered first
send is filled in as Claude Code fills it, from each event's JSON as it fires in the main agent, a
subagent and a teammate, and checked against the server's rules for that event. So is the update a
blocked call sends, from PermissionDenied's JSON for a command, another server's tool, Loopback's
own and a subagent's call, against the server's rules for `send_update`. The hook that keeps whether
Loopback took a call runs after each way a call fails when Loopback can't take it, in the words
Claude Code passes a hook, and after other failures and calls that go through; the question prompt's
and the turn's hooks run in each state it keeps.
