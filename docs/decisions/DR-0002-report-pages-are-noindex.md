# DR-0002 — published report pages are `noindex`

**Status:** Accepted
**Owner:** engineering
**Date:** 9 August 2026
**Recorded by:** `DOS-env-hygiene`. The decision itself is older — it was made in
`DOS-reports` and lived only in a config comment and a test name.
**Governs:** `apps/web/next.config.ts` (`X-Robots-Tag` on `/r/:path*`),
`apps/web/app/r/[slug]/document.tsx` (the `noindex` meta tag)

## Decision

A published report page is excluded from search indexes, in two places because
one is not enough:

- **`<meta name="robots" content="noindex">`** on the report document, and on
  every unavailable state of it.
- **`X-Robots-Tag: noindex, nofollow`** as a response header on `/r/:path*`. The
  download routes serve `.md` and `.html` files, which cannot carry a meta tag;
  the header is the only way to say it there.

The same block also sets `Referrer-Policy: no-referrer` on `/r/:path*`, for the
same underlying reason.

## Why

**The slug IS the access control.** A published report URL carries a
22-character, ≥128-bit CSPRNG slug (`spec-DOS-reports.md` AC4), and there is no
other check on reading one. That makes the URL a capability: whoever holds the
link can read the report, and holding the link is the whole of the permission
model (A12).

A search index defeats a capability URL completely. It converts "readable by
whoever you sent it to" into "findable by anyone who searches the right phrase",
which is not a weakening of the access control — it is its removal. The
`Referrer-Policy` beside it closes the same hole from the other direction: a
report cites external sources, and without it the capability travels in a
`Referer` header to every site the report links to.

"Readable by whoever holds the link" is the product. "Findable by search" was
never part of it, and the two cannot both be true.

Note what this is **not**: it is not a claim that `noindex` is a security
control. A crawler that ignores it is not stopped by it. It is the correct
instruction to a well-behaved crawler, and unguessability is what actually
protects the report.

## Reversal cost

**Two lines to remove, and a different access-control story to build first.**

Removing `noindex` without replacing the capability-URL model would publish
every report ever created to search. Any future "make this report public and
discoverable" feature is therefore an explicit, opt-in, per-report choice with
its own surface — never a change to this default.

## Alternatives considered

| Option | What it changes |
|---|---|
| **Indexable by default** | Reports become discoverable content and possibly a marketing surface. Every report published by anyone becomes public; incompatible with a slug-as-access-control model. Rejected. |
| **Meta tag only** | Simpler. The `.md` and `.html` download routes carry no meta tag, so the files stay indexable — the hole the header exists to close. Rejected. |
| **Per-report opt-in to indexing** | The right shape for a future "publish publicly" feature. Needs a surface, a stored flag and a conditional header. Not built; this record is the default it would sit on top of. |
| **`robots.txt` disallow** | A single site-wide request, easy to get wrong, and it does not travel with a file the way a header does. It is also advice about crawling rather than about indexing. Rejected. |
