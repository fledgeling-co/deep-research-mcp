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
 * Why no generated pair will ever arrive.
 *
 * Three reasons, one provenance. `unavailable` already answers the only
 * machine-facing question a provenance exists to answer — *is this label real,
 * and will it improve?* — and the answer is identically "no" for all three. So
 * this does **not** become a fourth provenance; it selects the sentence a human
 * reads, which is free text on the wire already.
 *
 * The distinction is worth drawing because the sentences are not
 * interchangeable. Telling somebody "the title for this run could not be
 * generated" about a run that was cancelled before it wrote anything implies a
 * report existed and an attempt was made. Both are false, and a small lie by
 * implication is still the guessing this product's whole claim is against.
 */
export const LABEL_UNAVAILABLE_REASONS = [
  'generation-failed',
  'no-report',
  'no-summary-model',
] as const;
export const labelUnavailableReasonSchema = z.enum(LABEL_UNAVAILABLE_REASONS);
export type LabelUnavailableReason = z.infer<typeof labelUnavailableReasonSchema>;

/** A run that produced nothing to summarise: failed, stalled, cancelled, refused. */
export const NO_REPORT_SUMMARY = 'This run produced no report to summarise.';
/** A deployment with no utility model: generation never ran and was never billed. */
export const NO_SUMMARY_MODEL_SUMMARY = 'No summary model is configured for this run.';

/**
 * The sentence for each reason.
 *
 * Exported as one named record rather than as loose strings so a copy edit
 * lands in a single place, the Swift twin can be pinned against it by fixture,
 * and no caller has occasion to write the text out by hand. **Nothing branches
 * on these strings** — `provenance` is the discriminant, and matching on prose
 * is how a wording change silently breaks a client.
 */
export const UNAVAILABLE_SUMMARIES: Readonly<Record<LabelUnavailableReason, string>> = {
  'generation-failed': UNAVAILABLE_SUMMARY,
  'no-report': NO_REPORT_SUMMARY,
  'no-summary-model': NO_SUMMARY_MODEL_SUMMARY,
};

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
 * Cut so the result satisfies the **schema's** limit, not just the code-point one.
 *
 * `cutToLimit` counts code points, deliberately, so the Swift twin can agree
 * without a segmentation table. `z.string().max()` counts UTF-16 units. Those
 * two units differ by up to a factor of two outside the BMP, so a title of 300
 * astral code points is 601 UTF-16 units and is refused by the very schema that
 * the cut exists to satisfy.
 *
 * `labelFromQuestion` never meets this because it cuts to `DERIVED_TITLE_LIMIT`
 * (96), which cannot exceed 300 units however astral the question — but that is
 * a margin it happens to have, not a property it was given, so this does not
 * rely on the same luck. A generated pair IS cut at the wire limit itself, and
 * an emoji-heavy title is an ordinary thing for a model to write.
 *
 * The word-boundary path is untouched for text inside the BMP, where the two
 * units coincide — which is every case the merged ledger fixture pins.
 */
function cutToWireLimit(text: string, limit: number): string {
  const cut = cutToLimit(text, limit);
  if (cut.length <= limit) return cut;

  const kept: string[] = [];
  let units = 0;
  for (const point of text) {
    // `limit - 1` leaves room for the ellipsis that marks the cut.
    if (units + point.length > limit - 1) break;
    kept.push(point);
    units += point.length;
  }
  return `${kept.join('').trimEnd()}…`;
}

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

/**
 * Apply a generated pair over an existing label, or fall back honestly.
 *
 * **This is the only way a label becomes `generated`.** There is deliberately
 * no constructor that takes a provenance, because the one failure this feature
 * cannot ship is a fabricated pair wearing the provenance that means "a model
 * really wrote this".
 *
 * Both fields are **cut to the label's own limits**, and that is a real defect
 * guard rather than defensive habit: the engine's run store permits a summary
 * of 5,000 characters while `runLabelSchema` permits 600, so an ordinary
 * engine-generated summary can be nine times the length the wire accepts.
 * Passing it through unmodified turns a successful generation into a 400 at
 * the commit endpoint — a run that worked, labelled as one that failed.
 *
 * A blank or whitespace-only field is treated as a generation failure rather
 * than stored, because a `generated` label whose summary is a space is the
 * unlabelled row with extra steps.
 */
export function applyGeneratedPair(current: RunLabel, title: string, summary: string): RunLabel {
  const cleanTitle = title.replace(/\s+/gu, ' ').trim();
  const cleanSummary = summary.replace(/\s+/gu, ' ').trim();
  if (cleanTitle.length === 0 || cleanSummary.length === 0) {
    return resolveSettledLabel(current, 'generation-failed');
  }
  return {
    title: cutToWireLimit(cleanTitle, MAX_LABEL_TITLE),
    summary: cutToWireLimit(cleanSummary, MAX_LABEL_SUMMARY),
    provenance: 'generated',
  };
}

/**
 * Close out a label whose run has settled without a generated pair.
 *
 * **`provisional` is a promise.** "Summary pending" tells somebody a real
 * summary is coming; if generation never lands, an unresolved row keeps that
 * promise for ever, which is the unlabelled debit this feature exists to
 * abolish wearing a politer hat. So a settled run either has its pair or says,
 * on the row, why it never will.
 *
 * Only `provisional` resolves. `generated` is never downgraded (the rule
 * `upgradeLabel` already states), and `unavailable` is terminal — re-resolving
 * one would let a later, vaguer reason overwrite the specific reason recorded
 * first. That also makes this idempotent, which matters because a settle can be
 * replayed from a journal any number of times.
 *
 * Call it **on settle only.** While a run is live, `provisional` is simply
 * true, and pre-empting it would state that generation has failed before it
 * has been attempted.
 */
export function resolveSettledLabel(current: RunLabel, reason: LabelUnavailableReason): RunLabel {
  if (current.provenance !== 'provisional') return current;
  return {
    // The title survives. It is already the person's own words, already
    // non-blank by the schema, and keeping it is what makes the row legible as
    // the same row before and after the swap.
    title: current.title,
    summary: UNAVAILABLE_SUMMARIES[reason],
    provenance: 'unavailable',
  };
}
