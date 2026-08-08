/**
 * The pairing code: the one string a user reads aloud across a room.
 *
 * Every constant here is taken from `design/mocks/html/dossier-pairing-mock.html`
 * (`K7M · 4QP · 92X`, nine characters grouped in threes) and DESIGN.md §3, not
 * invented. Both the cloud transport (`apps/api`) and the LAN transport (the Mac
 * itself) enforce these rules; a divergence between them would be a security
 * hole, which is why they live in one place.
 */

/**
 * 28 symbols. Excludes every pair that a person mishears or misreads when the
 * code is spoken across a room or squinted at on another screen:
 * `0`/`O`, `1`/`I`/`L`, `5`/`S`, `U` (sounds like `V`), `Z` (looks like `2`).
 */
export const PAIRING_ALPHABET = '23456789ABCDEFGHJKMNPQRTVWXY';

export const PAIRING_CODE_LENGTH = 9;
export const PAIRING_CODE_GROUP_SIZE = 3;

/** The separator the mocks display between groups. */
export const PAIRING_CODE_SEPARATOR = ' · ';

/**
 * log2(28) * 9 ≈ 43.3 bits — about 1.1e13 possibilities.
 *
 * Entropy alone is deliberately NOT the control: the brief flags a spoken
 * nine-character code as guessable if attempts are unbounded, and it is right.
 * The controls are the five-minute TTL and the five-attempt lockout in
 * `policy.ts`. This number exists so a reviewer can check the arithmetic rather
 * than take the claim on trust.
 */
export const PAIRING_CODE_ENTROPY_BITS = Math.log2(PAIRING_ALPHABET.length) * PAIRING_CODE_LENGTH;

/**
 * A source of uniform integers in `[0, maxExclusive)`.
 *
 * Injected so tests are deterministic. Production passes `crypto.randomInt`,
 * which rejection-samples internally and is therefore free of the modulo bias a
 * naive `randomBytes(1)[0] % 28` would introduce over a 28-symbol alphabet
 * (CP §4 A02: never `Math.random()` for anything security-bearing).
 */
export type RandomInt = (maxExclusive: number) => number;

export function generatePairingCode(randomInt: RandomInt): string {
  let out = '';
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    const index = randomInt(PAIRING_ALPHABET.length);
    if (!Number.isInteger(index) || index < 0 || index >= PAIRING_ALPHABET.length) {
      throw new Error('randomInt returned a value outside the alphabet range');
    }
    out += PAIRING_ALPHABET[index];
  }
  return out;
}

/**
 * What a user typed becomes what was issued.
 *
 * Upper-cases and drops everything outside the alphabet, so `k7m 4qp-92x`,
 * `K7M · 4QP · 92X` and `K7M4QP92X` are the same code. Without this a user who
 * copied the displayed form — separators and all — would be told they got it
 * wrong, and would burn one of five attempts on the app's own formatting.
 */
export function normalisePairingCode(input: string): string {
  let out = '';
  for (const raw of input.toUpperCase()) {
    if (PAIRING_ALPHABET.includes(raw)) out += raw;
  }
  return out;
}

/** `K7M4QP92X` -> `K7M · 4QP · 92X`. Display only; never compared. */
export function formatPairingCode(code: string): string {
  const groups: string[] = [];
  for (let i = 0; i < code.length; i += PAIRING_CODE_GROUP_SIZE) {
    groups.push(code.slice(i, i + PAIRING_CODE_GROUP_SIZE));
  }
  return groups.join(PAIRING_CODE_SEPARATOR);
}

/** True when the normalised form is exactly nine in-alphabet characters. */
export function isWellFormedPairingCode(code: string): boolean {
  return code.length === PAIRING_CODE_LENGTH && normalisePairingCode(code) === code;
}
