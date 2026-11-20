# Changelog

## Unreleased

Loopback is still one Worker, now built on the server and the inbox as packages of their own. The
Worker's edge reaches the core in-process, through its own `Core` export, so no second Worker holds
the spaces. `pnpm run deploy` installs it, or upgrades a 0.7 deployment in place, keeping its
Durable Objects and its image bucket by name. It checks the install is the release it pins, reads
the account first, needs `CLOUDFLARE_ACCOUNT_ID`, prints what it changes from the version running,
and checks the account again after it deploys. `--dry-run` builds and stops; any argument it doesn't
know is refused. A deploy stopped partway finishes when run again. See "Upgrade, move or remove" in
the README.

- **One Worker at the repository root.** `apps/` and `packages/` are gone, with the two-Worker
  deploy and the release workflow. `src/worker.ts` is the Worker, `src/settings.ts` its settings,
  `src/web` its inbox, and `vendor/` the server and UI releases it is built on, pinned in
  `vendor/SOURCE` and held by `test/release.test.ts`.
- **The root `package.json` version is no longer read.** The OpenAPI document's and the MCP server's
  versions come from `@loopbacktools/server`. The root is `0.8.0-dev.0`, to match the packages it
  vendors.
- **`LOOPBACK_INBOX_URL`** serves the API alone, with the inbox on an origin of your own and CORS
  for that origin; unset, the Worker serves its inbox as assets.
- **Deploy button.** Once our packages are on npm, the repository's root is the whole install, for a
  Deploy to Cloudflare button (README, "Deploy button").
- **Tokens for each person.** `LOOPBACK_TOKENS` replaces `LOOPBACK_TOKEN`: a map from each person to
  their token, each opening the same inbox as that person, so you can let friends in and see whose
  agent asked what. Put your current token in it under `owner` when you upgrade. A map Loopback
  can't trust is refused before anything is deployed.
- **The edge is generated from the contract.** The agent's operations are declared in the TypeSpec
  contract, now at revision 3, and the edge's routes and MCP tools are generated from it. The tools
  say what they always said, with one result added: a call that waits answers with `{ askId, reply,
  message }`, where `message` is what the reply means. Revision 3's event tickets and upload
  addresses carry the workspace, in three parts: `<workspace>.<spaceId>.<secret>` and
  `/api/v1/uploads/<workspace>/<spaceId>/<token>`. Revision 2's two-part forms are still read.
- **MCP Tasks.** `ask_question`, `request_review` and `send_briefing` answer with a task when the
  client declares the Tasks extension (`io.modelcontextprotocol/tasks`), so the agent carries on
  while it waits; a client that doesn't declare it waits on the call, kept alive by progress every
  25 seconds. A task's id is `<operation>:<askId>:<turn>`, bound to the caller's space. A cancelled
  task stays cancelled once the person replies: the ask stays open, and the agent gets the reply by
  asking again with the same arguments.
- **No `structuredContent` from the asking tools.** `ask_question`, `request_review` and
  `send_briefing` no longer publish an `outputSchema` or return `structuredContent`, whether they
  answer with a task or wait. The reply is JSON text in the result's `content`: a script that read
  `structuredContent` from them reads and parses the text instead.
- **Packages.** `@loopbacktools/server` is the core, its RPC and the edge every deployment
  composes (`docs/hosting.md`), on `@loopbacktools/contract`; `@loopbacktools/client` replaces
  `@loopbacktools/sdk`, and takes `effect` as a peer, like the others.

The inbox is redesigned for reading and answering, dark and light alike, with contrast well past the
minimum and no text under 14px. The list wraps titles instead of cutting them off, shows "Agent
waiting" only when an agent is, and opens the ask beside it as a tab. An ask reads top to bottom:
who asked, the question or title at headline size, its text and images, then numbered choices and a
labelled reply. Orange means one thing, that an agent is blocked on you. On a phone the reply sits
at the bottom of the screen: a composer that grows as you write, or a review's Request changes and
Approve, with rarer moves under a menu at the top. Connect an agent opens beside the list, as an ask
does, and its commands wrap only between their parts. The connection shows only while it is down.

The Claude Code plugin is 0.6.0, for a server with revision 4's agent tools. Plan mode and
permission prompts come to the inbox:

- **Plan mode.** The plan the agent would leave plan mode with is put to you as a review through
  `review_plan`. Your approval lets it go ahead, in the mode you choose. A request for changes sends
  it back to revise.
- **Permission prompts.** Every tool call Claude Code would ask permission for is a question with
  Allow and Deny through `ask_permission`, except `ExitPlanMode`, `AskUserQuestion` and Loopback's
  own tools.
- **Loopback's own tools are allowed** without asking, since they only reach the person. In plan
  mode an agent's question no longer reaches them first as a permission ask.
- **How they wait.** Both wait up to an hour alongside the terminal's own prompt, and the first
  answer wins.
