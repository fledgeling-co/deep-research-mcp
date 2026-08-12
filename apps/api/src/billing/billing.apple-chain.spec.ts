import { execFileSync } from 'node:child_process';
import { createPrivateKey, sign as signPayload, X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JwsAppleWebhooks, WebhookVerificationError } from './billing.webhooks';

/**
 * The verifier's first positive-path test — and the reason it had to exist.
 *
 * `billing.webhooks.spec.ts` tests every refusal and no acceptance, and records
 * why: producing a document this verifier accepts needs an Apple-signed payload
 * or a generated certificate authority, and that gate had neither. But **a
 * verifier tested only on refusals could be `return false` and pass every one of
 * those tests.** That is this repo's own rule, from `CLAUDE.md`: prove an
 * instrument can produce both answers before believing either.
 *
 * So this file generates its own three-certificate chain — root → intermediate →
 * leaf — signs a transaction with the leaf key, and pins the *generated* root
 * through the constructor argument that already existed for it. No production
 * code changed to make this testable.
 *
 * What it proves: the chain walk, the validity windows, the root pin, the
 * `ieee-p1363` signature encoding, the bundle assertion and the environment
 * assertion all **accept** a well-formed document — and then refuse each
 * single-fact mutation of that same document. One generator produces both
 * answers, which is what makes either believable.
 *
 * What it does not prove: anything about Apple's real chain. That boundary is
 * §6 of the spec and no test in this repo can cross it.
 *
 * Nothing here is a credential. The chain is generated per run into a temp
 * directory and deleted afterwards; no key is committed.
 *
 * `openssl` missing is a **failure**, named, never a skip — a skip reported as a
 * pass is the failure mode this repo has already closed twice.
 */

const BUNDLE = 'app.dossier.ios';
const ENVIRONMENT = 'Production';

type Chain = {
  /** [leaf, intermediate, root] — the order Apple puts in `x5c`. */
  x5c: string[];
  leafKeyPem: string;
  rootFingerprint: string;
};

let dir: string;
let chain: Chain;

/**
 * Certificates are generated with real validity windows starting at the wall
 * clock, so the accept case reads `Date.now` rather than a frozen constant. A
 * fixed timestamp would pass today and fail the day the window moved past it —
 * a test that expires is a test that will one day lie about the code.
 */
function generateChain(at: string): Chain {
  const run = (...args: string[]): void => {
    execFileSync('openssl', args, { cwd: at, stdio: 'pipe' });
  };

  writeFileSync(join(at, 'ca.ext'), 'basicConstraints=critical,CA:TRUE\n', 'utf8');

  run('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'root.key');
  run(
    'req', '-x509', '-new', '-key', 'root.key', '-sha256', '-days', '2',
    '-out', 'root.crt', '-subj', '/CN=Dossier Test Root',
    '-addext', 'basicConstraints=critical,CA:TRUE',
  );

  run('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'int.key');
  run('req', '-new', '-key', 'int.key', '-out', 'int.csr', '-subj', '/CN=Dossier Test Intermediate');
  run(
    'x509', '-req', '-in', 'int.csr', '-CA', 'root.crt', '-CAkey', 'root.key',
    '-CAcreateserial', '-out', 'int.crt', '-days', '2', '-sha256', '-extfile', 'ca.ext',
  );

  run('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'leaf.key');
  run('req', '-new', '-key', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=Dossier Test Leaf');
  run(
    'x509', '-req', '-in', 'leaf.csr', '-CA', 'int.crt', '-CAkey', 'int.key',
    '-CAcreateserial', '-out', 'leaf.crt', '-days', '2', '-sha256',
  );

  const der = (name: string): X509Certificate =>
    new X509Certificate(readFileSync(join(at, name), 'utf8'));

  const leaf = der('leaf.crt');
  const intermediate = der('int.crt');
  const root = der('root.crt');

  return {
    x5c: [leaf, intermediate, root].map((certificate) => certificate.raw.toString('base64')),
    leafKeyPem: readFileSync(join(at, 'leaf.key'), 'utf8'),
    rootFingerprint: root.fingerprint256,
  };
}

beforeAll(() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'pipe' });
  } catch (cause) {
    throw new Error(
      'openssl is required to generate the test certificate chain and was not runnable. ' +
        'This test fails rather than skips: a verifier with no positive-path test ' +
        'could be `return false` and pass every refusal case.',
      { cause },
    );
  }
  dir = mkdtempSync(join(tmpdir(), 'dossier-apple-chain-'));
  chain = generateChain(dir);
});

