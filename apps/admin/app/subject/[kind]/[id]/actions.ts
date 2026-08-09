'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { MAX_SUSPENSION_REASON, adminSubjectKindSchema } from '@dossier/contract';
import { requireAdmin } from '@/lib/auth-admin';
import { actionSameOrigin } from '@/lib/origin';
import { detachFleet, reinstateSubject, suspendSubject } from '@/lib/api-admin';

/**
 * The console's two writes.
 *
 * Both run the same four steps, in this order (CP §3, §6.1): authenticate,
 * check the origin, validate with Zod, act. A Server Action is reachable as a
 * direct POST regardless of what the UI drew, so none of these steps may rely
 * on the form having been rendered.
 *
 * The acting admin comes from the verified session and **never from the form**.
 * It is the field the audit row is for, and a form-supplied actor would let
 * anyone who reached this endpoint sign somebody else's name to a suspension.
 */

const holdSchema = z
  .object({
    kind: adminSubjectKindSchema,
    id: z.string().trim().min(1).max(128),
    reason: z.string().trim().min(1).max(MAX_SUSPENSION_REASON),
  })
  .strict();

const liftSchema = z
  .object({
    kind: adminSubjectKindSchema,
    id: z.string().trim().min(1).max(128),
  })
  .strict();

const detachSchema = z
  .object({
    fleetId: z.string().trim().min(1).max(128),
    reason: z.string().trim().min(1).max(MAX_SUSPENSION_REASON),
  })
  .strict();

export type HoldState = { error: string | null };

export async function suspendAction(_prev: HoldState, form: FormData): Promise<HoldState> {
  const session = await requireAdmin();
  if (!(await actionSameOrigin())) return { error: 'Request rejected: unexpected origin.' };

  const parsed = holdSchema.safeParse({
    kind: form.get('kind'),
    id: form.get('id'),
    reason: form.get('reason'),
  });
  if (!parsed.success) {
    return { error: 'A suspension needs a reason. It is what somebody reviewing this later reads.' };
  }

  try {
    await suspendSubject({
      subject: { kind: parsed.data.kind, id: parsed.data.id },
      reason: parsed.data.reason,
      actor: session.email,
    });
  } catch {
    // The upstream message is not surfaced: on these endpoints it echoes the
    // request, which carries the subject (CP §4 A09).
    return { error: 'The API refused the suspension. Nothing was changed.' };
  }

  revalidatePath(`/subject/${parsed.data.kind}/${parsed.data.id}`);
  return { error: null };
}

/**
 * The forced detach.
 *
 * Same four steps as the two above, and the same rule about the actor: it comes
 * from the verified session and never from the form. This is the one action in
 * the console that overrides a holder, so a form-supplied actor would let anyone
 * who reached this endpoint sign somebody else's name to it.
 *
 * The result is carried back rather than only revalidated, because what the
 * detach RETURNED — how many subscriptions went back to the machines, and how
 * many rows could not be decided about — is not visible anywhere on the
 * refreshed page. The stranded count in particular exists to be read once, by
 * the person who just acted, while the support conversation is still open.
 */
export type DetachState = {
  error: string | null;
  detached: { formerAccountId: string; restored: number; stranded: number } | null;
  notLinked: boolean;
};

export const detachIdle: DetachState = { error: null, detached: null, notLinked: false };

export async function detachAction(_prev: DetachState, form: FormData): Promise<DetachState> {
  const session = await requireAdmin();
  if (!(await actionSameOrigin())) {
    return { ...detachIdle, error: 'Request rejected: unexpected origin.' };
  }

  const parsed = detachSchema.safeParse({
    fleetId: form.get('fleetId'),
    reason: form.get('reason'),
  });
  if (!parsed.success) {
    return {
      ...detachIdle,
      error:
        'A detach needs a reason. It is the only action here that overrides the account holding these machines.',
    };
  }

  let outcome;
  try {
    outcome = await detachFleet({
      fleetId: parsed.data.fleetId,
      reason: parsed.data.reason,
      actor: session.email,
    });
  } catch {
    // The upstream message is not surfaced: on these endpoints it echoes the
    // request, which carries the fleet (CP §4 A09).
    return { ...detachIdle, error: 'The API refused the detach. Nothing was changed.' };
  }

  revalidatePath(`/subject/fleet/${parsed.data.fleetId}`);
  if (outcome.kind === 'not-linked') return { ...detachIdle, notLinked: true };
  return {
    error: null,
    notLinked: false,
    detached: {
      formerAccountId: outcome.formerAccountId,
      restored: outcome.restored,
      stranded: outcome.stranded,
    },
  };
}

export async function reinstateAction(_prev: HoldState, form: FormData): Promise<HoldState> {
  const session = await requireAdmin();
  if (!(await actionSameOrigin())) return { error: 'Request rejected: unexpected origin.' };

  const parsed = liftSchema.safeParse({ kind: form.get('kind'), id: form.get('id') });
  if (!parsed.success) return { error: 'Could not identify the subject to reinstate.' };

  try {
    await reinstateSubject({
      subject: { kind: parsed.data.kind, id: parsed.data.id },
      actor: session.email,
    });
  } catch {
    return { error: 'The API refused the reinstatement. The hold is still in place.' };
  }

  revalidatePath(`/subject/${parsed.data.kind}/${parsed.data.id}`);
  return { error: null };
}
