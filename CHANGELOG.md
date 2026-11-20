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

**Breaking, behind a login: answering stops until your login sends the kind claim.** Only a JWT whose
`kind` claim (or the claim `LOOPBACK_KIND_CLAIM` names) is `"person"` answers an ask, shares one or
changes a group, and no login needed to send it before. After the upgrade every other token is an
agent's: asks still arrive, and every answer is refused 403 `reply.not_a_person`. Put the claim on
the token your inbox signs in with, for the inbox's own client only, never on the tokens your login
issues agents for `/mcp`. The deploy warns of this on its first run behind a login, and whenever the
login or the claim's name changes (`docs/hosting.md`, "What a token must carry" and "Upgrading").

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
- **Two tokens for each person.** `LOOPBACK_TOKENS` replaces `LOOPBACK_TOKEN`: a map from each
  person to their two tokens, `{"<person>": {"inbox": "<token>", "agents": "<token>"}}`, so you can
  let friends in and see whose agent asked what. The inbox's token answers; the agents' token does
  everything else, and is refused an answer, a share or a change to a group with 403
  `reply.not_a_person`, so an agent can't approve its own plan or allow its own tool call. When you
  upgrade, keep your current token as your `agents` token, which your agents already hold, and give
  your inbox a new one. A map Loopback can't trust, the one token for each person of earlier
  development builds among them, is refused before anything is deployed.
- **A store for each person, groups and sharing.** Each person's agents' asks are kept in a store of
  their own, a `Person` Durable Object the Worker now exports beside `Space`, which keeps the
  workspace's groups, what is shared with whom, and every ask from before the upgrade. A person's
  asks are theirs until they share one, with the whole workspace or some of its groups
  (`/api/v1/groups`, made from the people `GET /api/v1/people` lists: everyone `LOOPBACK_TOKENS`
  names, or no one behind a login), and those it is shared with can ask back on it, and decide it
  when its asker lets them. Every call on one ask names its owner, `?owner=<person>`, as the asks
  the API answers with do; the inbox follows two event feeds, its person's own (`feed=own`) and the
  workspace's (`feed=workspace`).
- **The edge is generated from the contract.** The agent's operations are declared in the TypeSpec
  contract, now at revision 4, and the edge's routes and MCP tools are generated from it. Event
  tickets and upload addresses carry the workspace and the store, in three parts:
  `<workspace>.<store>.<secret>` and `/api/v1/uploads/<workspace>/<store>/<token>`. Revision 2's
  two-part tickets are still read.
- **Revision 4's agent tools.** `ask_question` asks up to six questions at once, and agents can now
  ask for an action (`request_action`), send an update (`send_update`), make their next move on an
  ask (`update_ask`), close one (`close_ask`), and search and read the person's asks (`search_asks`,
  `read_ask`). `send_briefing`, `answer_briefing` and `answer_follow_up` are gone, and
  `create_image_upload` is `create_upload`, for videos too. `review_plan` and `ask_permission` are
  for the Claude Code plugin's hooks.
- **MCP Tasks.** `ask_question`, `request_review`, `request_action` and `send_update` answer with a
  task when the client declares the Tasks extension (`io.modelcontextprotocol/tasks`), as does
  `update_ask` when its move hands the turn back to the person, so the agent carries on while it waits; a client that
  doesn't declare it waits on the call, kept alive by progress every 25 seconds. A task's id is
  `<operation>:<askId>:<turn>`, bound to the caller's space. A cancelled task stays cancelled once
  the person replies: the ask stays open, and the agent gets the reply by asking again with the same
  arguments.
- **Every tool answers in text.** No tool publishes an `outputSchema` or returns
  `structuredContent`: a reply is what the person said, in words, naming the ask; `create_upload`'s
  ticket is the command that uploads the file; `open_inbox` is the address alone, and a link to one
  ask names its owner. A script that read `structuredContent` reads the text instead.
  `scripts/smoke.ts` takes a person's inbox and agents tokens, and `scripts/cpu-check.ts` reads them
  from `LOOPBACK_INBOX_TOKEN` and `LOOPBACK_AGENTS_TOKEN`.
- **Behind a login, `LOOPBACK_KIND_CLAIM`.** A JWT is the person's own, and answers, only when its
  `kind` claim, or the claim `LOOPBACK_KIND_CLAIM` names, is `"person"`; any other token is one of
  their agents'. A login's `role` claim makes its holder an `owner` or `admin`, who may change the
  workspace's groups; anyone else is a `member`. `/api/v1/whoami` names which kind of credential a
  token is, `"credential": "person"` or `"agent"`.
- **The sign-in page takes the inbox token, and refuses an agents token before it keeps it.** It
  asks for the inbox token from `LOOPBACK_TOKENS`, and an agents token pasted there is turned away
  with what to use instead, never stored, as whoami names its credential. A browser still holding an
  agents token, as one kept from 0.7 is now, opens a page saying so, with Sign out.
- **The inbox's page runs under a content security policy that lets agent content load nothing
  from outside.** Every page and file the Worker serves from its assets carries it
  (`public/_headers`): a markdown image, or a picture or stylesheet a Mermaid diagram names, can only
  load from the deployment. It allows `'wasm-unsafe-eval'` for Graphviz, which lays a dot diagram
  out in WebAssembly in a worker of its own. `pnpm dev` serves the page under it too, with React's
  refresh preamble loaded from its module rather than inline. `test/pages.test.ts` builds the
  Worker, serves it as a deployment does, and opens an agent's update in headless Chrome, so it needs
  Chrome on the machine, or `CHROME_PATH` naming one.
- **The deploy checks each person's store.** After it deploys, it stops with a report if the Worker
  doesn't hold `Person` beside `Space`.
- **The server and the UI vendored unreleased.** `vendor/` holds loopback-server's revision 4 line at
  ce6683f and loopback-ui's at 98893e1, each packed with `pnpm pack:unreleased` while revision 4 is
  open, so their versions name their commits (`0.8.0-dev.0.r4.gce6683f`, `0.8.0-dev.0.r4.g98893e1`).
  The inbox draws revision 4's kinds: several questions at once, actions, updates, notes on reviews,
  video and Mermaid or dot diagrams, snooze, archive and search.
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