afterAll(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

/** A transaction of the shape Apple signs, with every field the grant path reads. */
function claims(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    transactionId: 'txn_100000000001',
    originalTransactionId: 'orig_500000000009',
    productId: 'app.dossier.cloud.monthly',
    expiresDate: 1_790_000_000_000,
    signedDate: 1_786_000_000_000,
    appAccountToken: null,
    type: 'Auto-Renewable Subscription',
    bundleId: BUNDLE,
    environment: ENVIRONMENT,
    ...over,
  };
}

/**
 * Sign a JWS the way Apple does: ES256 over `header.payload`, with the signature
 * as raw r‖s rather than DER. `ieee-p1363` is the flag that says so, on both
 * sides — this test would pass against a verifier missing it only if it were
 * also missing here, so the two are written independently on purpose.
 */
function jws(payload: Record<string, unknown>, over: { x5c?: string[]; alg?: string } = {}): string {
  const header = { alg: over.alg ?? 'ES256', x5c: over.x5c ?? chain.x5c };
  const headerPart = Buffer.from(JSON.stringify(header)).toString('base64url');
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = signPayload(
    'sha256',
    Buffer.from(`${headerPart}.${payloadPart}`, 'utf8'),
    { key: createPrivateKey(chain.leafKeyPem), dsaEncoding: 'ieee-p1363' },
  );
  return `${headerPart}.${payloadPart}.${signature.toString('base64url')}`;
}

const verifierAt = (now: () => number, root = chain.rootFingerprint): JwsAppleWebhooks =>
  new JwsAppleWebhooks(root, BUNDLE, now, ENVIRONMENT);

const verifier = (): JwsAppleWebhooks => verifierAt(Date.now);

