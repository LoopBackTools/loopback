# Loopback's repos and packages: each part defined once

**Status:** approved on 2026-11-14. Steps 1, 2 and 3 are built (step 3: `loopback` is one Worker at its root, on the vendored server and UI releases, with the deploy for one Worker, and these docs); step 4 is next. Publishing anything to npm waits for the public-footprint reset.

## Why

The architecture's goal is ports and adapters across the whole product, as `one-app.md` set out for the
front end. Each part is defined once, in the open source, along with the few things it needs from a
deployment. Each deployment is a short composition root that fills those in.

The front end got there: `@loopbacktools/app` takes `session`, `workspaces` and `extensions`. The server
didn't. At the edge-core split, "each deployment owns its edge" (`architecture.md`). hitl wrote its edge
in a private app, `apps/loopback`, that nothing can import, so hosted copied it. Measured on 2026-11-14,
839 of hosted's 1,459 edge lines (57%) come from hitl's edge, and the two have already drifted:

- **hosted only:** waits that end before the caller's token expires, and tickets and upload addresses
  carrying the workspace;
- **hitl only:** the core revision check.

Both edges also waste the same work on every request:

- an MCP server and its 7 tools built afresh;
- `handlersFor` rebuilt;
- the 69 KB OpenAPI document re-serialised;
- no `Cache-Control` anywhere.

The direction: the back end is one package, with its RPC boundaries, in its own repo. Self-host
imports it, spec-first, with its own plumbing, and hosted does the same with its extras. For the front
end, an SDK ships so anyone can go headless and build their own, without having to use ours, and that
is the default.

## Goals

- Each part is written once:
  - the contract;
  - the core;
  - the edge's behaviour (agent waits, MCP tools, sockets, error answers, budgets, llms.txt);
  - the client SDK;
  - the inbox UI.
- A deployment writes only its adapters and its own extras.
- **Headless is the default.** The contract and the client SDK are enough to build any front end. Our
  UI is an optional layer on the SDK.
- **Tenancy lives in adapters, never in shared code.**
  - Front end: the app's `workspaces` port. Self-host lists one workspace, so `WorkspaceMenu` hides the
    switcher (`packages/app/src/header.tsx:53`). Hosted lists the person's workspaces and adds `create`.
  - Back end: the gate decides which space a token opens, and every call carries `caller.space`.
- **Every dependency points inward, towards the contract,** as the root architecture test holds today.
- **Names say what each thing is.**

## Non-goals

- Changing what the core does, or how a space stores asks.
- Changing hosted's runtime names on Cloudflare (`hosted-*` Workers, D1, R2, KV). D1 and R2
  names hold production data.
- Cap'n Web. Our public API is spec-first REST, MCP and a socket that any language can call. Between
  our Workers we already use native Workers RPC. Cap'n Web is in hosted's lockfile only through Alchemy.

## The condition it was approved on

"As long as nothing in core or any of the reusable bits change in the loopback vs hosted."

- The shared packages (`contract`, `server`, `client`, `inbox`, `app`) are the same build for self-host
  and hosted, at the same version.
- No deployment patches, forks, vendors a changed copy of, or flags its way into them. Every difference
  lives in a deployment repo's adapters and extras.
- **A check in both deployment repos fails** if they ever drift from that:
  - a shared package isn't resolved from the published build at the pinned version;
  - or it is patched (`pnpm patch`, overrides, a vendored tarball whose contents differ from the
    release).

## Anti-goals (failure even if it works)

- Any edge behaviour written in a deployment repo that another deployment needs too.
- Hosted code in the shared packages. Hosted fixes stay in hosted's adapters, and a shared change is
  one a self-hoster needs as well.
- A front end that only works with our UI, or a client SDK released out of step with the contract it
  decodes.
- One package per small concern, kept apart for no reason. A boundary exists where a consumer needs it.

## The shape

