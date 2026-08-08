'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireAdmin } from '@/lib/auth-admin';
import { lookupAccount } from '@/lib/api-admin';
import { actionSameOrigin } from '@/lib/origin';

/**
 * Resolve whatever the operator typed to a subject, and go there.
 *
 * **A Server Action is a direct POST endpoint** (CP §3), so this authenticates,
 * checks the origin and validates before it does anything — the same four steps
 * a Route Handler runs, in the same order, because being reachable from a form
 * is not a security property.
 *
 * The result is a REDIRECT to `/subject/<kind>/<id>` rather than a rendered
 * page, and that is deliberate: an email must never appear in a URL (CP §4
 * cross-cutting — query strings end up in access logs, referrers and
 * analytics). The account id in the path is an opaque ObjectId, which is the
 * least identifying handle that still addresses the right person.
 */

const searchSchema = z
  .object({
    mode: z.enum(['email', 'account', 'fleet']),
    query: z.string().trim().min(1).max(320),
  })
  .strict();

export type SearchState = { error: string | null };

export async function findSubject(_prev: SearchState, form: FormData): Promise<SearchState> {
  const session = await requireAdmin();
  if (!(await actionSameOrigin())) return { error: 'Request rejected: unexpected origin.' };

  const parsed = searchSchema.safeParse({
    mode: form.get('mode'),
    query: form.get('query'),
  });
  if (!parsed.success) return { error: 'Enter an email address, an account id or a fleet id.' };

  const { mode, query } = parsed.data;

  if (mode === 'account') redirect(`/subject/account/${encodeURIComponent(query)}`);
  if (mode === 'fleet') redirect(`/subject/fleet/${encodeURIComponent(query)}`);

  if (!z.string().email().safeParse(query).success) {
    return { error: 'That is not an email address.' };
  }

  // Wrapped because an unreachable — or unconfigured — `apps/web` would
  // otherwise throw out of the action and render the error boundary, which
  // tells an operator nothing and loses what they typed. `redirect` throws its
  // own control-flow signal, so it is called OUTSIDE this block.
  let found: Awaited<ReturnType<typeof lookupAccount>>;
  try {
    found = await lookupAccount({ email: query, actor: session.email });
  } catch {
    return { error: 'Could not reach the account directory. This is not a statement about whether that address exists.' };
  }

  if (!found.found) {
    return {
      error:
        'No account with that address. If they only ever paired a Mac, look them up by fleet id.',
    };
  }
  redirect(`/subject/account/${encodeURIComponent(found.accountId)}`);
}
