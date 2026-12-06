# Changelog

## Unreleased

- **Deploy to Cloudflare button.** The README's button copies this repository into your GitHub or GitLab
  account and deploys it through Workers Builds, asking for `LOOPBACK_TOKENS` in its form. In that build,
  `pnpm run deploy` installs fresh without a secrets file, and reads the account from the build's token
  when `CLOUDFLARE_ACCOUNT_ID` isn't set.
- **Dependencies with published advisories are updated:** dompurify 3.5.0, under mermaid, and minimatch 11.0.10,
  under the lint tools.
- **Only `pnpm run deploy` says it deploys for Workers Free.** Every other `cf` command in the folder, such as
  removing the Worker, printed it too.
- **`cf` 1.0.0-beta.28**, the version Loopback Cloud deploys with, in place of beta.24.

## 0.8.6 (2026-12-03)

The server and the UI at 0.8.6, on revision 6 of the contract. There is no 0.8.5. A page open during the
update reloads onto the new one. Each store adds two tables when it next starts (`0032_elicitations`,
`0033_settings`).

- **Codex's approvals.** With Loopback's Codex plugin, a Codex approval can be answered in the inbox or at
  its terminal, and the first answer wins. One nobody answers in time isn't run.
- **Each client is served by its profile.** A permission prompt that names a client the server doesn't know
  is refused. The released Claude Code plugin works as before.
- **No decision is `{}`** where a plan or a permission prompt was answered with no text. Claude Code reads
  both alike.
- **A person's approvals can be turned off** for each client, with `PATCH /api/v1/settings`. There is no
  page for it here yet.
- **`GET /api/v1/version` names** the server's release and the commit it was built from.
- CI checks the dependencies for published advisories.

## 0.8.4 (2026-12-03)

The server and the UI at 0.8.4, on revision 5 of the contract. There is no 0.8.3. A page open during the
update reloads onto the new one.

- **Permission prompts.** A prompt answered in the terminal closes in the inbox at once, with a Claude
  Code plugin that says so. Before, it stayed open until the turn ended.
- **Dependencies with published advisories are updated:** hono 4.13.19, react-router 8.5.2, and among the
  development dependencies cross-spawn 7.1.2 and ws 8.23.0.

## 0.8.2 (2026-12-03)

The server and the UI at 0.8.2. The descriptions an agent reads say only what each tool does. Nothing else
changes for a deployment of this Worker.

## 0.8.1 (2026-12-03)

The server and the UI at 0.8.1. Each store adds one column when it next starts (`0031_prompt_ended`).

- **Permission prompts.** A prompt is over once its turn ends: a late try of it opens nothing, and an
  Allow its turn's end cancelled reaches no call.
- **Pictures and menus.** People's pictures are square with a thin line inside the edge, and each menu
  has one left edge.
- **Diagrams.** A diagram's card opens at the latest message, no label breaks inside a word, an update's
  diagram is drawn as it was edited, an emptied group goes, and the view goes back where it was once an
  editor closes.
- **The README as steps**, with a screenshot, and more pages in `docs`: operating a deployment, and an
  inbox of your own.
- **Community files:** a code of conduct, and issue and pull request forms.

## 0.8.0 (2026-12-02)

Loopback is one Worker, built on the server and the inbox as packages of their own. The Worker's
edge reaches the core in-process, through its own `Core` export, so the same Worker holds the
spaces. `pnpm run deploy` installs it, and every later deploy keeps its Durable Objects and its
image bucket by name. It checks the install is the release it pins, reads the account first, needs
`CLOUDFLARE_ACCOUNT_ID`, prints what it changes from the version running, and checks the account
again after it deploys. `--dry-run` builds and stops; any argument it doesn't know is refused. A
deploy stopped partway finishes when run again. See "Update" and "Uninstall" in the README.

- **One Worker at the repository root.** `src/worker.ts` is the Worker, `src/settings.ts` its
  settings, `src/web` its inbox, on the server and UI releases from npm, 0.8.0, each held to its pin by
  `test/release.test.ts`.
- **Versions come from the server.** The OpenAPI document's and the MCP server's versions are
  `@loopbacktools/server`'s, and the root `package.json`'s version isn't read. The root is
  `0.8.0`, to match the packages it installs.