| Repo (GitHub `LoopBackTools/…`)                        | Publishes / holds                                                                                                                                                                                 | Imports                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `loopback-server` (new)                                | `@loopbacktools/contract`, `@loopbacktools/server`, `@loopbacktools/client`                                                                                                                       | nothing of ours             |
| `loopback-ui` (new)                                    | `@loopbacktools/inbox`, `@loopbacktools/app`                                                                                                                                                      | `client`, `contract`        |
| `loopback` (today's hitl; already this name on GitHub) | the self-host product: README and docs, and one Worker, `loopback`, with one Deploy button. It holds the edge, the core reached in-process (`ctx.exports`), and our inbox, which is on by default | `server`, `inbox` and `app` |
| `hosted`                                       | hosted: its edge composition, Auth, the control plane, events, mail, its own pages                                                                                                                | `server`, `inbox`/`app`     |

**The scope stays `@loopbacktools`.** IBM's LoopBack framework owns `@loopback/*` and `loopback` on npm.
The scope matches the GitHub org and loopback.tools.

**The packages:**

- **`@loopbacktools/contract`** (was `protocol`). The TypeSpec definition of every message, by revision.
  It also holds the generated types and Effect schemas, the OpenAPI documents and the frozen examples.
  - "contract" is what every doc already calls it.
  - It is its own package because the front end needs it without importing the server.
- **`@loopbacktools/server`.** The whole back end, with one entry point per consumer:
  - `/core`: `Core` and `Space`, which a deployment's core Worker re-exports as it is (today's
    `@loopbacktools/core`).
  - `/rpc`: `CoreRpc`, `Caller` and `Wait`, the boundary between edge and core.
  - `/edge`: the edge, built from the contract's routes and MCP tools. It takes ports for what differs:
    - **`gate`:** who may call and which space a token opens. Ships with the token gate and the JWT
      gate, with JWKS fetched over a binding or a URL.
    - **`cores`:** how a call reaches its core: one service binding, or a router (hosted's dispatch, with
      repair, lives in hosted).
    - **`admit`:** limits after the gate.
    - **`meter`:** what is recorded or shared around each core call.
    - **`budgets`:** how long a call waits, cut short before the caller's token expires.
- **`@loopbacktools/client`** (was `sdk`). The headless client: REST and the live socket, decoding every
  revision. It is released with the contract, never behind it.
- **`@loopbacktools/inbox`** (React components) and **`@loopbacktools/app`** (the full inbox app with its
  ports). They are optional, and built only on `client` and `contract`.

**Versions:** `loopback-server` releases its three packages together at one version. `loopback-ui`
declares the range of `client` it works with.

## Versioning (unchanged rules, one gap closed)

- **Already in place:**
  - every public message carries a TypeSpec revision (1 and 2 today), with frozen examples;
  - a test fails on an unversioned change;
  - `CoreRpc` only adds (`contract-freeze.test.ts`).
- **The gap:** hosted's edge skips the core revision check (`http.ts`: "the control plane is deployed
  from the same commit"). Its cores roll forward 15 a minute, so a new edge meets old cores for minutes
  after a deploy.
  - The shared edge keeps hitl's check: the edge asks again, then answers "core not yet updated".
  - Self-host, as one Worker, can't skew at all: the edge and core are one deploy.
  - Hosted's `cores` port must say when a core is behind, rather than skip the check.

## Order of work

The contract change comes first, as revision 3: uploads become
`/api/v1/uploads/<workspace>/<space>/<secret>` and tickets `<workspace>.<space>.<secret>`. Revision 2's
two-part forms are read as every older revision is (`versioned-messages.md`, rule 3), not as a special
case.

Each step leaves every repo green, and nothing is published until the footprint reset.

1. **`loopback-server`:**
   - move `packages/protocol` to `contract`, `packages/core` to `server/core` and `server/rpc`, and
     `packages/sdk` to `client`;
   - build `server/edge` from hitl's and hosted's edges merged, with the ports above;
   - bring in hosted's own fixes (`waitFor`, wrapped tickets and uploads), and the per-request waste
     fixed once.
2. **`loopback-ui`:** move `packages/inbox` and `packages/app`.
3. **`loopback` (hitl):** compose self-host as one Worker:
   - the edge, with the core reached through `ctx.exports`, and our inbox served as assets, on by
     default;
   - one Deploy button;
   - `scripts/deploy.ts`'s two-Worker sequence retired, after the existing two-Worker installs are
     moved;
   - `apps/loopback`'s own edge code deleted.

   The folder becomes `loopback`.

4. **`hosted`:**
   - compose its edge from `server/edge` with its own adapters: the Auth gate, the dispatch router, limits,
     metering and sharing;
   - delete its copied edge;
   - close the rollout revision gap.

## Left to the builder

- How `server/edge`'s ports are typed (Effect services or plain interfaces), as long as each deployment's
  composition stays a short entry file.
- Whether the generated routes and MCP tools ship built inside `server/edge` or are generated per repo.
  Today the generated code is byte-identical in both repos (2,893 lines). Generating once in `server` is
  the lean; a deployment runs TypeSpec only for its own extra API.
- The split of commits and plans within each step.

## Settled after the builder check (each can be overruled)

