/**
 * Where a run executes — its own leaf module, for the same reason `label.ts` is
 * one.
 *
 * `budget.ts` needs it for `preflightRequestSchema` and `credits.ts` needs it
 * for the funding rule, and `credits.ts` already imports `budget.ts`. Declaring
 * it in either would make the other's import a cycle, whose failure mode is a
 * schema that is `undefined` at module-evaluation time — a bug that appears
 * only in whichever entry point happens to load first, and therefore not in the
 * test that would catch it.
 *
 * Nothing here imports anything but zod. Keep it that way.
 */

import { z } from 'zod';

/**
 * Defaults to `local` everywhere it appears. A caller that does not say is
 * assumed to be spending its own keys on its own machine, which is the safe
 * default in exactly the direction that matters: it never silently spends ours.
 */
export const RUN_EXECUTIONS = ['local', 'cloud'] as const;
export const runExecutionSchema = z.enum(RUN_EXECUTIONS);
export type RunExecution = z.infer<typeof runExecutionSchema>;