- **`LOOPBACK_INBOX_URL`** serves the API alone, with the inbox on an origin of your own and CORS
  for that origin; unset, the Worker serves its inbox as assets.
- **Two tokens for each person.** `LOOPBACK_TOKENS` is a map from each person to their two tokens,
  `{"<person>": {"inbox": "<token>", "agents": "<token>"}}`, so you can let friends in and see whose
  agent asked what. The inbox's token answers; the agents' token does everything else, and is
  refused an answer, a share or a change to a group with 403 `reply.not_a_person`, so an agent can't
  approve its own plan or allow its own tool call. A map Loopback can't trust, such as one giving a
  person a single token, is refused before anything is deployed.
- **A store for each person, groups and sharing.** Each person's agents' asks are kept in a store of
  their own, a `Person` Durable Object the Worker exports beside `Space`, which keeps the
  workspace's groups and what is shared with whom. A person's asks are theirs until they share one,
  with the whole workspace or some of its groups (`/api/v1/groups`, made from the people
  `GET /api/v1/people` lists: everyone `LOOPBACK_TOKENS` names, or no one behind a login), and those
  it is shared with can ask back on it, and decide it when its asker lets them. Every call on one
  ask names its owner, `?owner=<person>`, as the asks the API answers with do; the inbox follows two
  event feeds, its person's own (`feed=own`) and the workspace's (`feed=workspace`). Groups opens
  from the inbox's account menu, beside Sign out: the workspace's groups at `/w/default/groups`, and
  each group's page, with Add people, Remove beside each name, Rename and Remove group. Behind a
  login, which lists no one up front, the page says there is no list of people to put in a group.
- **The edge is generated from the contract.** The agent's operations are declared in the TypeSpec
  contract, at revision 4, and the edge's routes and MCP tools are generated from it. Event tickets
  and upload addresses carry the workspace and the store, in three parts:
  `<workspace>.<store>.<secret>` and `/api/v1/uploads/<workspace>/<store>/<token>`.
- **Revision 4's agent tools.** Agents ask up to six questions at once (`ask_question`), show the
  person work to approve or mark up (`request_review`), ask for an action (`request_action`), send
  an update that needs no answer (`send_update`), make their next move on an ask (`update_ask`),
  close one (`close_ask`), search and read the person's asks (`search_asks`, `read_ask`), upload an
  image or a video to show in an ask (`create_upload`), and get the inbox's address (`open_inbox`).
  `review_plan`, `ask_permission`, `permission_denied` and `terminal_answered` are for the Claude Code plugin.
- **MCP Tasks.** `ask_question`, `request_review`, `request_action` and `send_update` answer with a
  task when the client declares the Tasks extension (`io.modelcontextprotocol/tasks`), as does
  `update_ask` when its move hands the turn back to the person, so the agent carries on while it
  waits; a client that doesn't declare it waits on the call, kept alive by progress every 25
  seconds. A task's id is `<operation>:<askId>:<turn>`, bound to the caller's space. A cancelled
  task stays cancelled once the person replies: the ask stays open, and the agent gets the reply by
  asking again with the same arguments.
- **Every tool answers in text.** No tool publishes an `outputSchema` or returns
  `structuredContent`: a reply is what the person said, in words, naming the ask; `create_upload`'s
  ticket is the command that uploads the file; `open_inbox` is the address alone, and a link to one
  ask names its owner. `scripts/smoke.ts` takes a person's inbox and agents tokens, and
  `scripts/cpu-check.ts` reads them from `LOOPBACK_INBOX_TOKEN` and `LOOPBACK_AGENTS_TOKEN`.
- **Behind a login, `LOOPBACK_KIND_CLAIM`.** A JWT is the person's own, and answers, only when its
  `kind` claim, or the claim `LOOPBACK_KIND_CLAIM` names, is `"person"`; any other token is one of
  their agents'. A login's `role` claim makes its holder an `owner` or `admin`, who may change the
  workspace's groups; anyone else is a `member`. `/api/v1/whoami` names which kind of credential a
  token is, `"credential": "person"` or `"agent"`.
- **The sign-in page takes the inbox token, and refuses an agents token before it keeps it.** It
  asks for the inbox token from `LOOPBACK_TOKENS`, and an agents token pasted there is turned away
  with what to use instead, never stored, as whoami names its credential. A browser that kept a
  token the server names an agent's opens a page saying so, with Sign out.