- **The rollout check is a guard, not a new release process.**
  - Hosted keeps `control-plane.md` flow 6: the template is deployed first, and the edge once `status()`
    shows every core on it.
  - The shared edge's revision check catches a core left behind. Hosted's `cores` port answers it per
    workspace, with a cache keyed by workspace, since dispatch hands back a fresh stub each time.
- **Inbox links go through an `inbox` setting on the edge:** where the inbox lives, or none.
  - Today `open_inbox` and the links in agent answers are hard-coded to the app's `/w/<space>/asks/<id>`.
  - A deployment with its own front end, or none, needs to say so.
- **`@loopbacktools/server` reuses its npm name.** The old server factory (0.4.0–0.7.1) was the whole
  server, and so is this.
  - It releases above 0.7.1, at the version the reset chooses.
  - `protocol`, `sdk` and `core` get deprecation notices pointing to `contract`, `client` and `server`.
  - This branch's CHANGELOG and `hosting.md` are rewritten to match.

## Decided (2026-11-14)

1. **Decided:** one typed shape everywhere, with the workspace in it.
   - Self-host is a deployment with one workspace, which "could in theory be multi-tenant".
   - The contract's revision 3 makes uploads `/api/v1/uploads/<workspace>/<space>/<secret>` and tickets
     `<workspace>.<space>.<secret>` for every deployment.
   - Revision 2's two-part forms are read as every older revision is (`versioned-messages.md`, rule 3),
     not as a fallback.
   - Hosted's OpenAPI document becomes true. The `cores` port routes by the workspace it is given, and
     mints and parses nothing.

   _The question as it was asked:_ **The workspace in upload addresses and event tickets.** Hosted routes both by workspace. Its upload
   route isn't in the contract, so its OpenAPI document is wrong today. Self-host never needs it.
   - Either the contract makes both opaque, the edge mints them, and the core checks them (revision 3);
   - or hosted keeps its own form, behind a larger `cores` port that also mints, parses and routes
     them.

2. **Decided:** get the structure right now, with every repo side by side under one folder, and go public
   when it is ready.
   - The repos live under `~/projects/loopback/`: `loopback` (was `~/projects/hitl`), `hosted`,
     and the new `loopback-server` and `loopback-ui`.
   - They stay private until the structure is ready, then go public.

   _The question as it was asked:_ **Before the reset, where does this work live?**
   - Is `loopback-server` private or public?
   - Do steps 3–4 land on `loopback`'s public main, or wait on branches, consuming `server` as
     vendored tarballs as hosted does today?
   - Is `edge-core-split` merged first?

3. **Decided:**
   - The UI is its own repo, and the SDK ships with the server.
   - The self-host repo pulls in the UI, so it installs in one go.
   - People who fork it "can do what they want". The Deploy button creates the deployer's own copy of
     the repo.

   The shape agreed:
   - **Purity lives in the packages,** and the number of Workers is the deployment's choice.
   - **The self-host repo is one Worker with one Deploy button.**
     - Cloudflare's button deploys one Worker from one self-contained folder of a public repo.
     - The edge calls the core in-process (`ctx.exports`), not as a second Worker. That removes the
       deploy order and any edge/core version skew.
   - **Our inbox is on by default,** with one setting to serve the API alone.
   - **Headless stays the documented default** for building a front end.

   _The question as it was asked:_ **Does self-host ship our UI by default?** Headless is the default for building a front end. Does
   the `loopback` repo's deploy include our inbox unless turned off, or serve the API alone unless
   turned on?

## Calls made in building it (each can be overruled)

- **The name `server`, not `core`, for the back-end package.** "core" already names one part inside it.
- **`contract` kept as its own package.** The browser client needs it without the server.
- **The SDK in `loopback-server`, not with the UI.** It decodes every revision, so it ships with the
  contract.
- **`loopback-ui` for the UI repo,** and `inbox` and `app` keeping their names. The front-end names were
  left for the front-end talk.
- **Hosted's dispatch router stays in hosted, behind the `cores` port.** Only hosted dispatches.

## Calls made while building step 1 (each can be overruled)

- **Ports are plain interfaces,** each `(env) => X`, built once per env object. The gate keeps its
  Effect signature.
- **Routes and tools are generated once,** inside `server`. A deployment writes none.
- **Every gate sets `workspace = space` today.** A workspace names a core, a space is where its asks
  live.
- **Revision 3 puts the workspace first** in tickets and upload addresses:
  `/uploads/<workspace>/<space object id>/<token>`. The middle part is the core's object id for the
  space, not its name.
