# Hosting Loopback for many people

One Loopback deployment can serve many tenants. Every space is its own Durable Object with its own
SQLite database, so tenants never share storage, and what decides which space a request opens is the
deployment's gate. The token gate opens a single space to the people `LOOPBACK_TOKENS` names, each
with two tokens of their own, one for their inbox and one for their agents. The JWT gate opens a
space per tenant behind any login that issues JWTs (your own, Better Auth, Auth0, WorkOS, Clerk),
reading the space and the person from each token's claims.

Loopback ships no login of its own. People sign in to yours; Loopback checks what it issued.

## Point Loopback at your login

The JWT gate is chosen by its settings. None of them is a secret: set them in the environment of
every deploy, as you would `LOOPBACK_PLAN`, in place of `LOOPBACK_TOKENS`, and the Worker declares them
as plain text. Behind a login the Worker serves the API alone, so set `LOOPBACK_INBOX_URL` to your
own inbox's origin too (below):

```sh
LOOPBACK_JWKS_URL=https://login.example.com/.well-known/jwks.json \
LOOPBACK_JWT_ISSUER=https://login.example.com \
LOOPBACK_JWT_AUDIENCE=https://loopback.example.com/mcp,https://loopback.example.com \
LOOPBACK_SPACE_CLAIM=org_id \
LOOPBACK_INBOX_URL=https://inbox.example.com \
pnpm run deploy
```

| Setting                         | What it is                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `LOOPBACK_JWKS_URL`             | Where your login publishes the keys it signs tokens with, as a JSON Web Key Set.                                         |
| `LOOPBACK_JWT_ISSUER`           | The `iss` every token must carry. MCP clients are sent here to sign in.                                                  |
| `LOOPBACK_JWT_AUDIENCE`         | The `aud` values taken, comma-separated: your agents' `/mcp`, and your inbox's.                                          |
| `LOOPBACK_SPACE_CLAIM`          | The claim that names the space a token opens: an organisation or workspace id.                                           |
| `LOOPBACK_NAME_CLAIM`           | Optional. The claim holding the person's display name; `name` unless you say so.                                         |
| `LOOPBACK_KIND_CLAIM`           | Optional. The claim that says whose a token is; `kind` unless you say so.                                                |
| `LOOPBACK_TOKEN_MAX_SECONDS`    | Optional. The most seconds a token may live, `exp - iat`; see "How long a token lives".                                  |
| `LOOPBACK_AUTH_MAX_AGE_SECONDS` | Optional. How recent a person's sign-in must be to delete a group or move authority; see "How recent a sign-in must be". |

Set either `LOOPBACK_TOKENS` or the JWT settings, never both: the deploy refuses both, a JWT setting
missing, or the JWT settings without `LOOPBACK_INBOX_URL`, before it reads the account, with the
words the Worker would answer with. A Worker
moving from tokens to a login has its `LOOPBACK_TOKENS` secret deleted first; the deploy says how.
`LOOPBACK_TOKENS` names are held to the display-name rule at deploy: a name is refused if it holds
an invisible or control character, has space at either end, is over 100 characters, or is made only
of joiners or blank-glyph characters. The message gives the reason and never the name.
The token gate keeps everything in one space, `default`, and the JWT gate opens the space a token's
claim names, so after the move that space, its asks and its images, is reached only by a token whose
space claim is `default`. Issue one for whoever should keep it, or the space is stranded.

