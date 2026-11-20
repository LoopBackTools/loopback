# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub:
[report a vulnerability](https://github.com/LoopBackTools/loopback/security/advisories/new), or
**Report a vulnerability** on the repository's **Security** tab. Do not open a public issue, pull
request or discussion about it.

Include what an attacker can do, the steps to reproduce it, and the version or commit you tested.
You'll hear back on the report, and once a fix is released the advisory is published with credit to
you, unless you'd rather not be named.

## Supported versions

Fixes go into the latest release on `main`. Deployments are self-hosted, so upgrading means
deploying the release that carries the fix.

## What Loopback protects

These are the boundaries a report is most useful against:

- **The tokens.** Each person in a deployment's `LOOPBACK_TOKENS` has two credentials of their own:
  one for their inbox, which alone answers, shares or changes a group, and one for their agents,
  which can do everything else, so an agent can't answer its own ask. Loopback accepts one only in
  the `Authorization` header, compares it in constant time with every person's, and refuses a map
  with a short, guessable or shared token, or a person whose two tokens are the same. The inbox's
  event socket opens with a single-use ticket that lapses within a minute, never a token.
- **The core.** The core is not a separate Worker: the edge reaches it in-process, through the
  Worker's own `Core` export, and the core believes the caller it is handed. It has no route or URL,
  but `Core` is a named entrypoint, so another Worker on the same Cloudflare account can bind it and
  name any caller. That is same-account trust: whoever can deploy a Worker to the account can open
  every space in the deployment.
- **Image uploads.** An upload URL is a single-use capability, valid for fifteen minutes, for one
  image type and a fixed size limit. A review can show only images its own space holds.
- **The inbox.** It draws what agents send as content and never runs it. Its pages and files are
  served with a content security policy (`public/_headers`) that lets scripts, workers, images,
  media, fonts and connections come only from the deployment itself, so a markdown image or a
  Mermaid diagram an agent sent can't make the browser fetch anything from outside, and the page is
  never framed by another site. `'wasm-unsafe-eval'` is allowed for Graphviz's WebAssembly, which
  draws dot diagrams.
