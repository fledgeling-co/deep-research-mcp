import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import {
  detachFleet,
  fetchAuditFeed,
  fetchDeliveryHealth,
  fetchSubjectView,
  reinstateSubject,
  suspendSubject,
} from '../../admin/lib/api-admin';

/**
 * The admin console talking to a real `apps/api`, over a real socket.
 *
 * `DOS-admin` closed with this hole named: *"both ends are unit-tested; the
 * console has only ever been rendered against a fixture API."* Two unit suites
 * that agree about a contract neither has ever exercised is the shape this whole
 * item is about — and here there are four things between them that no unit test
 * on either side can reach:
 *
 * 1. **The HMAC covers the bytes actually sent.** The console signs
 *    `JSON.stringify(body)` and posts that exact string; the guard hashes
 *    `request.rawBody`. A stubbed `fetch` never serialises, so the two encoders
 *    are never compared. This is CP §4 A08 as an executable claim.
 * 2. **`rawBody: true` is on.** Without it the guard hashes an empty buffer and
 *    every call is a 401. That flag lives in `main.ts`, which no unit test
 *    loads.
 * 3. **The DTOs accept what the console sends.** `ValidationPipe` runs with
 *    `forbidNonWhitelisted`, so a field the console adds and the DTO does not
 *    declare is a 400 rather than a silent drop. The console's omission of a
 *    null `email` — a deliberate choice, since `@IsEmail()` on an explicit null
 *    is a 400 — is checked here rather than asserted in a comment.
 * 4. **The response parses.** Every response is Zod-parsed against `.strict()`
 *    schemas from `@dossier/contract`, so a shape drift between two
 *    independently-deployed apps surfaces as an `AdminApiError`, and any extra
 *    field on a row — Mongo's `_id`, say — would fail the parse.
 *
 * The imports are relative into `apps/admin` on purpose. Re-implementing the
 * client here would test a copy of the thing whose behaviour is in question.
 *
 * Memory stores, deliberately: the persistence layer's own guarantees are
 * proved against a real `mongod` by the contract suites in `src/persistence`.
 * What is under test here is the wire.
 */

const SECRET = 'admin-api-secret-for-the-hop-test';
const ACTOR = 'admin@dossier.test';
const SUBJECT = { kind: 'account', id: 'acct_hop_1' } as const;

let app: INestApplication;
let baseUrl = '';

const envBefore = {
  ADMIN_API_URL: process.env.ADMIN_API_URL,
  ADMIN_API_SECRET: process.env.ADMIN_API_SECRET,
};

