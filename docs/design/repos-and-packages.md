# Loopback's repos and packages, as this repository takes them

**Status:** built. `loopback` is one Worker at its root, on the server and UI releases vendored in
`vendor/`. Publishing the packages to npm is still to come.

## The shape

Each part of Loopback is defined once, in the open source, with the few things it needs from a
deployment as ports. A deployment is a short composition that fills those in.

| Repo (GitHub `LoopBackTools/…`) | Publishes / holds                                                                                                       | Imports                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `loopback-server`               | `@loopbacktools/contract`, `@loopbacktools/server`, `@loopbacktools/client`                                             | nothing of ours             |
| `loopback-ui`                   | `@loopbacktools/inbox`, `@loopbacktools/app`                                                                            | `client`, `contract`        |
| `loopback` (this repository)    | the self-host product: one Worker, `loopback`, with the edge, the core reached in-process, and our inbox, on by default | `server`, `inbox` and `app` |
| `claude-plugin`                 | the Claude Code plugin and its marketplace                                                                              | nothing of ours             |

`claude-plugin` imports nothing of ours at runtime, as Claude Code runs its hooks with nothing
installed beside them; its tests check it against a vendored server and contract.

The packages, and what each is for, are described where they are built: the server's
`docs/architecture.md` for the contract, the core, its RPC and the edge, and `loopback-ui`'s READMEs
for the inbox and the app. The scope is `@loopbacktools`: `@loopback/*` and `loopback` on npm belong
to another project.

## What this repository decided

- **One Worker, one Deploy button.** Cloudflare's button deploys one Worker from one self-contained
  folder of a public repository, so the Worker is at the root. The edge calls the core in-process,
  through the Worker's own `Core` export, rather than as a second Worker: no deploy order, and no
  skew between edge and core.
- **Our inbox is on by default,** served as the Worker's assets, with one setting,
  `LOOPBACK_INBOX_URL`, to serve the API alone. Headless stays the documented default for building a
  front end: the contract and the client are enough for any of them.
- **Tenancy lives in the gate.** The token gate opens one space to the people `LOOPBACK_TOKENS`
  names; the JWT gate opens a space per tenant behind a login. The app's `workspaces` port lists the
  one space the page's token opens, so it shows no switcher.
- **The shared packages are the releases, unchanged.** They are vendored as their repositories
  packed them, pinned in `vendor/SOURCE`, and `test/release.test.ts` holds every installed file to
  its pin: a package patched, overridden, or installed from elsewhere fails it, and so does the
  deploy, which runs it first. A difference this deployment needs lives in its own settings and
  code, never in a changed copy of a package.
- **What is this repository's own:** its settings (`src/settings.ts`), its config, its deploy and
  removal scripts, the sign-in of its inbox, and the page its inbox is served in, held to the UI
  line's head and policy.
- **What it takes from the packages, rather than copying:** the pin line, read with
  `@loopbacktools/server/release`'s `readSource`; the edge's paths (`WORKER_FIRST`); the inbox
  setting's reading (`inboxOriginOf`); the page's head, policy, preamble and base styles
  (`@loopbacktools/app/shell`, `@loopbacktools/app/vite`, `@loopbacktools/inbox/policy`); and the
  event socket's protocols and shared refusals, from the contract. `scripts/published.test.ts`
  fails on a copy.
