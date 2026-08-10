# DOS-standalone-builds — a package that only builds inside turbo

**Surface:** tooling · app-mcp · **Priority: P2** · Observed by
`DOS-macos-credential` while building something else, and deliberately not fixed
there.

## The ask

`packages/app-mcp`'s build assumes `packages/contract/dist` already exists.
Inside `turbo run build` it always does — `build.dependsOn: ['^build']` is
declared, so the contract builds first — which is why the workspace gate never
sees this. Outside turbo it does not:

```
rm -rf packages/contract/dist && pnpm --filter dossier-app-mcp build   # exits 1
```

The reported symptom was a first forced turbo run failing on a cold worktree and
every run afterwards passing, which reads like a race and is worth pinning down
rather than assuming.

## Why it is worth an item

A contributor who builds one package the obvious way gets a failure whose cause
is in a different package. It is the class of thing that costs somebody an hour
and never appears in CI, because CI always goes through turbo.

## What "done" looks like

- Either the build resolves the contract from source rather than a sibling's
  build output, or it fails with a sentence naming what to run first. A missing
  file error from esbuild is not that sentence.
- The cold-worktree behaviour is reproduced and explained. If `^build` genuinely
  covers it and the original failure was something else — a partially written
  `dist`, a cache miss, a `pnpm install` that had not finished — say so and close
  the observation rather than fixing a phantom.
- Check the other packages the same way. `app-mcp` is where it was noticed, not
  necessarily the only one: anything reading a sibling's `dist` has the same
  shape.
- Whatever the fix, it must not add a second build ordering that disagrees with
  turbo's.

## Read first

`packages/app-mcp/scripts/build.mjs`, `turbo.json`, and
`spec-DOS-macos-credential.md`'s "two unrelated fragilities" note, which is the
original observation with its reproduction.
