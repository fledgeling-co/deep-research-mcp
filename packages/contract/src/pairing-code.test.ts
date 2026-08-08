import { describe, expect, it } from 'vitest';
import {
  PAIRING_ALPHABET,
  PAIRING_CODE_ENTROPY_BITS,
  PAIRING_CODE_LENGTH,
  formatPairingCode,
  generatePairingCode,
  isWellFormedPairingCode,
  normalisePairingCode,
} from './pairing-code';

describe('the alphabet', () => {
  it('excludes every character a person mishears or misreads', () => {
    for (const banned of ['0', '1', 'I', 'L', 'O', 'S', 'U', 'Z']) {
      expect(PAIRING_ALPHABET).not.toContain(banned);
    }
  });

  it('contains every character the design mock prints', () => {
    // dossier-pairing-mock.html shows `K7M · 4QP · 92X` and `R4T · 8HN · 67B`.
    //
    // The mock originally printed `61B`. A `1` cannot appear in a real code —
    // spoken, it is indistinguishable from `I`; set in the mock's own mono face
    // it is a hair from `l` — and the mock's caption states the code's purpose is
    // to be "read aloud in a room". The illustrative glyph contradicted the
    // caption, so the mock was corrected to `67B` rather than the alphabet being
    // widened to admit the character it exists to exclude. This test is the guard
    // that keeps the two in step.
    for (const c of 'K7M4QP92XR4T8HN67B') expect(PAIRING_ALPHABET).toContain(c);
  });

  it('has no duplicates', () => {
    expect(new Set(PAIRING_ALPHABET).size).toBe(PAIRING_ALPHABET.length);
  });

  it('carries at least 40 bits over nine characters', () => {
    expect(PAIRING_CODE_ENTROPY_BITS).toBeGreaterThan(40);
  });
});

describe('generatePairingCode', () => {
  it('produces nine in-alphabet characters', () => {
    const code = generatePairingCode(() => 0);
    expect(code).toHaveLength(PAIRING_CODE_LENGTH);
    expect(isWellFormedPairingCode(code)).toBe(true);
  });

  it('draws every character from the injected source', () => {
    let i = 0;
    const code = generatePairingCode(() => i++ % PAIRING_ALPHABET.length);
    expect(code).toBe(PAIRING_ALPHABET.slice(0, PAIRING_CODE_LENGTH));
  });

  it('refuses a source that returns out-of-range values rather than truncating', () => {
    expect(() => generatePairingCode(() => PAIRING_ALPHABET.length)).toThrow();
    expect(() => generatePairingCode(() => -1)).toThrow();
    expect(() => generatePairingCode(() => 1.5)).toThrow();
  });
});

describe('normalisePairingCode', () => {
  it('accepts every shape a user can produce from the displayed code', () => {
    // The mock displays `K7M · 4QP · 92X`; a user may copy it whole, type it in
    // lower case, or separate it with spaces or hyphens.
    for (const input of ['K7M · 4QP · 92X', 'k7m 4qp 92x', 'K7M-4QP-92X', 'K7M4QP92X']) {
      expect(normalisePairingCode(input)).toBe('K7M4QP92X');
    }
  });

  it('drops confusable characters rather than silently mapping them', () => {
    // `O` is not in the alphabet, so it cannot have been part of a real code.
    expect(normalisePairingCode('K7MO')).toBe('K7M');
  });
});

describe('formatPairingCode', () => {
  it('groups in threes exactly as DESIGN.md §3 specifies', () => {
    expect(formatPairingCode('K7M4QP92X')).toBe('K7M · 4QP · 92X');
  });
});

describe('isWellFormedPairingCode', () => {
  it('rejects the wrong length and out-of-alphabet input', () => {
    expect(isWellFormedPairingCode('K7M4QP92')).toBe(false);
    expect(isWellFormedPairingCode('K7M4QP92XX')).toBe(false);
    expect(isWellFormedPairingCode('K7M 4QP 92X')).toBe(false);
    expect(isWellFormedPairingCode('K7M4QP92X')).toBe(true);
  });
});