- **Answered in the terminal first.** The ask closes in the inbox through `terminal_answered`. A
  plan approved there closes at once, "Approved in the terminal.", from the plan ExitPlanMode went
  ahead with (PostToolUse). A permission prompt answered there closes when the agent's turn ends,
  "Closed when the agent's turn ended.": Stop for the main agent, SubagentStop for a subagent, or
  StopFailure when its turn ends on an API error, and TeammateIdle for a teammate, each naming only
  its own agent. Until then an Allow in the inbox reaches the next identical call in that turn, from
  the same directory. An ask closed so reaches nothing, and the same call again asks afresh. The
  plan and permission hooks pass the subagent they fire in (`${agent_id}`).
- **A turn that ends on an API error, or is interrupted.** StopFailure runs instead of Stop or
  SubagentStop, in a subagent as in the main agent, and is sent as a subagent's turn, naming the
  agent it ran in: a subagent's prompts close, and the main agent's, which names none, closes
  nothing. After the main agent's API error, or an Esc interrupt, which runs no hook, its prompts
  close when its next turn ends, or after the hour.
- **What leaves the machine.** Only what you're asked about. The inbox shows the plan and the tool
  call. `cwd` names the project and keeps a permission prompt apart from the same call in another
  directory. The session and agent ids only keep each agent's asks apart, and the inbox shows
  neither. No tool's input is sent after it runs, and no tool call waits on Loopback. Each hook
  sends exactly these fields:
  - PermissionRequest on ExitPlanMode, to `review_plan`: `plan`, `planFile`, `session`, `agent` and
    `cwd`;
  - PermissionRequest on every other tool, to `ask_permission`: `tool`, `input`, `session`, `agent`
    and `cwd`;
  - PostToolUse on ExitPlanMode, to `terminal_answered`: `{ event: "plan", session, agent, plan }`;
  - Stop, to `terminal_answered`: `{ event: "turn", session }`;
  - SubagentStop, StopFailure and TeammateIdle, to `terminal_answered`: `{ event: "subagent_turn",
    session, agent }`.
- **The server's name.** Every hook that calls Loopback, on PermissionRequest, PostToolUse, Stop,
  StopFailure, SubagentStop and TeammateIdle, calls the MCP server named `loopback`, so add Loopback
  under that name.
- **The other hooks.**
  - The session's opening note now says only three things: that you answer from the inbox, to reach
    you through Loopback's tools with the project, and how to tell when Loopback isn't connected.
  - The built-in question prompt is turned to `ask_question` with the same `questions`.
  - The Stop hook counts a waiting `request_action` or `update_ask` as an ask, and no longer names
    `send_briefing`.
- **Self-hosting.** The README gives the two tokens `LOOPBACK_TOKENS` holds for each person, with
  the agents token for `claude mcp add`.

For hosts built on `@loopbacktools/inbox` and `@loopbacktools/app`:

- `Inbox` takes a `header`, drawn at the top of the list. The app's header now goes there: the
  wordmark, notifications and the person's menu, which holds Connect an agent and Sign out.
- `Section` is a heading over its content, no longer a card; a dangerous one keeps its red edge.
- `workspaces.create` is `{ make(request), choices? }`, and the app draws the dialog that asks for
  the name; `ExtensionPage.inApp` draws a page beside the list; the `Banner` sits above whatever is
  open beside the list. `LoopBackTools/loopback-ui`'s changelog has the details.
- The app's styles set Loopback's type scale (14px at the smallest, 16px inputs) and colours on
  Kumo's tokens. A primary button marked `data-primary` takes the inverse text colour, so it reads on
  the light fill dark mode gives it.

## 0.7.1

- A task's agent stops showing as waiting once its poll takes the reply.
- A wait whose start fails is never counted as an agent waiting.
- A task poll can no longer be undone by the alarm ending the following it replaced.
- A wait socket's close is completed on compatibility dates before 2026-04-07 too.
- Converted tool schemas are frozen, so no request can change what the next one lists.

## 0.7.0

Agents' waits no longer keep a space awake. A blocking tool call waits in the Worker on a
hibernatable WebSocket to its space, which wakes only to say a reply landed; a task's presence is
stored with an alarm. Listen streams close at once, tool schemas convert to JSON Schema once per
isolate, and a deployment says which Workers plan it is on (`plan: "free" | "paid"`, default
`"paid"`), with a CPU check to run against a copy (see "Free or Paid" in the README).

For hosts built on `@loopbacktools/server`:

- The `Spaces` service gains `wait(access, askId, afterSeq)`. A layer that spreads the default
  `Spaces` carries it through; one built from scratch needs it.
- The space's `awaitReply` is gone. `takeReply(askId, afterSeq)` takes the reply to the agent's turn
  without waiting.
- `followTask` takes the poll intervals as an optional third argument.
- `createLoopback` takes `plan` and `budgets`.
