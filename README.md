<p align="center">
  <img src="docs/assets/logo.svg" alt="" width="96" height="96">
</p>

<h1 align="center">Loopback</h1>

<p align="center">A human-in-the-loop inbox for coding agents.</p>

<p align="center">
  <a href="https://github.com/LoopBackTools/loopback/actions/workflows/ci.yml"><img src="https://github.com/LoopBackTools/loopback/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue.svg" alt="Licence: MIT"></a>
</p>

When an agent needs a decision, a preference or your sign-off, it asks through Loopback instead of
guessing, or stopping in a terminal you are not watching. The ask appears in a live web inbox. You
answer there, and your reply comes back to the agent as the result of its tool call, so it carries
straight on.

Loopback is an MCP server on Cloudflare Workers, run on your own Cloudflare account as one Worker:
it serves agents, the API and the inbox itself, and holds every inbox in a Durable Object of its
own.

## Features

- **Questions, reviews, actions and updates.** Agents ask questions, with or without choices, show
  you work for a verdict (copy, a plan, code, a diff, a screenshot), ask you to do something outside
  the inbox, and tell you what you'd want to know without waiting on you.
- **Ways to reply that fit the ask.** Answer (pick choices, write your own words, or both), approve,
  request changes with notes on the parts you mean, ask a question back, mark an action done or say
  why you can't, or dismiss.
- **Agents wait as long as you need.** A call waits for your reply, kept alive by progress updates,
  however long you take.
- **One inbox for every project.** Each ask names the project it comes from, so agents in many
  repositories share one inbox.
- **Nothing lost.** Asks and replies live in SQLite. A call retried after a dropped connection
  rejoins the ask it opened, and a reply waits for the agent that asked.
- **A live inbox.** Grouped by whose turn it is, updated as agents ask, with keyboard shortcuts and
  opt-in notifications.
- **Claude Code plugin.** Routes every question Claude Code has for you to Loopback, without your
  having to ask it to.
- **Spec-first API.** The REST API, event socket and MCP tools are defined once in TypeSpec, and
  the server's routes and tools are generated from it, with a typed client for building your own
  inbox.
- **Friends in your inbox.** Give each person tokens of their own. Each person's asks are theirs
  until they share one, with everyone, with groups of people or with people by name, who can ask
  back on it and decide it when its asker lets them.

## Tools

| Tool             | What it does                                                                            |
| ---------------- | --------------------------------------------------------------------------------------- |
| `ask_question`   | Asks you up to six questions, each optionally with choices, answered together.          |
| `request_review` | Shows you work for your verdict: approve, request changes with notes, or ask back.      |
| `request_action` | Asks you to do something outside the inbox: you mark it done, or say why you can't.     |
| `send_update`    | Tells you something you'd want to know, which needs no answer.                          |
| `update_ask`     | The agent's next move on an ask it opened: answer what you asked back, or revise it.    |
| `close_ask`      | Closes an ask that no longer needs you, saying why.                                     |
| `search_asks`    | Finds what you already decided, and what is still open, across your asks.               |
| `read_ask`       | Reads one ask in full, with its thread.                                                 |
| `create_upload`  | Hands out a one-time upload command for an image or a video to show you.                |
| `open_inbox`     | Gives the address of your inbox, or of one ask in it, so the agent can open it for you. |

Five more are for the Claude Code plugin: `review_plan` and `ask_permission` put plan mode's plan and
Claude Code's permission prompts to you in the inbox, `terminal_answered` closes their asks once
Claude Code's own prompt was answered first, `permission_denied` tells you of a call auto mode
blocked, and `session_project` names the project a session's plans and prompts are filed under.
Loopback tells agents when to use each tool, so asking an agent to "show me the copy" or "check with
me before you pick" is enough.

## Quick start

