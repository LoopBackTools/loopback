# Architecture

```
 agent (Claude Code, …)              browser, or any frontend on the client
      │  MCP over HTTP                      │  REST + WebSocket
      ▼                                     ▼
 ┌────────────────────────── Worker: loopback ────────────────────────────┐
 │ edge (createEdge, @loopbacktools/server/edge)                           │
 │ routes and MCP tools generated from the contract · gate: LOOPBACK_TOKENS │
 │ or JWT → { space, actor } · /mcp · /api/v1/* · /api/v1/events · /llms.txt│
 │ · the inbox, as assets                                                  │
 │            │ exports.Core, in-process (Workers RPC)                     │
 │            │ CoreRpc: the contract's operations by id, the agent's      │
 │            │ operations (with a wait and a progress callback),          │
 │            │ fetch (event sockets, by ticket), erase, revision          │
 │            ▼                                                            │
 │ core (@loopbacktools/server/core) · Core: one runtime per environment   │
 └───────────────┬──────────────────────────────┬──────────────────────────┘
                 ▼ RPC                           ▼
         Space Durable Object (SQLite)       R2 (images, FILES)
         asks, threads, upload tickets,
         waiting agents, connected inboxes
```

The Worker is `src/worker.ts`: the edge, with the core reached through the Worker's own `Core`
export. The runtime binds each entrypoint a Worker exports, so no binding names the Worker and no
call crosses to another one. The edge and the core are built and released by the server
(`@loopbacktools/server`), on the contract (`@loopbacktools/contract`); the inbox is
`@loopbacktools/app` on `@loopbacktools/client`. This repository holds what is this deployment's
own: its settings (`src/settings.ts`), its config and its deploy. It is built on the releases in
`vendor/`, pinned in `vendor/SOURCE`, and `test/release.test.ts` fails when an install is not those
releases; `pnpm run deploy` runs it before anything else. It holds our packages, their own
dependencies and their peers, but not what those depend on in turn: the transitive dependencies
bundled into the inbox (shiki, mdast-util-to-hast and others) resolve per deployment, from this
repository's lockfile, and may differ from the builds `loopback-ui` tested.

This repository's own code has two parts, each built on our packages and on nothing of the other's,
and the root architecture test (`scripts/architecture.test.ts`) holds each rule:

```
src/worker.ts, settings.ts, inbox-origin.ts  →  @loopbacktools/server/edge, /core
src/web                                      →  @loopbacktools/app, inbox, client, contract
```

## Asks

An **ask** is what an agent needs from a person: a question, work to review, or a briefing. It is a
short thread. The agent's opening turn is the prompt; after that, the person's replies and the
agent's answers take turns, a turn being one entry or, for an agent answering a briefing, one entry
per point. An ask is `awaiting_human`, `awaiting_agent` (the agent owes an answer: to a question
asked back, or on a briefing's points) or `closed`. Every reply to a question or review except a
follow-up question closes it.

A **briefing** is points the agent explains, numbered `1`, `2`, `3` straight through its sections,
for the person to reply on one at a time. Their reply (`responded`) names points, each with words,
resolved, or both; the agent then owes an answer on every point written on and left unresolved, and
gives one thread entry per point, which may break the point into sub-points (`3.1`, then `3.1.2`,
three levels at most). Resolving a point resolves everything beneath it; writing on a point beneath
a resolved one reopens it. The briefing closes once every point is resolved, and the person may
dismiss it even while it is the agent's move. Where each point stands is never stored: one pure
fold, `foldBriefing` in the contract package, reads it from the prompt and thread, and the server
validates with the same fold every inbox renders with.

## Spaces and the gate

Everything lives in a **space**: one `Space` Durable Object, addressed by name. The only part of
Loopback that decides who a request is from, and which space it opens, is the `Gate` service:

```ts
class Gate extends Context.Service<
	Gate,
	{
		readonly authenticate: (request: Request) => Effect.Effect<Access, Unauthorized>;
		readonly authorizationServers: Effect.Effect<ReadonlyArray<string>>;
	}
>()("loopback/Gate") {}
```

The gate is the edge's, and the core believes the caller it is told. It is not a separate Worker:
the edge reaches it in-process, and it has no route or URL. It is still a named entrypoint, `Core`,
which another Worker on the same account can bind and call as any caller, so the boundary is the
account: whoever can deploy a Worker to it is trusted. The deployment's settings choose between two
gates. The token gate reads
`LOOPBACK_TOKENS`, a map from each person to their token, and opens the deployment's one space as
the person whose token it is; every entry is compared in constant time, all of them every time. The
JWT gate opens a space per tenant behind any login that issues JWTs: a token signed by
one of the login's keys opens the space a configured claim names, as the person in `sub`, and MCP
clients discover the login through the gate's `authorizationServers`. One deployment then serves
every tenant, each in its own Durable Object. [`hosting.md`](hosting.md) explains how to set it up.

A host composes the shared edge with its own gate, limits and metering, as `createEdge` takes them as
ports; the core's RPC is `@loopbacktools/server/rpc`. Inside the core, the domain knows nothing
else, the space (the `Space` object and its operations) knows only the domain, and the server's
architecture test fails its build if any of it reaches outward.

## The contract

`@loopbacktools/contract` holds the single definition of every shape Loopback speaks, in TypeSpec: the
REST operations a frontend uses, the operations an agent calls, the frames the event socket sends,
and the messages each carries. From it the server generates, and releases inside `@loopbacktools/server`:

- the Hono routes, the MCP tools and the zod validators both use, each tool named by its operation
  id, titled by its summary and described by its doc, word for word;
- the OpenAPI document, served at `/api/v1/openapi.json`.

A change to the contract is made in the server's repository, `LoopBackTools/loopback-server`, which
freezes each revision of it. This repository takes the release.

## The edge and the core

Both are written in Effect, and run in one Worker. The edge checks who is calling and hands each operation to the core, with
the caller (`{ space, actor }`) as the first argument. The inbox's operations go straight through:
the core answers each with the status and body the contract declares. The agent's go to the core's
agent operations, which wait for the person and answer in the words agents are given, the same
through every edge. A failure the core can't answer is thrown back over RPC, logged where it
happened, and the edge answers it as an incident to quote.

**What crosses to the core** is its RPC, `CoreRpc`, typed with the contract's messages only:
the contract's operations by id, `askQuestion` and the other agent operations with a `Wait` (a
budget, a keep-alive and a progress callback, which is a stub back into the edge), `createUpload`,
`fetch` for an inbox's socket by ticket, `erase` for a host removing a tenant, and `revision`.

