/**
 * The run label: the words a charge carries.
 *
 * Its own module rather than a section of `ledger.ts`, because `budget.ts`
 * needs `runLabelSchema` for `commitRequestSchema` and `ledger.ts` needs
 * `budget.ts` for `Cents`. Left together those two form an import cycle whose
 * failure mode is a schema that is `undefined` at module-evaluation time — a
 * bug that appears only in whichever entry point happens to load first, and
 * therefore not in the test that would catch it. One leaf module both can
 * import removes the cycle rather than ordering around it.
 *
 * Nothing here imports anything but zod. Keep it that way.
 */

import { z } from 'zod';

// ── provenance ────────────────────────────────────────────────────────────────

export const LABEL_PROVENANCES = ['generated', 'provisional', 'unavailable'] as const;
export const labelProvenanceSchema = z.enum(LABEL_PROVENANCES);
/**
 * Where a row's words came from. Three cases and deliberately no fourth:
 *
 * - `generated` — the model produced both. The normal end state.
 * - `provisional` — the charge committed before generation returned. Expected,
 *   and expected to be replaced.
 * - `unavailable` — generation ran and failed. **Terminal, and stated on the
 *   row.** A failed title that silently shows the user's own question back,
 *   dressed as a title, is the opaque debit this feature exists to abolish.
 */
export type LabelProvenance = z.infer<typeof labelProvenanceSchema>;

export const MAX_LABEL_TITLE = 300;
export const MAX_LABEL_SUMMARY = 600;

/**
 * `.min(1)` plus an explicit blank check rather than `.trim().min(1)`.
 *
 * Zod's trim is a mutating check whose interaction with later checks is a
 * version-sensitive detail, and this is the one invariant the whole feature
 * rests on. Checking the trimmed length explicitly says what is meant and
 * cannot change under a minor upgrade.
 */
export const runLabelSchema = z.object({
  title: z.string().min(1).max(MAX_LABEL_TITLE).refine((s) => s.trim().length > 0, {
    message: 'title must not be blank',
  }),
  summary: z.string().min(1).max(MAX_LABEL_SUMMARY).refine((s) => s.trim().length > 0, {
    message: 'summary must not be blank',
  }),
  provenance: labelProvenanceSchema,
});
export type RunLabel = z.infer<typeof runLabelSchema>;

/** What a `provisional` row says while the real summary is still coming. */
export const PROVISIONAL_SUMMARY = "Summary pending — this run's label is provisional.";
/** What an `unavailable` row says instead of pretending. */
export const UNAVAILABLE_SUMMARY = 'The title for this run could not be generated.';
/** The last resort, for a run with no usable question text at all. */
export const UNTITLED_RUN_TITLE = 'Untitled run';

/**
 * How wide a derived title is allowed to get before it is cut.
 *
 * The mock's longest title — "Vector DB memory claims, vendor by vendor" — is
 * 40 characters, and the row truncates with an ellipsis at render width anyway.
 * This is the semantic cap, not the visual one.
 */
export const DERIVED_TITLE_LIMIT = 96;

/**
 * Cut at CODE POINTS, not UTF-16 units and not grapheme clusters.
 *
 * This function has a Swift twin, and the three candidate units disagree. UTF-16
 * units differ between the languages for anything outside the BMP; grapheme
 * clusters require a segmentation table whose version would then be part of the
 * contract. Code points are what `Array.from` and `String.unicodeScalars` both
 * produce, identically, with no library — so that is the unit the fixture table
 * can actually pin.
 *
 * The word-boundary preference below does most of the work of not splitting a
 * grapheme in practice, without making Unicode's version a wire concern.
 */
function cutToLimit(text: string, limit: number): string {
  const points = Array.from(text);
  if (points.length <= limit) return text;

  const hard = points.slice(0, limit).join('');
  const lastSpace = hard.lastIndexOf(' ');
  // Only prefer the word boundary when it leaves a usable amount of title; a
  // question whose first word is longer than the limit would otherwise cut to
  // nothing and reintroduce the blank title this file exists to prevent.
  const body = lastSpace >= limit / 2 ? hard.slice(0, lastSpace) : hard;
  return `${body.trimEnd()}…`;
}

const SENTENCE_END = /[.?!]/u;

/**
 * A question in, a valid label out. **Total** — there is no input for which
 * this returns a blank title, which is what lets `RunLabel` be required.
 *
 * Used at commit time, when the model's title has not arrived yet, and again
 * when generation fails. The two differ only in what the summary says, because
 * "not yet" and "never" are different facts and a user acting on the row needs
 * to know which one they are looking at.
 */
export function labelFromQuestion(
  question: string,
  provenance: Extract<LabelProvenance, 'provisional' | 'unavailable'> = 'provisional',
): RunLabel {
  const collapsed = question.replace(/\s+/gu, ' ').trim();
  const summary = provenance === 'provisional' ? PROVISIONAL_SUMMARY : UNAVAILABLE_SUMMARY;
  if (collapsed.length === 0) return { title: UNTITLED_RUN_TITLE, summary, provenance };

  // The first sentence of a research question is nearly always its subject; the
  // rest is scope and qualification that a one-line title cannot carry anyway.
  const match = SENTENCE_END.exec(collapsed);
  const firstSentence =
    match === null || match.index < 12 ? collapsed : collapsed.slice(0, match.index);

  const title = cutToLimit(firstSentence.trim(), DERIVED_TITLE_LIMIT);
  return { title: title.length === 0 ? UNTITLED_RUN_TITLE : title, summary, provenance };
}

/**
 * Apply a generated label over an existing one. A generated label is never
 * downgraded to a provisional one.
 *
 * The upgrade arrives asynchronously — generation finishes after the charge —
 * and a retry or an out-of-order delivery must not put the placeholder back on
 * a row that already reads properly.
 */
export function upgradeLabel(current: RunLabel, incoming: RunLabel): RunLabel {
  if (current.provenance === 'generated' && incoming.provenance !== 'generated') return current;
  return incoming;
}