- **A revision 2 address is read with `workspace = spaceId`.** Only one-core deployments issued
  them, and their `cores.of` ignores the workspace, so routing is still right. A core per workspace
  never issued one.
- **The inbox port is a URL builder.** "No inbox of ours" is a deployment pointing it at its own
  front end. That needed no contract change.
- **A core that is behind answers 503 `core.retry_later`** with `Retry-After`, in every deployment.
- **The core is reached on first use.** `initialize`, `tools/list` and `open_inbox` never resolve it
  or check its revision, so an agent connects while a core updates and is told to retry on its first
  tool call.
- **An MCP task is bound to the caller's space.** Its id is `<operation>:<askId>:<turn>`, and the core
  holds the task, so the edge stores nothing.
- **`ask_question`, `request_review` and `send_briefing` publish no `outputSchema`.** The SDK refuses a
  task from a tool that publishes one. Every client reads the reply as JSON text, with no
  `structuredContent`. It is in the release notes.
- **`admit` answers a structured `Refusal`,** which each surface words in its own terms, and
  `Admitted` carries the token's `claims`. On MCP a refused agent still connects, lists tools and
  collects replies to asks it opened; each new tool call is answered with the refusal's message. An
  entitlement stamped at login is read with no per-request lookup.
- **The release check hashes installed files against the manifest `server` ships,** so it reads the
  same before and after publishing.
  - `checkRelease(root, release, pin)` takes the release the deployment pins, so a fork packed with
    our script does not pass on its own manifest.
  - The manifest also records each direct dependency and peer: its version and a digest of its
    folder. Judging by contents, not folder names, catches patches, overrides, other registries and
    forks installed by `file:`, git or alias.
  - A workspace root with no readable pnpm state fails the check.
- **The check's limits:** transitive dependencies, a fork hidden in a nested folder or under another
  letter case, bundler and runtime aliasing (`alias`, tsconfig `paths`), a `link:` folder's own
  `node_modules`, and an install script that writes into its own folder. It covers drift made
  through the package manager, which is what the condition names.

### For step 4

- A deployment's `Cores` adapter rethrows its retry signal as `RetryLater`. The edge recognises the
  class. A plain `Error` from a core or a control plane crosses RPC and answers 500.
- Measure on the real edge that `env` is the same object across requests, and the CPU saved by
  building once. Both held in workerd and are unmeasured on the edge.
- A request that needs no login (ticket, upload) feeds the revision memo workspace names the caller
  chooses. Each new one costs a `revision()` call, and 10,000 flush the memo. `cores.of` should answer
  an unknown workspace cheaply.
- Remove the `typespec-http-mcp@0.9.0` age exclude from `pnpm-workspace.yaml` in `loopback-server`
  once the release is a day old.

## Calls made while building step 2 (each can be overruled)

- **The UI release is checked by `@loopbacktools/server/release`,** generalised to release lines.
  `loopback-ui` uses it as a devDependency to pack; its published packages import only client and
  contract. The check is written once. Cost if wrong: moving it to its own package, which is mechanical.
  - Step 1's `checkRelease(root, release, pin)` became `checkReleases(root, lines)`, each line
    `{ release, pin }`, all checked in one call: a package of ours installed that no line given
    releases fails it. `readRelease()` reads the server line's release, and `releaseOf(root, carrier)`
    another line's, from the carrier as the folder of a package depending on it imports it.
- **A peer from another checked line is held to the declaring line's range,** and its files are
  verified by its own line. An exact pin would force a UI re-release with every server release.
- **HITL is untouched in step 2, apart from this note.** Its inbox and app copies go in step 3, with
  `packages/{protocol,core,sdk}`. Until then two copies exist.
- **UI takes our packages as vendored tarballs** from the server's `pack:release`, as hosted does.
  Cost if wrong: re-vendoring after each server change until the reset.
- **UI is on Effect 4.1.4,** matching the client's peer `^4.1.4`.
- **UI packages are 0.8.0-dev.0,** one dev line with the server until the reset picks versions.
- **The canvas inbox is built in UI,** on branch `inbox-canvas`, and merged by fast-forward. It adds the
  private `packages/playground`.
- **The UI pin is valid only for the commit it names,** so step 3 packs UI again, and the README says
  to commit first and pack from a clean tree.
- **Step 3 drops the edge-to-core transfer machinery** and plans no reverse transfer: the live
  self-host is the 0.7 shape (one Worker holding `Space`), the two-Worker shape was never released,
  and a 0.7 install upgrades in place. Measured 2026-11-15.
- **The self-host Worker lives at the repo root,** so the deploy button points at the repo, with our
  packages vendored until the reset.