**One deploy, no skew.** The edge and the core are one Worker, so they are always the same release:
no deploy order, and no edge that is newer than its core. A host that runs a core of its own as a
separate Worker keeps the server's check: an edge newer than its core asks again for three seconds,
then answers 503 `core.retry_later`.

**Builds** are compared inside the core only: it calls each space as its own code, revision and
build, and a space on older code restarts onto newer. The edge names its own build on every answer,
for the inbox to notice it was updated.

A space's operations run inside its Durable Object and cross RPC as their `Exit`, encoded as JSON,
so a typed error raised in the object arrives intact in the core.

## Getting a reply to the agent

People take minutes to reply, and a call waits for them. `ask_question`, `request_review`,
`send_briefing`, `answer_follow_up` and `answer_briefing` hold their request open while the core waits
on a **wait socket**: a WebSocket from the core to the space at `/wait/<askId>`, which the space
accepts with the hibernation API. The space holds no timer and no request for the wait, so it can
sleep while the agent waits. When a reply lands, the space wakes and sends the socket one frame,
`reply`; the core then takes the reply with an RPC. Every 25 seconds the core pings the socket, which
the space's auto-response answers without waking it, and calls the edge's progress callback, which
sends an MCP progress notification, keeping clients' idle timers from giving up. A socket dropped
under a wait, by a restart or by the space moving onto new code, is opened again.

The core marks a reply delivered only once its own call has it, so a wait whose caller has gone
leaves the reply for the caller's retry: the edge's progress callback rejects once its client has
gone, and the core stops waiting at its next lap. Each lap costs about a millisecond of CPU, so a
deployment on Workers Free ends a wait after ten minutes with "no reply yet: call again with the same
arguments", and the call again rejoins the ask; on Paid a wait lasts until the reply. The wait's
budget is the edge's, which knows its plan and its clients.

A client that declares the MCP Tasks extension doesn't hold a request open: `ask_question`,
`request_review` and `send_briefing` answer it at once with a task, `<operation>:<askId>:<turn>`,
which it polls until the reply. The core keeps the task, since it is the ask and the agent's turn on
it, so the edge stores nothing; a task is bound to the caller's space. These three tools publish no
`outputSchema` and return no `structuredContent`, whichever way they answer: the reply is JSON text.

Everything is stored in SQLite. The core's calls into a space are retried on a fresh
stub when Cloudflare marks a failure retryable, as a reset by a deploy is, and the operation is safe
to run twice; a reply is not, so a refused one is the inbox's to send again. While a wait socket is
open, the ask shows **agent waiting** in the inbox; when the last one closes, it shows at once that
the agent has gone. Replying is still possible, and the reply is
kept.

A retried call (the same question or review, from the same client and project) **rejoins** the ask
it opened, as long as an agent followed it within the last hour and it is still open or holds a
reply that never reached the agent. A dropped connection therefore never duplicates an ask or loses
a reply, while the same question asked again days later opens a fresh one.

## The inbox

The event socket (`/api/v1/events`) sends a snapshot of the space when it connects, then every
change. Browsers cannot set headers on a WebSocket, so an inbox first asks for a one-time ticket
(`POST /api/v1/events/tickets`, with its token in `Authorization`) and offers that as a subprotocol.
A ticket is spent on use and lapses within a minute, so the copy Cloudflare logs with the upgrade is
of no use; the token itself never leaves the header, which Cloudflare redacts. A client that can set
headers may instead send `Authorization` with the upgrade.
`@loopbacktools/client` wraps the REST calls and the socket, reconnects with backoff, and folds events
into an inbox state with a pure reducer. The web inbox, `@loopbacktools/inbox`, is built only on it: its
state is kept per client, so handing it another client follows another space, and which ask is
open is the host's to keep. `@loopbacktools/app` is the app around it, routed by path, which every
deployment composes with its own sign-in and workspaces; `src/web` composes it with a token
sign-in. The edge hands an inbox's socket to the core with the ticket, and the core spends it.

## Images

`create_image_upload` mints a single-use ticket, valid for fifteen minutes, for one image type. The agent
uploads with `PUT` to the ticket's URL, which needs no credentials. The bytes stream into R2 at
exactly their declared length, so the size limit holds whatever the client claims. A review can show
only images its space holds.
