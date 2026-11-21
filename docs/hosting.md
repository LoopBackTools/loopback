# Hosting Loopback for many people

One Loopback deployment can serve many tenants. Every space is its own Durable Object with its own
SQLite database, so tenants never share storage, and what decides which space a request opens is the
deployment's gate. The token gate opens a single space to the people `LOOPBACK_TOKENS` names, each
with two tokens of their own, one for their inbox and one for their agents. The JWT gate opens a
space per tenant behind any login that issues JWTs (your own, Better Auth, Auth0, WorkOS, Clerk,
Cloudflare Access), reading the space and the person from each token's claims.

Loopback ships no login of its own. People sign in to yours; Loopback checks what it issued.

## Point Loopback at your login

The JWT gate is chosen by its settings. None of them is a secret: set them in the environment of
every deploy, as you would `LOOPBACK_PLAN`, in place of `LOOPBACK_TOKENS`, and the Worker declares them
as plain text:

```sh
LOOPBACK_JWKS_URL=https://login.example.com/.well-known/jwks.json \
LOOPBACK_JWT_ISSUER=https://login.example.com \
LOOPBACK_JWT_AUDIENCE=https://loopback.example.com/mcp,https://loopback.example.com \
LOOPBACK_SPACE_CLAIM=org_id \
pnpm run deploy
```

| Setting                 | What it is                                                                       |
| ----------------------- | -------------------------------------------------------------------------------- |
| `LOOPBACK_JWKS_URL`     | Where your login publishes the keys it signs tokens with, as a JSON Web Key Set. |
| `LOOPBACK_JWT_ISSUER`   | The `iss` every token must carry. MCP clients are sent here to sign in.          |
| `LOOPBACK_JWT_AUDIENCE` | The `aud` values taken, comma-separated: your agents' `/mcp`, and your inbox's.  |
| `LOOPBACK_SPACE_CLAIM`  | The claim that names the space a token opens: an organisation or workspace id.   |
| `LOOPBACK_NAME_CLAIM`   | Optional. The claim holding the person's display name; `name` unless you say so. |
| `LOOPBACK_KIND_CLAIM`   | Optional. The claim that says whose a token is; `kind` unless you say so.        |

Set either `LOOPBACK_TOKENS` or the JWT settings, never both: the deploy refuses both, or a JWT
setting missing, before it deploys anything, with the words the Worker would answer with. A Worker
moving from tokens to a login has its `LOOPBACK_TOKENS` secret deleted first; the deploy says how.
The token gate keeps everything in one space, `default`, and the JWT gate opens the space a token's
claim names, so after the move that space, its asks and its images, is reached only by a token whose
space claim is `default`. Issue one for whoever should keep it, or the space is stranded.

Keep `CF_VERSION_METADATA` in the Worker, under that name. For a while after a deploy, a space can
go on running the code it started with while the new core calls it; with the core's version to
compare, such a space refuses the call and restarts onto the new code, and the core tries it again
([versioned messages](design/versioned-messages.md)). Every API response names the deploy in
`Loopback-Build`, which is how an open inbox learns that it can reload onto a newer one.

## What a token must carry

- A signature by one of the key set's keys, with EdDSA, ES256 or RS256. Unsigned tokens and shared
  secrets are refused.
- `iss`, `aud` and `exp`, checked against the settings and the clock.
- `sub`, the person. It becomes the actor Loopback records on what they ask and answer.
- The space claim, a non-empty string. A token without it is refused, never sent to a default space.
- The kind claim, `"person"`, on the person's own token, the one your inbox signs them in with. Only
  that token answers an ask, shares one or changes a group; any other value, or none, makes a token
  one of their agents', which can ask and read but is refused those with 403 `reply.not_a_person`,
  so an agent can't approve its own plan. `LOOPBACK_KIND_CLAIM` names the claim if your login calls
  it something else.
- The role claim, `role`, if your login has one: `owner` or `admin` may make and change the
  workspace's groups, and anyone else is a `member`.

**The kind claim depends on the client, never on the person.** Your inbox's token carries
`kind: "person"`, and an agent's never does. An agent signs in by OAuth with the same login, as the
same person, so a login that puts the claim on every token it issues someone makes each of their
agents a person too, able to answer its own asks. Put it only on tokens your login issues to your
inbox's own client, and never on a token it issues to any other client: the MCP clients your agents
sign in with are other clients. A login tells the two apart by client id, or by audience. By
audience, give your inbox an audience of its own, such as its address, and list it in
`LOOPBACK_JWT_AUDIENCE` beside your agents' `/mcp`, so the gate takes both:

```sh
LOOPBACK_JWT_AUDIENCE=https://loopback.example.com/mcp,https://loopback.example.com
```

