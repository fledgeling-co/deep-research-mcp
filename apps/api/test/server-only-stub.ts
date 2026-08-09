// Stands in for the `server-only` marker package under jest.
//
// Same substitution `apps/admin/test/server-only-stub.ts` makes under vitest,
// and for the same reason: that package's default entry throws on import to
// stop a Server Component module reaching a client bundle, and under a test
// runner there is no client bundle — only a module that cannot be imported.
//
// It exists here so `test/admin-hop.spec.ts` can import the REAL admin client
// rather than a copy of it. The real guard is untouched: `next build` and
// `next dev` still resolve the throwing entry.
export {};
