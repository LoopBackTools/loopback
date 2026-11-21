# Vendored anti-slop

Source: [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) (MIT, Dillon Mulroy), the
directory `skills/install-anti-slop/assets/anti-slop`, at commit
`d2a9aea3b896ffcb291a85f2c1301aa2543ad8c8` (2026-09-13). That directory's tree,
`54b50f11bed7f52ca1948f8802f4df591644762f` (in `skills/install-anti-slop/assets`, tree
`3aba313847b9dc66ed06c4fd1501f459c05e0bc7`), is unchanged through upstream `63dbb09` (2026-11-20).
This directory, without this file, hashes to the same tree.

Installed here, as copied, with nothing changed:

- `tools/oxlint/anti-slop/index.ts`, the generic plugin `anti-slop`, with its `rules/` and `shared/`;
- `tools/oxlint/anti-slop/effect/index.ts`, the Effect plugin `anti-slop-effect`, with its `rules/`
  and `shared/`;
- `tools/oxlint/anti-slop/vendor/eslint-stylistic/`, which `require-readable-spacing` uses, with its
  own `LICENSE` and `UPSTREAM.md`.

`oxlint.config.ts` registers both plugins. They import `@oxlint/plugins`, which is pinned to
oxlint's version in the `pnpm-workspace.yaml` catalog.

Intentional deviations: none.
