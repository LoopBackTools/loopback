# Architecture

```
 agent (Claude Code, …)              browser, or any frontend on the client
      │  MCP over HTTP                      │  REST + WebSocket
      ▼                                     ▼
 ┌────────────────────────── Worker: loopback ────────────────────────────┐
 │ edge (createEdge, @loopbacktools/server/edge)                           │
 │ gate: LOOPBACK_TOKENS or the JWT settings (src/settings.ts)             │
 │ · the edge's paths (WORKER_FIRST), /api/* and /.well-known/* · the      │
 │ inbox, as assets, for every other path                                  │
 │            │ exports.Core, in-process (Workers RPC)                     │
 │            ▼                                                            │
 │ core (@loopbacktools/server/core)                                       │
 └───────────────┬──────────────────────────────┬──────────────────────────┘
                 ▼ RPC                           ▼
  Person, Space and Room Durable Objects (SQLite)  R2 (images, FILES)
```

This repository is one Worker, composed from packages built elsewhere: the edge and the core are
`@loopbacktools/server`, on the contract (`@loopbacktools/contract`), and the inbox is
`@loopbacktools/app` on `@loopbacktools/client`. What is this deployment's own is its settings, its
config, its deploy, the sign-in of its inbox, and the page that inbox is served in. Asks, the
contract, the edge and the core, how a reply reaches a waiting agent, the event socket and uploads
are the server's, and its docs describe them: `docs/architecture.md`, `docs/agent-tools.md` and
`docs/versioned-messages.md` in
[`LoopBackTools/loopback-server`](https://github.com/LoopBackTools/loopback-server).

## One Worker, the core in-process

`src/worker.ts` is the Worker: `createEdge` with this deployment's ports, and the core's `Core`,
`Space`, `Person` and `Room` exported beside it. `Room` is a live thread's room, where the people
reading it see each other and edit its diagrams together, which a person's store holds as a facet. The edge reaches the core through the Worker's own `Core`
export, in-process: the runtime binds each entrypoint a Worker exports, so no binding names the
Worker and no call crosses to another one. The edge and the core are one deploy, so they are always
the same release, with no deploy order and no skew between them.

`Core` is still a named entrypoint, which another Worker on the same account can bind and call as
any caller: the boundary is the account, and whoever can deploy a Worker to it is trusted.
`pnpm remove-person` relies on that (below).

## Its settings

`src/settings.ts` reads the Worker's settings, and the deploy reads the same file before it deploys
anything, so both refuse with the same words, which name a setting and never a token:

- **Who may use it.** `LOOPBACK_TOKENS` chooses the token gate, which opens the deployment's one
  space to the people it names, each with an inbox token and an agents token. `LOOPBACK_JWKS_URL`
  and the other JWT settings choose the JWT gate, which opens a space per tenant behind a login
  ([`hosting.md`](hosting.md)). Both, or neither, is a Worker that answers every call 500, saying
  why; the deploy refuses it first.
- **Where the inbox is.** Unset, `LOOPBACK_INBOX_URL` leaves the inbox on the Worker's own origin,
  served as its assets; set, the Worker serves the API alone and links to that origin, through the
  server's `inboxOriginOf`. The inbox served here signs in with a pasted token, so the JWT gate
  needs `LOOPBACK_INBOX_URL`, and the deploy and the config refuse it without one.
- **Its Workers plan.** `LOOPBACK_PLAN` is read by `planOf`: `paid` gives a blocking call a wait
  until the reply, and anything else fits Workers Free's 10 ms of CPU per request (README, "Free or
  Paid").

`cloudflare.config.ts` declares the Worker from the same settings. The Cloudflare plugin keeps the
Worker from loading any file the config imports (`test/dev.test.ts`), so the config reads what it
needs through the server's packages, and keeps its own copy of the plan's rule and the JWT settings'
names, which `test/config.test.ts` and `scripts/plan.test.ts` hold to `src/settings.ts`. The assets
hand the Worker every path the edge serves, as the server publishes them (`WORKER_FIRST`), and
everything under `/api/` and `/.well-known/`, so an API path the edge doesn't serve, or a client
probing for metadata, gets the Worker's JSON 404, not the inbox's page.

## The inbox and its page

`src/web` composes `@loopbacktools/app` with this deployment's session: the token pasted on the
sign-in page, which is kept only once whoami names it the person's own, and the one space it opens.
An agents token is refused at sign-in, and a browser that already held one is told so in this
deployment's words, which the app's `Session` port takes (`agentCredential`). A whoami that meets a
blip is asked again; only a refused token signs the page out.

The inbox draws what agents send as content, never runs it, and draws no outside image of an
agent's: a markdown image shows as its alt text. The page's content security policy is the second defence, for whatever the inbox might one
day draw: every page and file the Worker serves from its assets carries the inbox's own,
`INBOX_POLICY` from `@loopbacktools/inbox/policy` (`public/_headers`), and `pnpm dev` serves the
page under it too. The page's head is the one the app needs (`@loopbacktools/app/shell`'s
`checkHead`), and its base styles are the app's. `test/pages.test.ts` builds the Worker, serves it
as a deployment does, holds every page and file to that policy and head, then opens an agent's
update in headless Chrome: its Mermaid diagram draws, a dot diagram shows its source and draws
nothing, its outside image is not drawn, and one put in the page is refused before any request
leaves the browser.

## Removing a person

Behind tokens, removing a person's entry from `LOOPBACK_TOKENS` and deploying stops their tokens
being let in, and leaves everything their agents asked. `pnpm remove-person <name>` then calls the
core's `removePerson` once for the token gate's one space (`scripts/removal.ts`). It reaches the
deployed Worker's `Core` the way another Worker would: a Worker of its own (`scripts/remove-person/`),
run on the deployer's machine by the Cloudflare plugin and never deployed, binds that `Core`
remotely, with the credentials `cf` deploys with, or with `--dev` the one `pnpm dev` runs, and makes
the one call. It adds no route to the edge and reads no token map.

## The deploy

`pnpm run deploy` (`scripts/deploy.ts`) refuses settings no deploy could run with, then checks the
install is the releases `vendor/SOURCE` pins (`test/release.test.ts`, which reads it with the
server's `readSource` and holds every installed file to its pin). It then reads the account,
read-only, plans, prints what changes from the Worker's current version, runs one `cf deploy`, and
reads the account again to check what it holds. A deploy stopped partway finishes when run again.

The releases in `vendor/` are packed by `loopback-server` and `loopback-ui` from a clean commit. A
change to an API shape, to what the core does, or to the inbox's components is made there, and
vendored here. The install holds our packages, their own dependencies and their peers, but not what
those depend on in turn: the transitive dependencies bundled into the inbox resolve per deployment,
from this repository's lockfile.

## Its parts

This repository's own code has two parts, each built on our packages and on nothing of the other's,
and the root architecture test (`scripts/architecture.test.ts`) holds each rule, reading imports
through the reader every Loopback repository shares (`tools/architecture`):

```
src/worker.ts, settings.ts  →  @loopbacktools/server/edge, /core, /log
src/web                      →  @loopbacktools/app, inbox, client, contract
```

Nothing in `src` writes to the console, and only the tests import `@loopbacktools/server/release`.
`scripts/published.test.ts` holds the repository to what the server and the UI line publish: no
copy of the pin line's pattern, the edge's paths, the event socket's protocols or the refusals more
than one part answers, and nothing read from where a package keeps its build.
