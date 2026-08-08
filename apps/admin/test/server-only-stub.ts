// Stands in for the `server-only` marker package under vitest.
//
// That package's default entry throws on import, which is the point: it stops a
// Server Component module being pulled into a client bundle at build time.
// Under vitest there is no client bundle, so the throw only makes every
// server-side module untestable. The package ships an empty entry for this
// case but exposes it only under the `react-server` export condition, and
// turning that condition on globally would change how React and Next resolve
// too — so this file is the narrower substitute.
//
// The real guard is untouched: `next build` and `next dev` still resolve the
// throwing entry.
export {};