describe('JwsAppleWebhooks — accepts a well-formed document', () => {
  /**
   * The one test that could not be written before. Everything else in this file
   * is a mutation of the document it accepts here.
   */
  it('verifies a transaction signed by a chain ending at the pinned root', async () => {
    const event = await verifier().verifyTransaction(jws(claims()));

    expect(event).not.toBeNull();
    expect(event?.source).toBe('apple');
    expect(event?.planId).toBe('monthly');
    // The idempotency key is the transaction's own id, which is what makes a
    // resubmission of the same purchase claim one event rather than two.
    expect(event?.eventId).toBe('txn_100000000001');
    expect(event?.sourceKey).toBe('orig_500000000009');
    expect(event?.sequence).toBe(1_786_000_000_000);
    expect(event?.currentPeriodEnd).toBe(1_790_000_000_000);
    expect(event?.accountId).toBeNull();
    expect(event?.revokedAt).toBeNull();
  });

  /** Apple echoes the token we set at purchase; it is the account binding. */
  it('carries an appAccountToken through from the signed document', async () => {
    const event = await verifier().verifyTransaction(
      jws(claims({ appAccountToken: 'acct_luke' })),
    );
    expect(event?.accountId).toBe('acct_luke');
  });

  /**
   * The webhook path shares the implementation, so it accepts the same chain —
   * and this is also the first proof that the **nested** payload is verified.
   *
   * `signedTransactionInfo` is a separate JWS inside the envelope. Decoding it
   * without verifying would leave the facts that actually matter — the expiry,
   * the revocation date — unauthenticated inside an authenticated wrapper. Here
   * both documents are signed by the generated leaf and both are checked.
   */
  it('accepts the same chain through the notification path, nested payload included', async () => {
    const notification = jws({
      notificationUUID: 'ntf_00000000-0000-4000-8000-000000000001',
      notificationType: 'SUBSCRIBED',
      signedDate: 1_786_000_000_000,
      bundleId: BUNDLE,
      data: { environment: ENVIRONMENT, signedTransactionInfo: jws(claims()) },
    });
    const body = Buffer.from(JSON.stringify({ signedPayload: notification }), 'utf8');

    const event = await verifier().verifyAndParse(body);
    expect(event?.source).toBe('apple');
    expect(event?.planId).toBe('monthly');
    // A notification is keyed by its delivery, a client submission by the
    // transaction — the two tills of the same purchase, keyed differently on
    // purpose so neither can claim the other's idempotency slot.
    expect(event?.eventId).toBe('ntf_00000000-0000-4000-8000-000000000001');
    expect(event?.sourceKey).toBe('orig_500000000009');
  });

  /** The nested document is verified, not merely decoded. */
  it('refuses a notification whose nested transaction was not signed by the chain', async () => {
    const [header, payload] = jws(claims()).split('.');
    const forged = `${header}.${payload}.${Buffer.from('not-a-signature').toString('base64url')}`;
    const notification = jws({
      notificationUUID: 'ntf_00000000-0000-4000-8000-000000000002',
      notificationType: 'SUBSCRIBED',
      signedDate: 1_786_000_000_000,
      bundleId: BUNDLE,
      data: { environment: ENVIRONMENT, signedTransactionInfo: forged },
    });
    const body = Buffer.from(JSON.stringify({ signedPayload: notification }), 'utf8');

    await expect(verifier().verifyAndParse(body)).rejects.toThrow(/signature does not verify/);
  });
});

