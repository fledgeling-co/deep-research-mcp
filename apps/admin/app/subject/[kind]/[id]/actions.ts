'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { MAX_SUSPENSION_REASON, adminSubjectKindSchema } from '@dossier/contract';
import { requireAdmin } from '@/lib/auth-admin';
import { actionSameOrigin } from '@/lib/origin';
import { reinstateSubject, suspendSubject } from '@/lib/api-admin';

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