You need a Cloudflare account with R2 enabled, Node 24.22 or later (or 22.23 or later), and pnpm 11.
Loopback deploys with [`cf`](https://developers.cloudflare.com/cf/), Cloudflare's CLI, which is in
beta; `pnpm install` installs it for you.

```sh
git clone https://github.com/LoopBackTools/loopback.git
cd loopback
pnpm install
pnpm exec cf auth login
export CLOUDFLARE_ACCOUNT_ID=<your account id>
printf 'LOOPBACK_TOKENS={"owner":{"inbox":"%s","agents":"%s"}}\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > ~/loopback.secrets
pnpm run deploy --secrets-file ~/loopback.secrets
```

The deploy creates one Worker, `loopback`, which holds your inbox, with your tokens as its secret,
and an R2 bucket for its images, `loopback-files` (`<name>-files` under another name). It needs
`CLOUDFLARE_ACCOUNT_ID`, so it reads and changes that account and no other; keep it exported, as
above, for every `cf` command in this README too.

Two settings change what it deploys, and each is set on every deploy, as `CLOUDFLARE_ACCOUNT_ID` is.
On Workers Paid, set `LOOPBACK_PLAN=paid`. Unset, it deploys for Workers Free, where a blocking
question waits ten minutes, then asks the agent to call again ("Free or Paid", below). Set
`LOOPBACK_NAME` to run it under another name, beside another deployment on the same account ("Move
or remove").

Before it reads the account, the deploy checks that the install is the release `test/release.test.ts` pins.
Then it prints what the account holds and what it is about to do: the bucket it keeps or provisions,
where the tokens come from, and what changes from the version running now, such as `LOOPBACK_PLAN`
going from `paid` to `free`. `pnpm run deploy --dry-run` stops there, after building with
`cf deploy --dry-run`, which lists the bindings. It needs no secrets file: on a first install with
no tokens, it shows the plan and says the real deploy needs them. The deploy takes `--dry-run` and
`--secrets-file <file>` (or `--secrets-file=<file>`), and refuses any other argument rather than
deploy for real. After `cf deploy` it reads the account again, and stops with a report if the Worker
doesn't hold the spaces, bind the bucket it kept, and still have its tokens.

Open the `workers.dev` URL the deploy printed, and sign in with the `inbox` token from
`~/loopback.secrets`; the `agents` token is for your agents ("Connect an agent", below). Keep both
somewhere safe, such as a password manager, then delete the file. Each token must be at least 32
characters, and it only ever travels in the `Authorization` header, which Cloudflare keeps out of
its logs.

Later deploys keep the tokens, so `pnpm run deploy` is enough, and the check after it confirms the
Worker still has them. Always deploy with it, never with a bare `cf deploy`: it reads the account
first, keeps the bucket your images are in, and refuses an install it can't carry on from.

## Give someone access

`LOOPBACK_TOKENS` gives each person two tokens: `inbox`, which they sign in to their inbox with, and
`agents`, which their agents connect with. To let a friend in, add them with two tokens of their
own, each from `openssl rand -hex 32`, and deploy with the file again:

```sh
LOOPBACK_TOKENS={"owner":{"inbox":"<token>","agents":"<token>"},"ada":{"inbox":"<token>","agents":"<token>"}}
```

Each person's asks are kept apart, in a store of their own: their agents' asks are theirs, and no
one else sees one until they share it, with everyone, with groups of the people `LOOPBACK_TOKENS`
names, which any of them can make from Groups in the inbox's account menu, or with up to a hundred
of those people by name; a name `LOOPBACK_TOKENS` doesn't give is refused with 422
`audience.unknown_person`. Whoever it is shared with can ask back on it, and answer it only if its
asker lets them decide. Only the inbox token answers, shares or changes a group: an agent's is
refused with 403 `reply.not_a_person`, so an agent can't approve its own plan or allow its own tool
call. A map Loopback can't trust (empty, a person without both tokens, a token under 32 characters,
one character repeated, a person's two tokens the same, or two people sharing one) is refused before
anything is deployed, naming the person and never the token.

To take someone's access away, delete their entry and deploy again: their tokens stop working and
their sockets close, but everything their agents asked stays, the asks they shared still listed for
everyone they reached, and they keep their place in every group. Then remove them, by the name
`LOOPBACK_TOKENS` gave them, with the deploy's settings and credentials:

```sh
pnpm remove-person ada
```

Everything their agents asked goes, the asks they shared among them, with their images, their place
in every group and the marks they made. Their replies on other people's asks stay. Run it again if it
stops partway: it finishes what a run left.

## Move or remove

A deploy that stops partway finishes when you run it again: it reads what the account holds before
it plans. It refuses an install it can't carry on from, and says why.

**Under another name.** Set `LOOPBACK_NAME` on every deploy to run a deployment as `<name>`, beside
another on the same account.

**Remove it.** The Worker is `loopback`, or the name you deployed it under (`LOOPBACK_NAME`), and
its images are in the bucket `<name>-files`: `loopback-files` unless you named it. The deploy
printed both, in "After the deploy, loopback holds Space, holds Person, binds <bucket>, and has its
tokens".

Delete the Worker first. It deletes every ask in it. `cf` asks you to confirm; with no terminal to
ask, as in a script or an agent, it aborts unless given `--force`:

```sh
name=${LOOPBACK_NAME:-loopback}
pnpm exec cf workers delete "$name"           # asks you to confirm
pnpm exec cf workers delete "$name" --force   # with no terminal
```

It prints nothing when it's done. Once it's gone, `pnpm exec cf workers list` doesn't list it, and
its `workers.dev` URL answers 404.

Then empty the bucket and delete it. A bucket that still holds images can't be deleted. Skip
`bulk-delete` when there are no keys:

```sh
bucket="${LOOPBACK_NAME:-loopback}-files"
keys=$(pnpm exec cf r2 objects list --bucket-name "$bucket" | jq -c 'map(.key)')
[ -z "$keys" ] || [ "$keys" = "[]" ] || pnpm exec cf r2 objects bulk-delete --bucket-name "$bucket" --body "$keys"
pnpm exec cf r2 buckets delete "$bucket"
```

With no terminal, add `--force` to `bulk-delete` and to `buckets delete`, as for the Worker. An empty
`keys` means the list failed, and `cf` said why above it. The list comes a page at a time, so repeat
the `keys=` and `bulk-delete` lines until `keys` is `[]` before you delete the bucket. Once it's gone,
`pnpm exec cf r2 buckets list` doesn't list it.

## Deploy button

Once our packages are on npm, a Deploy to Cloudflare button will install Loopback from the
repository alone, with no clone: the repository's root is the Worker, its inbox and everything it
builds, so there is nothing else to fetch. Until then, deploy with the Quick start above. There is
no button yet.

## Serve the inbox elsewhere

By default the Worker serves our inbox from its assets. To serve the API alone, with a front end of
your own on an origin of your own, set `LOOPBACK_INBOX_URL` to that origin on every deploy:

```sh
LOOPBACK_INBOX_URL=https://inbox.example.com pnpm run deploy
```

The Worker then carries no assets, answers CORS for that origin only, and links to `/w/<space>` and
`/w/<space>/asks/<id>` on it. Any front end that serves those paths works with those links: build it
on `@loopbacktools/client`, or on the OpenAPI document in any language ("Build your own inbox",
below). Our inbox and app are an optional layer on the client, and serve those paths as they are.

Serve that page under a content security policy, as the Worker serves its own (`public/_headers`):
the inbox's own, `INBOX_POLICY` from `@loopbacktools/inbox/policy`, which `policyProblems` checks a
served header against. Agents write what the inbox shows, and
a markdown image or a Mermaid diagram can name any address for the browser to fetch: without the
policy, opening the ask tells the host the agent chose your IP address and when you read it. With
the API on the Worker's origin, `connect-src` names that origin and its `wss:` address, and
`img-src` and `media-src` name the Worker's origin too, as images and videos are read from its API.

## Free or Paid

Loopback is built to run on Cloudflare's Workers Free plan, which holds each request to 10 ms of
CPU. Most of its requests take 2 to 9 ms. The first request a fresh isolate serves, and a blocking
question, take 20 to 65 ms: a copy held to 10 ms on Workers Paid let every one of them through,
but Free itself hasn't been measured. A deployment says which plan it is on with `LOOPBACK_PLAN`
when it is deployed:

```sh
LOOPBACK_PLAN=paid pnpm run deploy
```

Set it on every deploy: a deploy without it is for Free, and says so. The two differ only in how long
an agent's call waits for you: on Free, 10 minutes, after which the agent is told to call again with
the same arguments, which picks up the same question; on Paid, until you answer.

To check that a change fits Free, deploy a copy held to Free's 10 ms of CPU per request, drive it
with an agent's traffic, and read back what each request cost:

```sh
pnpm exec cf deploy --mode cpu-check --secrets-file ~/loopback.secrets
LOOPBACK_URL=https://loopback-cpu-check.<your-subdomain>.workers.dev \
  LOOPBACK_AGENTS_TOKEN=... LOOPBACK_INBOX_TOKEN=... node scripts/cpu-check.ts
CLOUDFLARE_ACCOUNT_ID=<your account id> \
  node scripts/cpu-report.ts loopback-cpu-check <when the check began>
```

The copy is a Worker of its own, `loopback-cpu-check`, with its own inbox and its own bucket,
`loopback-cpu-check-files`, which its first deploy provisions. `pnpm run deploy` refuses `--mode`,
since it deploys the live Worker. Delete the copy afterwards, then empty and delete its bucket as in
"Remove it" above, with `bucket=loopback-cpu-check-files`:

```sh
pnpm exec cf workers delete loopback-cpu-check
```

## Connect an agent

### Claude Code

Add Loopback's MCP server, for every project, with your own `agents` token from `LOOPBACK_TOKENS` in
the environment variable `LOOPBACK_TOKEN`. Never give an agent your `inbox` token, which answers for
you:

```sh
claude mcp add --scope user --transport http loopback https://<your-worker>/mcp \
  --header "Authorization: Bearer $LOOPBACK_TOKEN"
```

The Claude Code plugin, which routes every question the agent has for you to Loopback without your
having to ask it to, can't connect to this deployment yet: it brings its own MCP server, which signs
in with OAuth only, and a deployment behind tokens has no OAuth sign-in. Don't install it beside the
server above, whose tools its hooks don't call. A deployment behind a login signs agents in with
OAuth, and there the plugin is the whole install ("Agents sign in with OAuth" in the
[hosting guide](docs/hosting.md)). The plugin has its own repository,
[`LoopBackTools/claude-plugin`](https://github.com/LoopBackTools/claude-plugin), whose README
explains what it does. Or let the agent connect itself: every deployment serves `/llms.txt`, which
tells an agent how to connect to that deployment, for the way its agents sign in, and how to use
Loopback once it has.

### Any MCP client

Loopback serves MCP over Streamable HTTP at `/mcp`, authenticated with your `agents` token as a
bearer header. Most clients take a configuration like this:

```json
{
	"mcpServers": {
		"loopback": {
			"type": "http",
			"url": "https://<your-worker>/mcp",
			"headers": { "Authorization": "Bearer <your-agents-token>" }
		}
	}
}
```

Behind a login, through the JWT gate, agents sign in with OAuth instead and need no token in their
configuration: [`docs/hosting.md`](docs/hosting.md) explains it.

A call that brings your reply waits for it, which can take minutes. Loopback sends a progress update
every 25 seconds to keep the call alive, so a client that resets its timeout on progress, as Claude
Code does, waits as long as it takes; one that caps tool calls at a fixed timeout needs that limit
raised.

A client that declares MCP's Tasks extension (`io.modelcontextprotocol/tasks`) needn't wait.
`ask_question`, `request_review` and `request_action` answer it at once with a task, which it checks
until you reply, so the agent carries on meanwhile. Each check is held up to 30 seconds while you
haven't replied, and ends the moment you do, so the agent hears your reply at once and nothing is
written while it waits; so does `update_ask` when its move hands the
turn back to you, and `send_update`, whose task ends with your first reply to the update, if any.
So does `read_ask` of a permission prompt the plugin put to you. The other tools answer at once.

Every tool answers in text, with no `outputSchema` and no `structuredContent`: a reply is what you
said, in words, naming the ask; `create_upload` is the command that uploads the file; `open_inbox`
is the address alone.

## How it works

The Worker's edge authenticates each request and calls the core, which is in the same Worker,
in-process. The core hands it to a Durable Object, which holds asks, their threads and the connected
inboxes in SQLite, and keeps images in R2: each person's own `Person` store, for their agents' asks,
or the workspace's `Space` store, which holds its groups and what is shared with whom. Agents reach
the Worker through MCP; the inbox through a REST API and an event socket. The edge and the core are
`@loopbacktools/server`, whose routes and MCP
tools are generated from one TypeSpec contract, `@loopbacktools/contract`.
[`docs/architecture.md`](docs/architecture.md) explains how it fits together.

## Build your own inbox

Build a front end of your own on `@loopbacktools/client`: the REST calls, the live event socket and
the inbox's state, with a promise API for any framework and an Effect service. It knows nothing of
React or of our inbox. For a client in any language, the API is described by an OpenAPI document,
served at `/api/v1/openapi.json`. Serve it with the API alone ("Serve the inbox elsewhere", above),
and the Worker links to it.

Our inbox is two optional layers on the client, to use as much of as suits you. `@loopbacktools/inbox`
is React components, to render inside an app of your own: it reads and answers through the client
you hand it, and moves between asks through your routes. `@loopbacktools/app` is the whole web app
around them, composed with your own sign-in and workspaces: the inbox, its header, routing and the
page on connecting agents. It is what this Worker serves.

The server (with the contract), and the client, inbox and app, are built in
`LoopBackTools/loopback-server` and `LoopBackTools/loopback-ui`, and published to npm as
`@loopbacktools/*`; this installs their releases at exact versions, each held to its pin.

## Bring your own login

Instead of tokens, the Worker can take JWTs from any login that issues them: your own, Better Auth,
Auth0, WorkOS or Clerk. Set `LOOPBACK_JWKS_URL` and the other JWT settings in the environment of
every deploy, in place of `LOOPBACK_TOKENS`, and agents sign in with OAuth, with no token to
configure. The inbox the Worker serves signs in with a pasted token, so behind a login it serves the
API alone, and the deploy refuses the JWT settings without `LOOPBACK_INBOX_URL`, your own inbox's
origin. [`docs/hosting.md`](docs/hosting.md) explains the settings.

## Hosting for many people

One deployment can serve many tenants. Point its JWT gate at any login that issues JWTs, and each
token's claims name the space it opens and the person; every space is its own Durable Object, and
agents sign in with OAuth. [`docs/hosting.md`](docs/hosting.md) explains how.

## Development

```sh
printf 'LOOPBACK_TOKENS={"you":{"inbox":"%s","agents":"%s"}}\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .dev.vars
pnpm dev              # the Worker and the inbox, with hot reload
pnpm test             # the Worker in the Workers runtime, the inbox, the deploy and the release check
pnpm lint             # oxlint
pnpm typecheck
pnpm format           # oxfmt
```

| Path                       | What it is                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `src/worker.ts`            | The Worker: `createEdge` from `@loopbacktools/server`, with the core reached in-process.                      |
| `src/settings.ts`          | The settings that choose the gate, and where the inbox is, with the messages a bad one is answered by.        |
| `src/web`                  | The inbox this Worker serves: `@loopbacktools/app` on `@loopbacktools/client`.                                |
| `cloudflare.config.ts`     | The Worker's config: `Space`, `Person` and `Room`, the `FILES` bucket, its settings, and the inbox as assets. |
| `scripts/deploy.ts`        | `pnpm run deploy`: checks the install, reads the account, then one `cf deploy`.                               |
| `scripts/remove-person.ts` | `pnpm remove-person <name>`: removes someone taken out of `LOOPBACK_TOKENS`, through the core.                |

## Contributing

Issues and pull requests are welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) covers setting up, the
checks a change has to pass, and changing the API.

## Security

Please report vulnerabilities privately, as [`SECURITY.md`](SECURITY.md) describes, not in a public
issue.

## Licence

[MIT](LICENSE)
