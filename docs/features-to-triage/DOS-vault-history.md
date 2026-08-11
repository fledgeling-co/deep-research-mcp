# DOS-vault-history — a key was released, and nothing says to whom

**Surface:** api + admin · **Priority: P2** · Deferred by `DOS-key-vault`
("Deferred, and why", row 5) and `DOS-admin`.

## The ask

`DOS-key-vault` built the producer `held-in-cloud` never had: a key deposited by
its owner, wrapped under a KEK, released to an executor that needs it. It records
`lastReleasedAt` and `releaseCount`, which answers *"was it used, and when"* — and
deliberately not *"used by what, for which run, how many times last Tuesday"*. Its
own note: **a full history is a store `DOS-admin` should own.**

That matters more than it sounds. A provider key is the most sensitive thing this
product holds. If one is compromised, `lastReleasedAt` and a counter cannot answer
the only question that follows: *what read this key, and when did it start?*

`VaultService.release` also has **no production caller** today — every reference
in the tree is a test. So the history can be built before there is anything to
lose, which is the cheap moment to build it.

## What "done" looks like

- One row per release: when, which key, which executor identity, which run. Append
  only. A history a compromised path can edit is not evidence.
- The admin view reads it and **exposes no key material and no tenant identifier**
  — the same rule `DOS-delivery-observability` A12 asserts by seeding a distinctive
  id and grepping the serialised response for it. Copy that test, do not restate it.
- A read is an action and is recorded as one. `DOS-admin` already established this
  for accounts: *"the real risk is that somebody browses accounts they have no
  business in, and only an access log catches that."* A key vault is that argument
  at its strongest.
- The write is void-fired with a catch that logs, per CP §6.8 — a history hiccup
  must never fail a release, because failing a release fails somebody's research.
- Retention is stated. This is a security log; `DR-0001`'s report retention is not
  automatically its retention, and shortening it is not the owner's default.

## Read first

`spec-DOS-key-vault.md` "Deferred, and why" · `spec-DOS-admin.md` §9 for the
audit-row shape and the reads-are-audited argument ·
`spec-DOS-delivery-observability.md` A12 · `apps/api/src/vault/vault.service.ts`.