Then issue `kind: "person"` only on tokens for `https://loopback.example.com`, and never on one for
`https://loopback.example.com/mcp`. Loopback can't see which client a token was issued to, so check
it once with a real token of each: `GET /api/v1/whoami` gives your inbox's token
`"credential": "person"`, and an agent's `"credential": "agent"`; and a reply sent with the agent's
token is refused 403 `reply.not_a_person`. The inbox's sign-in reads the same `credential`, and
turns an agent's token away.

Everyone whose token names a space is in the same workspace. Each person's agents' asks are theirs,
in a store of their own, until they share one with the workspace or with some of its groups; each
ask records whose agent raised it (`raisedBy`), and each reply records who gave it (`by`). An
expired token is refused with a message saying so, so a client knows to refresh it. If the key set
cannot be fetched, the request fails as a fault, not a refusal.

## Agents sign in with OAuth

With the JWT gate, Loopback is an OAuth protected resource, as the MCP specification asks. A refused
request carries a challenge naming its protected resource metadata (RFC 9728):

```
WWW-Authenticate: Bearer realm="loopback", resource_metadata="https://loopback.example.com/.well-known/oauth-protected-resource/mcp"
```

That document names your issuer as the authorization server, so an MCP client goes there to sign the
person in. Your login then needs to be an OAuth 2.1 authorization server: authorization server
metadata, PKCE with `S256`, client registration through Client ID Metadata Documents (or dynamic
client registration), and tokens issued for the resource the client asks for, so `aud` is
`https://<your deployment>/mcp`. Agents connect with no token to paste:

```sh
claude mcp add --scope user --transport http loopback https://loopback.example.com/mcp
claude plugin install loopback --marketplace LoopBackTools/loopback
```

then sign in with `/mcp` in Claude Code. The plugin holds only hooks, so it needs nothing for OAuth.
The deployment's `/llms.txt` says the same to agents: it is written for the way the gate signs agents
in, so an agent reading it on a JWT-gated deployment is told to use OAuth, and never asked for a
token.

The app this repository deploys signs in with a pasted credential, which suits the token gate.
Behind a login, give your front end a client from `@loopbacktools/client` whose `token` is a
function that returns a fresh JWT; the client calls it for every request. Build the front end on
that client ("Bring your own head", below), or compose `@loopbacktools/app` with your own sign-in
and workspaces, giving each workspace such a client.

## Bring your own edge

A service that wraps Loopback, adding its own routes, billing or limits, composes the shared edge
rather than writing a server. [`src/worker.ts`](../src/worker.ts) is the edge this repository
deploys, in a few lines, and the one to start from. `createEdge` from `@loopbacktools/server/edge`
takes its ports:

