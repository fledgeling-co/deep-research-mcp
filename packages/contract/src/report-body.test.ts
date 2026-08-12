import { describe, expect, it } from 'vitest';
import {
  clampMaxChars,
  clampReportText,
  DEFAULT_MAX_CHARS,
  isMarkdownArtifactKind,
  MARKDOWN_ARTIFACT_KINDS,
  MAX_MAX_CHARS,
  MIN_MAX_CHARS,
} from './report-body';

describe('the markdown artifact kinds', () => {
  it('is the two text artifacts, and html is not one of them', () => {
    expect([...MARKDOWN_ARTIFACT_KINDS]).toEqual(['source', 'distilled']);
    expect(isMarkdownArtifactKind('html')).toBe(false);
  });

  it('rejects anything that is not one of them, including non-strings', () => {
    expect(isMarkdownArtifactKind('source')).toBe(true);
    expect(isMarkdownArtifactKind('distilled')).toBe(true);
    expect(isMarkdownArtifactKind('Source')).toBe(false);
    expect(isMarkdownArtifactKind('')).toBe(false);
    expect(isMarkdownArtifactKind(undefined)).toBe(false);
    expect(isMarkdownArtifactKind(0)).toBe(false);
  });
});

describe('clampMaxChars', () => {
  it('holds a sensible value unchanged', () => {
    expect(clampMaxChars(5_000)).toBe(5_000);
  });

  it('raises to the floor and lowers to the ceiling', () => {
    expect(clampMaxChars(1)).toBe(MIN_MAX_CHARS);
    expect(clampMaxChars(-100)).toBe(MIN_MAX_CHARS);
    expect(clampMaxChars(MAX_MAX_CHARS + 1)).toBe(MAX_MAX_CHARS);
  });

  it('truncates a fractional ceiling rather than rejecting it', () => {
    expect(clampMaxChars(5_000.9)).toBe(5_000);
  });

  it('falls back to the default for a value that is not a number', () => {
    // A caller that sent `NaN` did not choose a ceiling. Clamping NaN through
    // Math.min/max yields NaN, and a NaN ceiling makes `slice` return the whole
    // string while `truncated` reports false — silent non-truncation, which is
    // the one outcome this module exists to prevent.
    expect(clampMaxChars(Number.NaN)).toBe(DEFAULT_MAX_CHARS);
    expect(clampMaxChars(Number.POSITIVE_INFINITY)).toBe(DEFAULT_MAX_CHARS);
  });
});

describe('clampReportText', () => {
  it('returns the whole text, and no note, when it fits', () => {
    const result = clampReportText('a report', 5_000);
    expect(result.text).toBe('a report');
    expect(result.totalChars).toBe(8);
    expect(result.truncated).toBe(false);
    expect(result.truncationNote).toBeNull();
  });

  it('does not truncate at exactly the ceiling', () => {
    const full = 'x'.repeat(2_000);
    const result = clampReportText(full, 2_000);
    expect(result.truncated).toBe(false);
    expect(result.text).toHaveLength(2_000);
    expect(result.truncationNote).toBeNull();
  });

  it('truncates at one character over, and says so', () => {
    const full = 'x'.repeat(2_001);
    const result = clampReportText(full, 2_000);
    expect(result.truncated).toBe(true);
    expect(result.text).toHaveLength(2_000);
    expect(result.truncationNote).toMatch(/maxChars/);
  });

  it('reports the length of the WHOLE artifact, not of what it returned', () => {
    // The field a caller uses to decide whether to ask for more. If it reported
    // the truncated length it would agree with itself and be useless.
    const result = clampReportText('y'.repeat(9_999), 1_000);
    expect(result.text).toHaveLength(1_000);
    expect(result.totalChars).toBe(9_999);
  });

  it('has a note exactly when it truncated', () => {
    for (const [full, ceiling] of [
      ['', 1_000],
      ['short', 1_000],
      ['z'.repeat(1_001), 1_000],
      ['z'.repeat(300_000), MAX_MAX_CHARS],
    ] as const) {
      const result = clampReportText(full, ceiling);
      expect(result.truncationNote === null).toBe(!result.truncated);
    }
  });

  it('clamps the ceiling before applying it', () => {
    // A caller asking for 5 characters gets the floor, not 5.
    const result = clampReportText('w'.repeat(50_000), 5);
    expect(result.text).toHaveLength(MIN_MAX_CHARS);
    expect(result.truncated).toBe(true);
  });
});