Keep `CF_VERSION_METADATA` in the Worker, under that name. For a while after a deploy, a space can
go on running the code it started with while the new core calls it; with the core's version to
compare, such a space refuses the call and restarts onto the new code, and the core tries it again
([versioned messages](https://github.com/LoopBackTools/loopback-server/blob/main/docs/versioned-messages.md)). Every API response names the deploy in
`Loopback-Build`, which is how an open inbox learns that it can reload onto a newer one.

## What a token must carry

- A signature by one of the key set's keys, with EdDSA, ES256 or RS256. Unsigned tokens and shared
  secrets are refused.
- `iss`, `aud` and `exp`, checked against the settings and the clock. A token without a finite
  `exp` is refused, so a login whose tokens carry none stops working until it issues one. With
  `LOOPBACK_TOKEN_MAX_SECONDS` set, also `iat`. With `LOOPBACK_AUTH_MAX_AGE_SECONDS` set, also
  `auth_time` (see "How recent a sign-in must be").
- `sub`, the person. It becomes the actor Loopback records on what they ask and answer.
- The space claim, a non-empty string. A token without it is refused, never sent to a default space.
- The kind claim, `"person"`, on the person's own token, the one your inbox signs them in with. Only
  that token answers an ask, shares one or changes a group; any other value, or none, makes a token
  one of their agents', which can ask and read but is refused those with 403 `reply.not_a_person`,
  so an agent can't approve its own plan. `LOOPBACK_KIND_CLAIM` names the claim if your login calls
  it something else.
- The role claim, `role`, if your login has one: `owner` or `admin` may make and change the
  workspace's groups, and anyone else is a `member`.

## How long a token lives

The gate checks a token and looks nothing up, so who may call is decided when your login issues a
token, and a person you stop issuing tokens to is let in until the last one they hold runs out.
`LOOPBACK_TOKEN_MAX_SECONDS` bounds that, and it is optional.

- **Set**, to the longest your login lets a token live, in seconds, every token must also carry
  `iat`, and is refused when `exp - iat` is more than the setting, however little of it is left, or
  when `iat` is more than the setting ahead of the Worker's clock. No token let in has more than
  twice the setting left. Issue `iat` on every token, with a login whose clock doesn't run ahead of
  the Worker's by more than the setting. The setting is only as good as your login: it holds while
  the login issues no longer token for these audiences.
- **Unset**, nothing bounds a token's lifetime beyond its `exp`. A removed person's token reads
  until it runs out, whatever the login's lifetimes are.
- **A value that is no positive number** (`0`, `-5`, `abc`, `Infinity`) is refused: the deploy stops
  before it reads the account, and a Worker given one by hand answers every call with a 500 that
  names the setting. It is never ignored.

## How recent a sign-in must be

A token can outlive the sign-in it came from, so a token alone doesn't say the person is at the
keyboard. `LOOPBACK_AUTH_MAX_AGE_SECONDS` asks for a recent sign-in before the changes that delete or
move authority, and it is optional. It guards three:

- deleting a group, always;
- changing a group's members, always, even when the list is unchanged;
- giving or removing the right to decide an ask, when the change alters who may decide. Sharing an
  ask view-only, and changing who sees it, stay one click.

Reading, asking and answering are never held to it, and neither are agents: no agent tool reaches the
three, and an agent connected for days keeps working.

- **Set**, to the seconds a sign-in stays fresh (fresh only while `now - auth_time` is under it, so
  a sign-in exactly that old is stale), your login must sign `auth_time` on every token: the moment
  of the sign-in in seconds since the epoch (OpenID Connect's `auth_time`), not when the token was
  minted, and `iat` too. A token whose `auth_time` is as old as the setting or older, or missing,
  still reads and answers, and is refused those three with 403 `auth.reauthenticate`, changing
  nothing. A token whose `auth_time` is later than its own `iat` (or later than now when it
  has no `iat`) is refused outright, 401.
- **Unset**, no sign-in is too old, no `auth_time` is needed, and nothing is refused.
- **A value that is no positive number** (`0`, `-1`, `abc`, `NaN`, `Infinity`) is refused as
  `LOOPBACK_TOKEN_MAX_SECONDS` is: the deploy stops before it reads the account, and a Worker given
  one by hand answers every call with a 500 that names the setting.
- **The inbox**: where your own inbox draws the 403 as "sign in again to do this", it needs a way
  to send the person through a fresh sign-in, which the app's `Session.reauthenticate` is. It is
  your inbox's, since a JWT-gated deployment serves the API alone.
- **The token gate** is never held to it: its tokens carry no sign-in time, its callers are always
  fresh (`"unbounded"`), and the setting is not read. The inbox this Worker serves, which signs in
  with a pasted token, still fills `reauthenticate` (it forgets the token and asks for one at
  `/sign-in`), but nothing asks it to.

**Removing a person** is two steps: stop your login issuing them tokens, then call the core's
`removePerson(space, person)` for their space (step 6 below; `pnpm remove-person` refuses behind a
login) once the last token they hold has expired. The gate allows no clock tolerance, so that is
the setting plus the most your login's clock may run ahead of the Worker's, when the setting is
set, and the longest lifetime your login gives a token plus the same lead when it is unset. Run
earlier, a token still in their hand lets them in again once the removal ends, and they can ask
afresh.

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
`https://<your deployment>/mcp`. Agents connect with no token to paste. In Claude Code, installing
the plugin is the whole of it, with your deployment's MCP server in its `mcp_url` option:

```sh
claude plugin install loopback --marketplace LoopBackTools/claude-plugin \
  --config mcp_url=https://loopback.example.com/mcp
```

then sign in with `/mcp` in Claude Code, choosing `plugin:loopback:loopback`. The plugin brings
Loopback's MCP server, and Claude Code signs it in by OAuth as it would any server.
The deployment's `/llms.txt` says the same to agents: it is written for the way the gate signs agents
in, so an agent reading it on a JWT-gated deployment is told to use OAuth, and never asked for a
token.

The inbox this repository serves signs in with a pasted token, which suits the token gate alone,
so behind a login the Worker serves the API alone, and links people to your own inbox at the origin
`LOOPBACK_INBOX_URL` names: the deploy refuses the JWT settings without it. Give your front end a
client from `@loopbacktools/client` whose `token` is a function that returns a fresh JWT; the client
calls it for every request. Build the front end on that client ("Bring your own head", below), or
compose `@loopbacktools/app` with your own sign-in and workspaces, giving each workspace such a
client.

## Bring your own edge

A service that wraps Loopback, adding its own routes, billing or limits, composes the shared edge
rather than writing a server. [`src/worker.ts`](../src/worker.ts) is the edge this repository
deploys, in a few lines, and the one to start from. `createEdge` from `@loopbacktools/server/edge`
takes its ports:

1. **Reach a core.** `cores` says which core holds a workspace. Here it is the Worker's own `Core`
   export, in-process: `cores: () => ({ of: () => rpcOf(exports.Core) })`, with `exports` from
   `cloudflare:workers`. A host with a core Worker of its own, or one per tenant, gives a router
   instead. A core Worker is
   `export { Core, Space, Person, Room } from "@loopbacktools/server/core"`, with `Space`,
   `Person` and `Room` declared as SQLite Durable Objects (the workspace's store, each person's,
   where every agent's ask goes, and a live thread's room, which a person's store holds as a facet;
   without `Room`, every room socket is answered 500), `FILES` bound to an R2 bucket, `CF_VERSION_METADATA` declared, and
   optionally `LOOPBACK_STORE_LOCATION` set to the location hint its stores are made with. It has no
   default export, so no route reaches `Core`, which would answer anyone: an edge calls it through a
   service binding that names its `Core` entrypoint.
2. **Write your gate.** `gate` decides who each request is from and which space it opens, as an
   `Access`, `{ workspace, space, actor: { id, name? }, role, as }`. `role` is one value, `owner`,
   `admin` or `member`, and `as` is `"person"` for the person's own credential and `"agent"` for any
   credential that must not answer, as an agent's must not: the edge refuses every answer, snooze,
   archive, share and group change from an `"agent"` credential before it calls the core. It passes
   the core the caller, `{ space, actor, role, freshUntil, edgeBuild }`, where `freshUntil` is how
   long the person's sign-in counts as recent (an instant, `"never"` or `"unbounded"`) and
   `edgeBuild` is the build of the edge the call came through (its `Loopback-Build`, absent where it
   has none), which tells an open inbox the edge was deployed again. The core has no gate of its
   own: it believes its edge, so an edge of your own keeps that refusal. `tokensGate`
   and `jwtGate` are the two this repository chooses between
   ([`src/settings.ts`](../src/settings.ts)).
3. **Set the budgets and say where the inbox is.** `budgets` is
   `budgetsFor(planOf(env.LOOPBACK_PLAN))` here, with this repository's own `planOf` reading the
   Workers plan, and `inbox` is `APP_INBOX` for an inbox on the Worker's own origin, or an `Inbox` of
   your own (`LOOPBACK_INBOX_URL`, in [`src/settings.ts`](../src/settings.ts)).
4. **Meter or decline around the calls.** `admit` and `meter` are optional ports: count an operation
   against a tenant's plan, or answer before the core is called.
5. **Remove a tenant** with `erase(space)` on the core's RPC (`@loopbacktools/server/rpc`), which
   deletes its asks, tickets and images, and finishes on a second run whatever a first left.
6. **Remove a person** with `removePerson(space, person)` on the same RPC, once their credentials no
   longer let them in. Everything their agents raised in the space goes, the asks they shared among
   them, with their store, its images, their place in every group and the marks they made; the
   people their asks were shared with see those asks go, and their sockets are closed. Their replies
   on other people's asks stay, part of those asks. Removing a credential alone only stops it being
   let in: everything else stays. Behind tokens, this repository's `pnpm remove-person <name>` makes
   the call (README, "Give someone access"), reaching the Worker's `Core` through a service binding, as any
   Worker on the account can.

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

The core and the edge write every line through `@loopbacktools/server/log`, one flat object at the
severity Workers Logs stores as its level, with its event's stable dotted name in `event`. What a
line holds, and which severity opens an issue, is the server's
[Logging](https://github.com/LoopBackTools/loopback-server/blob/main/docs/architecture.md#logging);
`EVENTS`, from the same module, names every event the core and the edge log. Cloudflare adds the
time, the request, the trace and the Durable Object. This repository's Worker writes no line of its
own: a setting it can't use is the edge's `edge.not_configured`. An edge of your own writes through
the same module, `log` outside Effect and `loggerLayer` within it, so its lines have the same shape.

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