1. **Reach a core.** `cores` says which core holds a workspace. Here it is the Worker's own `Core`
   export, in-process: `cores: () => ({ of: () => rpcOf(exports.Core) })`, with `exports` from
   `cloudflare:workers`. A host with a core Worker of its own, or one per tenant, gives a router
   instead. A core Worker is
   `export { default, Core, Space, Person } from "@loopbacktools/server/core"`, with `Space` and
   `Person` declared as SQLite Durable Objects (the workspace's store, and each person's, where
   every agent's ask goes), `FILES` bound to an R2 bucket, `CF_VERSION_METADATA` declared, and
   optionally `LOOPBACK_STORE_LOCATION` set to the location hint its stores are made with. One that
   is a separate Worker gets no route and no `workers.dev` address, since its default export is
   `Core`, which would answer anyone.
2. **Write your gate.** `gate` decides who each request is from and which space it opens, and the
   edge passes that to the core as the caller, `{ workspace, space, actor: { id, name? }, role, as }`.
   `role` is `owner`, `admin` or `member`, and `as` is `"person"` for the person's own credential
   and `"agent"` for any credential that must not answer, as an agent's must not: the core refuses
   every answer, share and group change from an `"agent"` caller. `tokensGate` and `jwtGate` are the
   two this repository chooses between ([`src/settings.ts`](../src/settings.ts)). The core has no
   gate of its own: it believes its edge.
3. **Set the budgets and say where the inbox is.** `budgets` is `budgetsFor(planOf(env.LOOPBACK_PLAN))`
   here, and `inbox` is `APP_INBOX` for an inbox on the Worker's own origin, or an `Inbox` of your own
   (`LOOPBACK_INBOX_URL`, in [`src/settings.ts`](../src/settings.ts)).
4. **Meter or decline around the calls.** `admit` and `meter` are optional ports: count an operation
   against a tenant's plan, or answer before the core is called.
5. **Remove a tenant** with `erase(space)` on the core's RPC (`@loopbacktools/server/rpc`), which
   deletes its asks, tickets and images, and finishes on a second run whatever a first left.

The contract is compiled and released inside `@loopbacktools/server`, so a host runs TypeSpec only for
an API of its own. Agents should be told what this deployment's MCP server wants of them: the edge
serves the instructions and an `/llms.txt`, written for the way the gate signs agents in.

## Bring your own head

The inbox is a head on `@loopbacktools/client`, and you can bring your own:
the client is the REST calls, the live event socket and the inbox's state, with a promise API for any
framework and an Effect service, and knows nothing of React or of `@loopbacktools/inbox`.

## Logs, Issues and traces

What Loopback records of itself travels one pipe, Cloudflare's own: Workers Logs stores each line,
Workers Issues raises the failures among them, and an OpenTelemetry destination of yours, if you
name one, receives the lines too. No line holds anything a person or agent wrote, or a token.

The core and the edge write every line through `@loopbacktools/server/log`: one flat object,
through the console method of its severity, which Workers Logs stores as its level. `error` is a
failure someone must act on, and opens an issue; `warn` is something degraded but handled, and
never does; `info` is a notable fact, and `debug` detail. A line's fields are named as
OpenTelemetry names them:

- `message`, fixed English for its event, and `event`, the event's stable dotted name, such as
  `edge.not_configured` for a deployment missing a setting or holding one it can't use. `EVENTS`,
  from the same module, names every event the core and the edge log.
- `service.name`, `loopback-core` or `loopback-edge`, and `service.version`, the server's release.
- `exception.type`, `exception.message` and `exception.stacktrace`, for what failed. Only an error
  line holds a stack, its frames alone, and a line holds a message only when the error's class
  declares it as fixed text (`SafeMessage`).
- `error.type`, a kind of failure, and Loopback's own ids, under `loopback.*`.

Cloudflare adds the time, the request, the trace and the Durable Object. This repository's Worker
writes no line of its own: a setting it can't use is the edge's `edge.not_configured`. An edge of
your own writes through the same module, `log` outside Effect and `loggerLayer` within it, so its
lines have the same shape.

**Turn on Workers Issues.** Issues groups failures into issues: uncaught exceptions, failed
invocations, 5xx responses and error lines. Turn it on in `cloudflare.config.ts`, beside the
settings it ships with, since Issues turned on in the dashboard is turned off by the next deploy
that doesn't set it. With a log destination too (below), the Worker's `observability` reads:

```ts
observability: {
	enabled: true,
	redactQueryString: true,
	issues: { enabled: true },
	logs: { headSamplingRate: 1, destinations: ["your-logs-destination"] },
	traces: { enabled: true, headSamplingRate: 1 },
},
```

An issue reaches someone through an automation: on the Worker's Issues page, under Automations, add
one, with a trigger and a destination for it, such as a webhook, a chat or an incident tool. An
occurrence threshold of 1 tells you of an issue the first time it happens, and a recurrence after
inactivity tells you again when one comes back after a quiet spell. `cf` makes them too
([automations](https://developers.cloudflare.com/workers/observability/issues/automations/)).

**Send the logs on.** Workers Logs keeps lines for 7 days. To have them in a tool of your own as
well, make an OpenTelemetry destination for logs on the account (in the dashboard, Observability,
then Destinations: OTLP over HTTP, with JSON), and name it in `observability.logs.destinations`, as
above. Leave `persist` unset, which keeps it `true`: Issues reads only what Cloudflare stores, so a
Worker that only exports leaves it nothing.

**Traces stay in Cloudflare.** `cloudflare.config.ts` traces every request (`traces.enabled`,
sampled at 1), and Cloudflare keeps each trace for 7 days; sample fewer, or turn tracing off with
`traces: { enabled: false }`, as you choose. A trace records each SQL statement a store runs as
`db.query.text`, with `?` where a value goes, and `cloudflare.durable_object.query.bindings` holds how many values there were, not the values. We
measured this on 2026-11-21: across 323 spans and 42 invocation logs from a trial deploy, no question
or answer words appeared. A trace still names every ask and person id, and Cloudflare can change what
a span holds, so never give traces a destination: `observability.traces.destinations` would send all
of it out of Cloudflare. And `redactQueryString: true` keeps every request's query string, such as
the person an ask's `?owner=` names, out of logs and traces alike.

## Upgrading

One deploy upgrades every tenant, and the edge and the core are one Worker, so there is no order to keep. (A host that runs its core as a Worker of its own deploys the core first.) A deploy resets
each space's Durable Object, and a call waiting on a reply carries on through it. Schema
migrations run in each space when it next starts, and only forward: a release that adds one cannot be
rolled back past it. Confirm a deployment from outside with `GET /api/v1/openapi.json`, which names
the server release in `info.version`.
