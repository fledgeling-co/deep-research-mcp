# DOS-macos-reports — the Mac's Reports section

**Surface:** macos
**Pipeline:** native / device-gated
**Priority:** P1
**Source:** deferred by DOS-exports

## What

`ShellSection.reports` still renders the shell's empty state. Build the reports
list and the reader: AI title plus one-line summary per row, the serif reading
register, the sources rail, and the `Download .md` / `Copy URL` actions the
mock's toolbar carries.

## Why

The macOS shell has a Reports section in its sidebar that has never shown a
report. `DOS-exports` built the export engine and tested it, then stopped because
the reader that hosts those actions is a different surface. Everything it needs
exists: the report store, the public URL, the export engine and the reading
register are all merged.

## Acceptance sketch

- Rows carry title and summary; a bare filename is not an acceptable row.
- The reader uses the serif reading register at a 68ch measure with the sources
  rail right, per DESIGN.md §4, and carries no proof-red in the reading column.
- Export actions call the merged engine rather than a second download path.
- Empty, loading and offline states all exist — reports already on device stay
  readable offline.

## Open questions

- Whether the reader renders the published HTML or re-renders from markdown.