describe('the admin console over a real socket', () => {
  beforeAll(async () => {
    // The same construction `main.ts` performs. `rawBody: true` is the one that
    // matters — the guard reads `request.rawBody`, and a boot without it turns
    // every signed call into a 401.
    app = await NestFactory.create(AppModule, { rawBody: true, logger: false });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    // Port 0: the OS picks a free one, so this suite cannot collide with a dev
    // server, a sibling worktree, or another jest worker.
    await app.listen(0);
    baseUrl = await app.getUrl();

    process.env.ADMIN_API_SECRET = SECRET;
    process.env.ADMIN_API_URL = baseUrl;
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    process.env.ADMIN_API_URL = envBefore.ADMIN_API_URL;
    process.env.ADMIN_API_SECRET = envBefore.ADMIN_API_SECRET;
  });

  it('bound a real listener', () => {
    expect(baseUrl).toMatch(/^http:\/\//);
  });

  it('reads a subject view across the wire', async () => {
    const view = await fetchSubjectView({ subject: SUBJECT, email: null, actor: ACTOR });
    expect(view.subject).toEqual(SUBJECT);
    // Parsed against `adminSubjectViewSchema`, which is `.strict()`. Getting
    // here at all means the response carried no field the contract does not
    // declare.
    expect(view).toHaveProperty('suspension');
  });

  /**
   * The whole console flow, in the order an operator performs it, each hop a
   * real request whose signature was computed over the bytes that were sent.
   */
  it('suspends, sees the hold in the audit feed, and reinstates', async () => {
    const suspended = await suspendSubject({
      subject: SUBJECT,
      reason: 'chargeback under review',
      actor: ACTOR,
    });
    expect(suspended.before).toBe('clear');
    expect(suspended.after).toBe('suspended');
    expect(suspended.suspension?.reason).toBe('chargeback under review');

    const view = await fetchSubjectView({ subject: SUBJECT, email: null, actor: ACTOR });
    expect(view.suspension?.actor).toBe(ACTOR);

    const feed = await fetchAuditFeed({ actor: ACTOR });
    expect(feed.suspensions.some((row) => row.subjectId === SUBJECT.id)).toBe(true);
    expect(feed.entries.some((row) => row.action === 'subject.suspend')).toBe(true);
    // The API's own clock, carried so the console can render a relative time
    // without calling Date.now() during a render.
    expect(typeof feed.readAt).toBe('number');

    const reinstated = await reinstateSubject({ subject: SUBJECT, actor: ACTOR });
    expect(reinstated.before).toBe('suspended');
    expect(reinstated.after).toBe('clear');
    expect(reinstated.suspension).toBeNull();

    const after = await fetchSubjectView({ subject: SUBJECT, email: null, actor: ACTOR });
    expect(after.suspension).toBeNull();
  });

  it('suspending twice is one hold', async () => {
    await suspendSubject({ subject: SUBJECT, reason: 'first', actor: ACTOR });
    const again = await suspendSubject({ subject: SUBJECT, reason: 'second', actor: ACTOR });
    expect(again.before).toBe('suspended');
    expect(again.suspension?.reason).toBe('second');
    await reinstateSubject({ subject: SUBJECT, actor: ACTOR });
  });

  /**
   * The forced detach across the wire.
   *
   * There is nothing attached in this process — memory stores, and nothing has
   * linked a fleet — so the honest thing to assert is the case that reaches the
   * service and comes back as a parsed union member. That is the whole point of
   * this suite: the DTO accepts what the console sends, and the response parses
   * against the contract's `.strict()` union rather than being cast.
   *
   * `not-linked` carrying no counts is the property the parse is protecting: a
   * skewed API sending `{ kind: 'not-linked', restored: 0 }` would fail here
   * rather than render as a detach that returned nothing.
   */
  it('detaches across the wire, and the outcome parses', async () => {
    const outcome = await detachFleet({
      fleetId: 'flt_hop_unattached',
      reason: 'holder unreachable, ticket 4181',
      actor: ACTOR,
    });

    expect(outcome).toEqual({ kind: 'not-linked' });

    // Audited whichever way it went — an admin looking for a fleet nobody holds
    // is a real thing to have done and a real thing to have looked for.
    const feed = await fetchAuditFeed({ actor: ACTOR });
    expect(
      feed.entries.some(
        (row) => row.action === 'fleet.detach' && row.subjectId === 'flt_hop_unattached',
      ),
    ).toBe(true);
  });

  /** A detach with no reason is refused at the boundary, not deeper in. */
  it('refuses a detach carrying no reason', async () => {
    const { createHmac } = await import('node:crypto');
    const raw = JSON.stringify({ fleetId: 'flt_hop_unattached', actor: ACTOR });
    const response = await fetch(`${baseUrl}/v1/admin/fleet/detach`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dossier-admin-signature': createHmac('sha256', SECRET).update(raw).digest('hex'),
      },
      body: raw,
    });
    expect(response.status).toBe(400);
  });

  it('refuses an unsigned detach', async () => {
    const response = await fetch(`${baseUrl}/v1/admin/fleet/detach`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fleetId: 'flt_hop_unattached', reason: 'x', actor: ACTOR }),
    });
    expect(response.status).toBe(401);
  });

  /**
   * The delivery view across the wire, and the claim its whole design rests on.
   *
   * `DOS-delivery-observability` argues that the operator view needs no tenant
   * identifier, because every actionable death reason is a fact about the
   * deployment. `deliveryHealthSchema.strict()` is what turns that argument into
   * something a version skew cannot quietly break: a future API that started
   * sending a fleet id would fail this parse rather than render one into a
   * support console. Reaching the assertions below means it did not.
   */
  it('reads the delivery health across the wire, and it carries no tenant', async () => {
    const health = await fetchDeliveryHealth({ actor: ACTOR });

    expect(typeof health.readAt).toBe('number');
    expect(health.windowMillis).toBeGreaterThan(0);
    expect(Array.isArray(health.dead)).toBe(true);
    expect(Array.isArray(health.recent)).toBe(true);
    expect(JSON.stringify(health)).not.toContain('fleet');
  });

  it('refuses an unsigned delivery-health call', async () => {
    const response = await fetch(`${baseUrl}/v1/admin/deliveries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actor: ACTOR }),
    });
    expect(response.status).toBe(401);
  });

  /**
   * The negatives that prove the positives were not a bypass.
   *
   * Without them, every assertion above is equally consistent with a guard that
   * waves everything through.
   *
   * These are issued as direct `fetch` calls rather than by pointing the console
   * at a wrong secret, because both ends run in this one process and read the
   * same `ADMIN_API_SECRET` — changing it would change the guard's expectation
   * too and the pair would agree again. That is an artifact of co-hosting, not
   * of the hop, and the guard is better tested by handing it a signature it
   * should refuse.
   */
  it('refuses a call signed with the wrong secret', async () => {
    const { createHmac } = await import('node:crypto');
    const raw = JSON.stringify({ subject: SUBJECT, actor: ACTOR });
    const response = await fetch(`${baseUrl}/v1/admin/subject`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dossier-admin-signature': createHmac('sha256', 'not-the-secret')
          .update(raw)
          .digest('hex'),
      },
      body: raw,
    });
    expect(response.status).toBe(401);
  });

  /**
   * CP §4 A08, executable: the signature covers the exact bytes sent, not an
   * equivalent object.
   *
   * The same fields in a different key order are the same JSON value and a
   * different string. A guard that re-serialised the parsed body before hashing
   * would accept this — and would then fail intermittently in production,
   * whenever two encoders happened to disagree.
   */
  it('refuses a signature computed over a re-ordered serialisation', async () => {
    const { createHmac } = await import('node:crypto');
    const sent = JSON.stringify({ subject: SUBJECT, actor: ACTOR });
    const reordered = JSON.stringify({ actor: ACTOR, subject: SUBJECT });
    expect(sent).not.toBe(reordered);
    const response = await fetch(`${baseUrl}/v1/admin/subject`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dossier-admin-signature': createHmac('sha256', SECRET).update(reordered).digest('hex'),
      },
      body: sent,
    });
    expect(response.status).toBe(401);
  });

  it('refuses an unsigned call', async () => {
    const response = await fetch(`${baseUrl}/v1/admin/subject`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: SUBJECT, actor: ACTOR }),
    });
    expect(response.status).toBe(401);
  });

  /**
   * `forbidNonWhitelisted` turns an undeclared field into a 400 rather than a
   * silent drop, so a console sending something the DTO does not know about
   * learns it — including `fleetId`, which is not a field the caller gets to
   * set.
   */
  it('refuses a signed call carrying a field the DTO does not declare', async () => {
    const { createHmac } = await import('node:crypto');
    const raw = JSON.stringify({ subject: SUBJECT, actor: ACTOR, fleetId: 'fleet-injected' });
    const response = await fetch(`${baseUrl}/v1/admin/subject`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dossier-admin-signature': createHmac('sha256', SECRET).update(raw).digest('hex'),
      },
      body: raw,
    });
    expect(response.status).toBe(400);
  });
});
