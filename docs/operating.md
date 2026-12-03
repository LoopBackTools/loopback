# Operating Loopback

What the [README](../README.md) leaves out about running a deployment. Keep `CLOUDFLARE_ACCOUNT_ID`
set for every command here.

## The deploy

`pnpm run deploy` takes `--dry-run` and `--secrets-file <file>` (or `--secrets-file=<file>`). It
refuses any other argument.

1. It checks that the install is the release `test/release.test.ts` pins.
2. It reads the account, and prints what it holds and what will change: the bucket it keeps or
   creates, where the tokens come from, and any setting that differs from the running version.
3. With `--dry-run` it builds with `cf deploy --dry-run`, which lists the bindings, and stops. A first
   dry run needs no secrets file.
4. Otherwise it deploys, then reads the account again. It stops with a report if the Worker doesn't
   hold its stores, bind the bucket it kept, and still have its tokens.

A deploy that stopped partway finishes when you run it again.

## Tokens

Each token must be at least 32 characters. It travels only in the `Authorization` header, which
Cloudflare keeps out of its logs.

The deploy refuses a `LOOPBACK_TOKENS` it can't trust: an empty one, a person without both tokens, a
token under 32 characters or made of one repeated character, a person whose two tokens are the same,
or two people with the same token. The message names the person and never the token.

## People and sharing

Each person's asks are kept in a store of their own. Nobody else sees an ask until its owner shares
it: with everyone, with groups, or with up to a hundred people by name. Anyone can make a group, from
Groups in the inbox's account menu. Sharing with a name that isn't in `LOOPBACK_TOKENS` is refused
with 422 `audience.unknown_person`.

The people an ask is shared with can ask a question back on it. They can answer it only if its owner
lets them decide.

Only an `inbox` token answers, shares or changes a group. An `agents` token is refused with 403
`reply.not_a_person`, so an agent can't approve its own plan or allow its own tool call.

When you remove someone's entry from `LOOPBACK_TOKENS` and deploy, their tokens stop working and their
connections close. What their agents asked stays, along with what they shared and their place in every
group.

`pnpm remove-person <name>` then deletes their asks, the ones they shared among them, their images,
their place in every group and the marks they made. Their replies on other people's asks stay. If it
stops partway, run it again. Use the name `LOOPBACK_TOKENS` gave them, and the settings you deploy with.

## A second deployment

Set `LOOPBACK_NAME` on every deploy to run a Worker called `<name>`, with its own bucket
`<name>-files`, beside another deployment on the same account.

## The CPU check

This checks that a change fits Workers Free. It deploys a copy limited to 10 ms of CPU for each
request, sends it an agent's traffic, and reads back what each request cost:

```sh
pnpm exec cf deploy --mode cpu-check --secrets-file ~/loopback.secrets
LOOPBACK_URL=https://loopback-cpu-check.<your-subdomain>.workers.dev \
  LOOPBACK_AGENTS_TOKEN=... LOOPBACK_INBOX_TOKEN=... node scripts/cpu-check.ts
CLOUDFLARE_ACCOUNT_ID=<your account id> \
  node scripts/cpu-report.ts loopback-cpu-check <when the check began>
```

The copy is a Worker of its own, `loopback-cpu-check`, with its own inbox and its own bucket,
`loopback-cpu-check-files`. `pnpm run deploy` refuses `--mode`, because it deploys the live Worker.

Afterwards, delete the copy as in [Uninstall](../README.md#uninstall), with
`LOOPBACK_NAME=loopback-cpu-check`.
