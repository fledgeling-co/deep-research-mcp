import type { ReactElement } from 'react';

/**
 * Render a document element to a complete HTML string.
 *
 * The import is dynamic for a specific reason, not as a style choice. Next's
 * App Router rejects a STATIC `react-dom/server` import anywhere in a route's
 * module graph — the check assumes anything reachable from `app/` is a Server
 * Component, where its advice ("render the content directly instead") is right.
 * A Route Handler that IS the renderer of a standalone document is the case the
 * check has no category for, and the plan's A11 needs it: exact 404/410/200
 * statuses, a per-response CSP, and zero client JavaScript are all things an
 * App Router page cannot give this surface. Moving the import to a module
 * outside `app/` does not help — the restriction is transitive.
 *
 * So it is deferred to call time, which Turbopack accepts, and which costs one
 * module resolution on a page that is already doing a database read and a blob
 * fetch. Keeping it in this one module means there is a single place to revisit
 * if Next ever grows a supported way to say "this file is not a component".
 */
export async function renderDocument(element: ReactElement): Promise<string> {
  const { renderToStaticMarkup } = await import('react-dom/server');
  return `<!doctype html>${renderToStaticMarkup(element)}`;
}