describe('JwsAppleWebhooks — refuses each single-fact mutation', () => {
  /**
   * Same document, one fact changed at a time. A refusal is only evidence when
   * the unmutated document is known to pass, which is what the block above
   * establishes.
   */
  it('refuses a chain whose root is not the pinned one', async () => {
    const other = 'AA:BB:CC:DD:EE:FF';
    await expect(verifierAt(Date.now, other).verifyTransaction(jws(claims()))).rejects.toThrow(
      /does not end at a pinned Apple root/,
    );
  });

  it('refuses the same document with the algorithm swapped', async () => {
    await expect(
      verifier().verifyTransaction(jws(claims(), { alg: 'HS256' })),
    ).rejects.toThrow(/Unsupported JWS header/);
  });

  /** Time is moved rather than the certificate reissued — same document, later clock. */
  it('refuses a chain that has passed its validity window', async () => {
    const wellAfter = (): number => Date.now() + 5 * 24 * 60 * 60 * 1000;
    await expect(verifierAt(wellAfter).verifyTransaction(jws(claims()))).rejects.toThrow(
      /outside its validity/,
    );
  });

  /** And refuses one presented before it was ever valid. */
  it('refuses a chain presented before its validity begins', async () => {
    const wellBefore = (): number => Date.now() - 5 * 24 * 60 * 60 * 1000;
    await expect(verifierAt(wellBefore).verifyTransaction(jws(claims()))).rejects.toThrow(
      /outside its validity/,
    );
  });

  /** Drop the intermediate: the leaf no longer chains to the root it names. */
  it('refuses a chain with the intermediate removed', async () => {
    const [leaf, , root] = chain.x5c;
    await expect(
      verifier().verifyTransaction(jws(claims(), { x5c: [leaf as string, root as string] })),
    ).rejects.toThrow(/does not verify/);
  });

  /** A signature proves Apple signed it, not that it was about our app. */
  it('refuses a document for a different bundle id', async () => {
    await expect(
      verifier().verifyTransaction(jws(claims({ bundleId: 'com.someone.else' }))),
    ).rejects.toThrow(/different bundle id/);
  });

  /**
   * The money hole this item closed. A sandbox transaction is signed by the same
   * chain and carries the same bundle id — every other check here passes on one,
   * and sandbox purchases are free.
   */
  it('refuses a sandbox transaction against a production server', async () => {
    await expect(
      verifier().verifyTransaction(jws(claims({ environment: 'Sandbox' }))),
    ).rejects.toThrow(/from the Sandbox environment/);
  });

  /** Missing is refused too: "the field was absent" is not evidence money moved. */
  it('refuses a document declaring no environment at all', async () => {
    await expect(
      verifier().verifyTransaction(jws(claims({ environment: undefined }))),
    ).rejects.toThrow(/declares no environment/);
  });

  /** Fails closed on its own axis, ahead of any signature work. */
  it('refuses to run at all when the environment is unpinned', async () => {
    const unpinned = new JwsAppleWebhooks(chain.rootFingerprint, BUNDLE, Date.now, undefined);
    await expect(unpinned.verifyTransaction(jws(claims()))).rejects.toThrow(
      /APPLE_ENVIRONMENT is not set/,
    );
  });

  /** The payload is re-encoded after signing; the signature no longer covers it. */
  it('refuses a payload edited after it was signed', async () => {
    const token = jws(claims());
    const [headerPart, , signaturePart] = token.split('.');
    const swapped = Buffer.from(
      JSON.stringify(claims({ productId: 'app.dossier.cloud.annual' })),
    ).toString('base64url');

    await expect(
      verifier().verifyTransaction(`${headerPart}.${swapped}.${signaturePart}`),
    ).rejects.toThrow(/signature does not verify/);
  });

  /** A DER signature where Apple sends raw r‖s — the `ieee-p1363` axis. */
  it('refuses a signature in the wrong encoding', async () => {
    const header = { alg: 'ES256', x5c: chain.x5c };
    const headerPart = Buffer.from(JSON.stringify(header)).toString('base64url');
    const payloadPart = Buffer.from(JSON.stringify(claims())).toString('base64url');
    const der = signPayload('sha256', Buffer.from(`${headerPart}.${payloadPart}`, 'utf8'), {
      key: createPrivateKey(chain.leafKeyPem),
      dsaEncoding: 'der',
    });

    await expect(
      verifier().verifyTransaction(`${headerPart}.${payloadPart}.${der.toString('base64url')}`),
    ).rejects.toThrow(/signature does not verify/);
  });
});

describe('JwsAppleWebhooks.verifyTransaction — what a verified document still is not', () => {
  /** Verified, and not a subscription. Granting it would set an expiry nobody sold. */
  it('refuses a verified transaction that is not an auto-renewable subscription', async () => {
    await expect(
      verifier().verifyTransaction(jws(claims({ type: 'Consumable' }))),
    ).rejects.toThrow(/not a subscription/);
  });

  /** Without it there is no idempotency key, and a resubmission would grant twice. */
  it('refuses a verified transaction carrying no transactionId', async () => {
    await expect(
      verifier().verifyTransaction(jws(claims({ transactionId: undefined }))),
    ).rejects.toThrow(/no transactionId/);
  });

  /**
   * Verified, genuinely ours, and for a product we do not sell — `null`, not a
   * throw. It is not an error and the caller answers with the fleet's real
   * standing rather than a 400.
   */
  it('returns null for a product we do not sell rather than throwing', async () => {
    await expect(
      verifier().verifyTransaction(jws(claims({ productId: 'app.dossier.cloud.lifetime' }))),
    ).resolves.toBeNull();
  });

  it('refuses a document that verifies but is not a transaction at all', async () => {
    await expect(
      verifier().verifyTransaction(jws({ bundleId: BUNDLE, environment: ENVIRONMENT })),
    ).rejects.toThrow(WebhookVerificationError);
  });
});