- **A blip no longer signs a person out.** The inbox retries the whoami that meets a network or
  server failure, and only a token the server refuses signs a person out. A failure shows a card
  with Try again and Sign out, keeping the token, and the session the host vouched for is gone: the
  inbox has one way to know who is signed in.
- **The inbox's page runs under a content security policy that lets agent content load nothing
  from outside.** Every page and file the Worker serves from its assets carries the inbox's own
  (`INBOX_POLICY`, from `@loopbacktools/inbox/policy`, in `public/_headers`): a markdown image, or a picture or stylesheet a Mermaid diagram names, can only
  load from the deployment. It allows `'wasm-unsafe-eval'` for Graphviz, which lays a dot diagram
  out in WebAssembly in a worker of its own. `pnpm dev` serves the page under it too, with React's
  refresh preamble loaded from its module rather than inline. `test/pages.test.ts` builds the
  Worker, serves it as a deployment does, and opens an agent's update in headless Chrome, so it needs
  Chrome on the machine, or `CHROME_PATH` naming one.
- **Logs, Issues and traces.** The core and the edge write one log line, through
  `@loopbacktools/server/log`, which Workers Logs stores at its own level and Workers Issues raises
  when it's an error; the Worker writes none of its own. The config keeps every request's query
  string out of logs and traces (`redactQueryString`), and `docs/hosting.md` says how to turn on
  Issues with an automation and send the logs to an OpenTelemetry destination, and why traces,
  which record what people wrote, should never leave Cloudflare.
- **Removing a person.** Taking someone out of `LOOPBACK_TOKENS` and deploying stops their tokens,
  and leaves everything their agents asked. `pnpm remove-person <name>` then removes them: their
  agents' asks go, the ones they shared among them, with their images, their place in every group
  and the marks they made; their replies on other people's asks stay. It reaches the deployed
  Worker's `Core` through a service binding of a Worker it runs locally, and adds no route.
- **Behind a login, the Worker serves the API alone.** The inbox it serves signs in with a pasted
  token, so the deploy, and `cf deploy` itself, refuse the JWT settings without `LOOPBACK_INBOX_URL`.
- **The deploy checks each person's store.** After it deploys, it stops with a report if the Worker
  doesn't hold `Person` beside `Space`.
- **The server and the UI from npm.** `@loopbacktools/contract`, `server`, `client`, `inbox` and
  `app` are installed from npm at 0.8.0, the release of revision 4, each line held to the pin its
  release notes print (`test/release.test.ts`).
  An update an agent follows and a question take comments on what they show, as a review does, and
  they go with the person's reply.
  The MCP server serves two skills, `handoff` and `release`, which Claude Code lists as
  `/plugin_loopback_loopback:handoff` and `/plugin_loopback_loopback:release`. The person hears of
  every call auto mode blocks, their asks paused or not, and its update is marked blocked. A review
  draws an image as wide as its card, and a checklist item's long detail wraps under its words.
  A task's check is held up to 30 s on a socket to your store, and ends the moment you reply: nothing
  is written while an agent waits, and no alarm is set. Search writes nothing either: it reads your
  newest 20,000 threads as it looks, keeping those that hold every word you search for, as whole
  words, case and accents aside, newest first. An agent shows waiting while it is connected, and for
  the few minutes after a restart it can't be seen.
  The inbox draws revision 4's kinds: several questions at once, actions, updates, notes on reviews,
  video and Mermaid or dot diagrams, snooze, archive and search. An answer still on its way is kept
  when another ask is answered or dismissed meanwhile. An ask's owner shares it from its Share
  control, with the workspace, with groups, or with up to a hundred people by name from its People
  tab, and says whether they can answer it or only see it and ask back; one shared with you that you
  can only see waits under "Waiting on others", and neither counts nor notifies. A share naming
  someone `LOOPBACK_TOKENS` doesn't is refused 422 `audience.unknown_person` before the core hears
  of it, so behind a login, which lists no one, no one is named. A Worker rolled back to a release
  from before people answers 500 to every read holding an ask shared with someone by name, so a
  deploy with people rolls forward. The plugin's plan reviews and permission prompts are filed under
  the project the plugin gives for their session (`session_project`), and under the last folder of
  their working directory while it has given none.
- **A login's tokens must carry an `exp`.** The JWT gate refuses a token without one, so a login
  that issued none stops working until it does.
