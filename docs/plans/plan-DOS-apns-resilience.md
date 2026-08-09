# plan-DOS-apns-resilience

**Spec:** `docs/specs/spec-DOS-apns-resilience.md`
**Size tier:** Standard — two packages, five slices, no UI, no migration, no new
dependency, no lockfile change.
**Branch:** `feature/DOS-apns-resilience`, from `ai/monorepo-and-design-contract`.

## Shape

Every new decision is a **pure exported function beside the ones it joins**, and
the classes stay the loops around them. That is not a style preference here — it
is the pattern the two parents already set (`classify` in `apns.client.ts`,
`decideNoticeOutcome` and `tallyDelivery` in `packages/contract/src/push.ts`) and
the reason both give is the one that applies: a bound asserted through a socket,
or a policy asserted through a Nest provider, is tested at one remove from itself.

Placement follows what a thing is knowledge *about*:

| New | Lives in | Because |
|---|---|---|
| `rejected` outcome + counter | `packages/contract/src/push.ts` | `PushOutcome`/`PushDelivery` are already there and `decideNoticeOutcome` reads them |
| `apnsCollapseId`, `APNS_COLLAPSE_ID_MAX_BYTES` | same | an Apple wire fact, beside `apnsTopicFor` and `apnsPriorityFor` which are the same kind of thing |
| `apnsRetryClass`, `nextTransientRetry` | `apps/api/src/push/apns.client.ts` | transport policy; nothing outside the transport reads it, and the contract is the phone's vocabulary |

`PushDelivery` is server-only — no Swift reference, and `push.fixtures.json` pins
the content state rather than the tally — so the fifth counter does not touch
`packages/dossier-kit`, `apps/ios` or the fixture. Verified before writing, not
assumed.

## Slices — each committed as it goes green

**S1 — `rejected`, the fifth outcome.** `PUSH_OUTCOMES` gains it;
`pushDeliverySchema` gains `rejected: z.number().int().min(0)`; `EMPTY_DELIVERY`,
`tallyDelivery` and `mergeDelivery` carry it. Disjoint from `failed`, so the five
buckets partition. Typecheck finds every literal `PushDelivery` construction —
`push.service.ts`'s unconfigured branch, `durable.run-notifier.ts`'s catch,
`budget.push-notifier.ts`'s unaddressable branch — and each is a deliberate edit
rather than a spread. Green when `packages/contract` tests pass with new cases for
the partition and the merge.

**S2 — `apnsCollapseId`.** Joins parts with `:`; if the result exceeds 64 **bytes**
(`TextEncoder`, not `.length` — a run title is not the input but the function must
not be wrong for the one that is), keep the leading 55 bytes and append `:` plus 8
hex of an FNV-1a hash of the whole. No import: `node:crypto` in `push.ts` would
make the phone's vocabulary module Node-only for eight characters. Green on tests
for: under the bound is unchanged; over the bound is exactly 64; two ids sharing a
55-byte prefix stay distinct; the function is deterministic.

**S3 — the notice policy learns what cannot be saved.** `NOTICE_DEATH_REASONS`
gains `rejected`. `decideNoticeOutcome` gains one rule, placed after the two
existing terminal checks and before the two bounds: with nothing sent, not
unaddressable and nothing unconfigured, every remaining token was `dead` or
`rejected` unless `failed > 0` — so `failed === 0` means nothing can improve, and
the notice is dead now with reason `rejected`. One comparison, and it is the whole
of A4. Green when the existing outbox suite passes unchanged (A5) plus new cases
for all-dead, all-rejected, and mixed-with-one-transient-still-retries.

**S4 — the transport retries what is worth retrying.** `apnsRetryClass(status,
reason)` → `transient | throttled | permanent`, on the status axis. `classify`
maps `permanent` → `rejected` and leaves `transient`/`throttled` as `failed`.
`nextTransientRetry({ attempt, elapsedMs, random })` returns `{ delayMs }` or
`null` at the attempt bound or the deadline. `send` becomes a loop: the
`ExpiredProviderToken` re-mint is checked **before** the outcome (403 now
classifies permanent and would otherwise return first) and does not consume the
budget; a non-`failed` outcome returns; a non-`transient` class returns. The
over-long collapse-id guard returns `rejected` locally beside the existing token
guard. Green on the real `node:http2` stub the suite already runs: scripted
`[503, 200]` sends twice and reports `sent`; `[503, 503, 503]` sends exactly three
times and reports `failed`; `[429]` sends once and reports `failed`; `[413]` sends
once and reports `rejected`; `[403 ExpiredProviderToken, 200]` still re-mints.
Plus pure tests for the class table and the retry bound.

**S5 — the call sites.** The three collapse ids go through `apnsCollapseId`
(`ApnsRunNotifier` alert and Live Activity, `PushAndEmailBudgetNotifier`).
`PushService.fanOut` handles `rejected`: logged at `warn` with its reason, and
**not** pruned — a rejection is about the request, and pruning a good token
because the payload was too large would be A1 inverted. The three `reached
nobody` log lines name the new bucket so the counts still sum to what was tried.
Green when `apps/api`'s push suite passes, including the existing collapse-id
assertions unchanged (they are all under the bound).

## Risks, and what each costs

- **Existing tests assert `PayloadTooLarge` → `failed`.** They are correct today
  and wrong after S4, and updating them is the change rather than a workaround.
  Each edit is deliberate and named in the commit; a spread or a widened matcher
  would hide exactly what moved.
- **`failed` narrows in meaning.** Anything reading it as "did not arrive" now
  under-reports by the rejected count. The three log lines are the only readers,
  and S5 fixes all three; typecheck cannot catch a semantic narrowing, so they
  were found by grep for `.failed` across `apps/api` rather than by the compiler.
- **Real sleeps in the retry loop.** Bounded by construction at 200 ms + 400 ms
  before jitter, so the whole suite pays under a second in the worst case. The
  determinism that matters is in `nextTransientRetry`, which takes its randomness
  as an argument and needs no clock.
- **`pnpm-lock.yaml` is untouched.** No dependency is added, which is deliberate:
  ORCHESTRATOR.md names the lockfile as this fleet's conflict surface.

## Out of scope

An outbox for budget notices and Live Activity updates (spec §8.1); leader
election (`DOS-notice-durability` §8.2); any product surface for a dead notice
(§8.2); `packages/mcp`, which this fleet does not touch and which must show 0 diff
lines.