- **A login's tokens can be bounded.** Set `LOOPBACK_TOKEN_MAX_SECONDS` and a token must also carry
  `iat`, and is refused when `exp - iat` is more than the setting or its `iat` is that far ahead of
  the clock; a value that isn't a positive number is refused before the deploy reads the account.
  Unset, a removed person's token reads until it runs out, so remove the person once the longest
  token has expired (`docs/hosting.md`, "How long a token lives"; behind a login that is the
  core's `removePerson`, as `pnpm remove-person` refuses when `LOOPBACK_JWKS_URL` is set).
- **A login's sign-ins can be held fresh.** Set `LOOPBACK_AUTH_MAX_AGE_SECONDS` and a token whose
  `auth_time` is that old or older (fresh only while under it), or missing, can still read and
  answer but is refused 403 `auth.reauthenticate` on deleting a group, changing its members, and
  giving or removing the right to decide an ask; a value that isn't a positive number is refused
  before the deploy reads the account. Unset, nothing changes (`docs/hosting.md`, "How recent a
  sign-in must be"). The inbox fills the app's new `Session.reauthenticate`, and a
  `LOOPBACK_TOKENS` name is refused at deploy if it holds an invisible or control character, has
  space at either end, is over 100 characters, or is only joiners or blank glyphs
  (`docs/hosting.md`).
- **A permission prompt or a plan shared with someone is view-only for them**, behind tokens as
  behind a login: a sharee who answers one is refused with 403 `ask.denied`. What an agent reads of
  a sharee's reply names the sharee, quoted, and never reads as the owner's own.
- **The sockets' tickets stop at the edge.** Only `loopback.v1` reaches the core, and
  `Loopback-Revision` is read as written by `String(n)` alone.
- **The inbox draws no outside image of an agent's.** A markdown image shows as its alt text; the
  content security policy is the second defence.
- **The plugin's own tools ask.** `review_plan`, `ask_permission`, `permission_denied`,
  `terminal_answered` and `session_project` are the plugin's alone, so the plugin allows only
  Loopback's agent tools unasked, and a call of one of the five asks like any other. Claude Code keeps
  the first three from the model (`_meta.ui.visibility: ["app"]`); the other two stay listed, as the
  plugin's mod calls them and Claude Code doesn't let a mod call a hidden tool.
- **The local remover is locked.** The Worker `pnpm remove-person` runs on this machine answers only
  a request carrying the run's secret and no `Origin`, so no other process, and no page in a
  browser, can make it remove a person.
- **A name with surrounding space is refused by `pnpm remove-person`.** The gate keeps a name as
  written, so trimmed it would name someone else; take its key out of `LOOPBACK_TOKENS` and deploy
  again.
- **Packages.** `@loopbacktools/server` is the core, its RPC and the edge every deployment
  composes (`docs/hosting.md`), on `@loopbacktools/contract`. `@loopbacktools/client` reads and
  answers what agents ask, and follows the inbox live, from any frontend. Each of our packages takes
  `effect` as a peer.

The inbox is built for reading and answering, dark and light alike, with contrast well past the
minimum and no text under 14px. The list wraps titles instead of cutting them off, shows "Agent
waiting" only when an agent is, and opens the ask beside it as a tab. An ask reads top to bottom:
who asked, the question or title at headline size, its text and images, then numbered choices and a
labelled reply. Orange means one thing, that an agent is blocked on you. On a phone the reply sits
at the bottom of the screen: a composer that grows as you write, or a review's Request changes and
Approve, with rarer moves under a menu at the top. Connect an agent opens beside the list, as an ask
does, and its commands wrap only between their parts. The connection shows only while it is down.

The Claude Code plugin is 0.8.4. Installing it is all there is to do, then one sign-in, and plan
mode and permission prompts come to the inbox. It and its marketplace now have their own repository,
[`LoopBackTools/claude-plugin`](https://github.com/LoopBackTools/claude-plugin), with their history,
and this one no longer holds them. Its marketplace is still named `loopback`, so the plugin is still
`loopback@loopback`; to move an install from this repository, run `claude plugin marketplace remove
loopback` before installing it from the new one, then set again any options you changed, as removing
the marketplace deletes them. Its changelog carries on there.

- **Switches** (0.8.4). `ask_in_loopback`, `send_back_questions` and `auto_mode_blocks_as_prompts`
  are each on until you turn them off, in `/config` or with `/plugin configure loopback@loopback`:
  off, the agent asks you in the terminal, a turn that ends with a question ends as it is, and a
  call auto mode's classifier blocks stays blocked. Plans and permission prompts come to Loopback
  while the plugin is on. See "Switches" in the plugin's README.

- **Your own `ask` rule on a Loopback tool holds** (0.8.4). Loopback's agent tools are allowed on
  Claude Code's prompt only in plan mode, which asks for every call that isn't read-only; a prompt
  your own `ask` rule asks for is left to you. Before Claude Code's own check they are still allowed,
  so with no rule of yours they run without asking.

- **A plan or a permission prompt is filed under the session's project** (0.8.3), wherever the
  agent's shell has gone: the folder the session's repository is checked out in, the main checkout's
  from a worktree, as the agent names its own asks. They were filed under the last folder of the
  hook's working directory, so a `cd` into a subfolder, or a subagent in its own worktree, put them
  under a folder's name. The mod works the project out from where the session started, which a
  shell's `cd` doesn't move, and tells Loopback once, through `session_project`, before the first call
  that is put to you; that call waits up to three seconds for it. A Loopback server older than
  `session_project` refuses it, and its prompts are filed as before.

- **A call auto mode's classifier would block is put to you** (0.8.2), as a permission prompt you
  allow or deny in the inbox and the terminal, where it was refused and you were only told. The mod's
  `tool.judge` hook turns the classifier's block into an ask, which the permission prompt's hook brings
  to Loopback. Another plugin's refusal stands. It needs Claude Code 2.1.326 or later, which the plugin
  now asks for (`engines`): an earlier build that doesn't know `tool.judge` refuses the whole mod. A block with
  no verdict, as when the classifier is unavailable, is still an update. Your own `autoMode.hard_deny`
  rules come through as prompts too while the plugin is on; a `permissions.deny` rule still blocks
  before the classifier. Claude Code marks the mods surface as early access.

- **It brings Loopback's MCP server.** `claude plugin install loopback --marketplace
  LoopBackTools/claude-plugin`, then `/mcp` and sign in to `plugin:loopback:loopback`. It connects to the
  hosted inbox, `https://app.loopback.tools/mcp`, unless its `mcp_url` option names your deployment's
  MCP server. The server signs in with OAuth only: an `Authorization` header of any kind, even an
  empty one, turns Claude Code's OAuth sign-in off, so the plugin can't carry a token, and a
  deployment that gives agents a token (`LOOPBACK_TOKENS`) can't use its server yet.
- **Its names.** Claude Code names the plugin's server `plugin:loopback:loopback` and its tools
  `mcp__plugin_loopback_loopback__*`. Every hook that calls Loopback calls that server, and every
  matcher, the allow list and the session's opening note name its tools so.
- **From 0.6 and earlier.** Remove the `loopback` server you added yourself (`claude mcp remove
  loopback --scope user`), then sign in to the plugin's. While yours is there, Claude Code connects it
  in place of the plugin's wherever both reach the same Loopback, and the hooks reach nothing. A
  session that starts with it there tells you so, with the command, at whichever scope it is.
- **A mod, beside the hooks.** The plugin needs Claude Code 2.1.326 or later, and runs a hooks module
  inside it, in place of the hooks before questions and after turns. A plan and a permission prompt still
  wait in settings hooks. Its state files and its reading of error sentences are gone.
- **When Loopback can't take a call, it says so and never blocks.** Not signed in, not connected, out
  of asks, no answer, or a call it couldn't take: one line, once in a session for each, and Claude Code
  asks in the terminal. A refusal is told by its code; a plan's is printed in its own words. Every call
  the mod makes is bounded, three seconds before a question and ten for the rest. "Stop hook failed" no
  longer shows after a turn.
- **Its calls carry a version** (`v`), and need a server that takes it: against an older one, plans and
  permission prompts stay in the terminal, and the plugin says once to update the server.
- **Plan mode.** The plan the agent would leave plan mode with is put to you as a review through
  `review_plan`. Your approval lets it go ahead, in the mode you choose. A request for changes sends
  it back to revise.
- **Permission prompts.** Every tool call Claude Code would ask permission for is a question with
  Allow and Deny through `ask_permission`, except `ExitPlanMode`, `AskUserQuestion` and Loopback's
  own agent tools.
- **Loopback's own agent tools are allowed** without asking, since they only reach the person. The
  five tools only the plugin calls (`review_plan`, `ask_permission`, `permission_denied`,
  `terminal_answered`, `session_project`) are not. In plan
  mode, where Claude Code asks permission for every call that isn't read-only, an agent's question
  reaches them as a question, not first as a permission ask.
- **Auto mode.** The same tools are allowed before Claude Code's own check (PreToolUse), so auto
  mode's classifier no longer blocks them, as it blocked an agent's update as unsanctioned
  communication. A call it would block is put to you as a permission prompt (0.8.2, above). One it
  blocks with no verdict comes to you as an update through `permission_denied`, "Auto mode blocked:
  <tool>", with the call's input and the reason. It asks nothing, and the block stands.
- **How they wait.** Both wait up to an hour alongside the terminal's own prompt, and the first
  answer wins.
- **Answered in the terminal first.** The ask closes in the inbox through `terminal_answered`. A
  plan approved there closes at once, "Approved in the terminal.". A permission prompt answered there
  closes when the agent's turn ends, "Closed when the agent's turn ended.", an interrupt and an API error
  among its ends: the main agent's, or a subagent's when its own does. Until then an Allow in the inbox
  reaches the next identical call in that turn, from the same directory. An ask closed so reaches
  nothing, and the same call again asks afresh. The plan and permission hooks pass the subagent they fire
  in (`${agent_id}`).
- **What leaves the machine.** Only what you're asked about. The inbox shows the plan and the tool
  call. Loopback names the project from `cwd`, its last folder, and it keeps a permission prompt
  apart from the same call in another directory. An agent names its own asks' project from the main
  checkout, so in a worktree or a subfolder a plan review or a permission prompt can land under
  another project than the agent's asks, until Claude Code can pass a hook a project worked out for
  it. The session and agent ids only keep each agent's asks apart, and the inbox shows
  neither. No tool's input is sent after it runs. Each call sends `v` and exactly these fields:
  - PermissionRequest on ExitPlanMode, to `review_plan`: `plan`, `planFile`, `session`, `agent` and
    `cwd`;
  - PermissionRequest on every other tool but AskUserQuestion, to `ask_permission`: `tool`, `input`,
    `session`, `agent` and `cwd`;
  - PermissionDenied, to `permission_denied`: `tool`, `input`, `session`, `agent`, `cwd` and `reason`;
  - a plan approved in the terminal, to `terminal_answered`: `{ event: "plan", session, agent, plan }`;
  - the main agent's turn ended, to `terminal_answered`: `{ event: "turn", session }`;
  - a subagent's turn ended, to `terminal_answered`: `{ event: "subagent_turn", session, agent }`.
- **The rest.**
  - The session's opening note says only three things: that you answer from the inbox, to reach you
    through Loopback's tools with the project, and how to tell when Loopback isn't connected.
  - The built-in question prompt is turned to `ask_question`, which takes the same `questions`, while
    Loopback takes asks, once in an agent's turn: any it asks after that is the terminal's.
  - A turn that ends with a question in the conversation is sent back once to ask it through
    Loopback, while Loopback takes asks and unless the turn put a question to you already or you
    typed its prompt at the terminal.
- **Self-hosting.** A deployment behind a login installs the plugin with its own `mcp_url`. One
  behind tokens adds Loopback's MCP server with the agents token, without the plugin, until it can
  sign agents in with OAuth.
- **Diagrams edited together.** An open thread has a room: the people reading it see each other's
  pointers and edit its Mermaid diagrams together, and a reply carries the diagrams as they were
  edited. The Worker exports the server's `Room` and declares it as a SQLite Durable Object beside
  `Space` and `Person`, so the next deploy adds it. Graphviz is gone: a dot diagram shows its
  source and draws nothing. The page's policy narrows with it, to no `'wasm-unsafe-eval'` and no
  `worker-src`.

For hosts built on `@loopbacktools/inbox` and `@loopbacktools/app`:

- `Inbox` takes a `header`, drawn at the top of the list. The app's header goes there: the wordmark,
  notifications and the person's menu, which holds Connect an agent and Sign out.
- `Section` is a heading over its content; a dangerous one has a red edge.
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
