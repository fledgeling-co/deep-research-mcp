import { DELIVERY_HEALTH_WINDOW_MS, MAX_DEAD_NOTICES_RETURNED } from '@dossier/contract';
import { getMetadataStorage } from 'class-validator';
import { AdminSignatureGuard } from '../auth/admin-signature.guard';
import { MemoryRunNoticeStore } from '../persistence/run.memory.stores';
import {
  DeliveryHealthController,
  DeliveryHealthQueryDto,
  DeliveryHealthService,
} from './delivery-health.controller';

/**
 * The operator view: what it reports, and what it refuses to report.
 *
 * Constructed with `new` rather than through `@nestjs/testing`, matching
 * `billing.controller.spec.ts` and `app.module.spec.ts` — neither of which adds
 * a test-only Nest dependency to this app, and the second says why. The guard
 * and the validation pipe are metadata, so they are asserted as metadata; the
 * guard's own behaviour has its own suite (`admin-signature.guard.spec.ts`), and
 * that it is BOUND here is the thing a route added later could lose.
 */

const NOW = 1_700_000_000_000;

function subject(): { controller: DeliveryHealthController; notices: MemoryRunNoticeStore } {
  const notices = new MemoryRunNoticeStore();
  return { controller: new DeliveryHealthController(new DeliveryHealthService(notices)), notices };
}

describe('the delivery health view', () => {
  /**
   * A13. The guard is on the CLASS, so a route added to this controller without
   * a decorator is protected by default rather than public by default — the
   * deny-by-default posture CP §4 A01 asks for, and the same shape
   * `AdminController` uses.
   */
  it('is behind the admin signature guard, on the class', () => {
    const guards = Reflect.getMetadata('__guards__', DeliveryHealthController) as unknown[];
    expect(guards).toContain(AdminSignatureGuard);
  });

  /**
   * The DTO's validation is class-validator metadata, because Nest's global
   * `ValidationPipe` enforces nothing else (CP §2, `admin.dto.ts`). A DTO with
   * no metadata is a body validated by nothing, and `forbidNonWhitelisted` is
   * what turns an undeclared `fleetId` into a 400 rather than a silent drop.
   */
  it('declares an acting admin, and nothing else, on the body', () => {
    const declared = getMetadataStorage()
      .getTargetValidationMetadatas(DeliveryHealthQueryDto, DeliveryHealthQueryDto.name, false, false)
      .map((entry) => entry.propertyName);

    expect(new Set(declared)).toEqual(new Set(['actor']));
  });

  it('answers an empty outbox with zeroes rather than with nothing', async () => {
    const { controller } = subject();

    const view = await controller.view({ actor: 'ops@dossier.example' });

    expect(view).toMatchObject({ pending: 0, overdue: 0, sent: 0, dead: [], recent: [] });
    expect(view.windowMillis).toBe(DELIVERY_HEALTH_WINDOW_MS);
  });

  /** A11: the counts an operator can act on. */
  it('reports what died, by channel and reason, beside what is still owed', async () => {
    const { controller, notices } = subject();

    const refused = await notices.append({
      channel: 'run',
      fleetId: 'fleet-a',
      runId: 'run_1',
      kind: 'done',
      title: 't',
      body: 'b',
      deviceIds: ['device-1'],
      createdAt: NOW,
    });
    await notices.bury(refused.id, Date.now(), 'rejected', 'BadCollapseId');

    const revoked = await notices.append({
      channel: 'budget',
      fleetId: 'fleet-b',
      kind: 'breach',
      title: 't',
      body: 'b',
      payload: { provider: 'openai' },
      createdAt: NOW,
    });
    await notices.bury(revoked.id, Date.now(), 'unaddressable', null);

    // Still owed: unsent and unburied.
    await notices.append({
      channel: 'run',
      fleetId: 'fleet-a',
      runId: 'run_2',
      kind: 'question',
      title: 't',
      body: 'b',
      deviceIds: ['device-1'],
      createdAt: Date.now(),
    });

    const view = await controller.view({ actor: 'ops@dossier.example' });

    expect(view.dead).toEqual([
      { channel: 'run', reason: 'rejected', count: 1 },
      { channel: 'budget', reason: 'unaddressable', count: 1 },
    ]);
    expect(view.pending).toBe(1);
    // The actionable one only: `unaddressable` is the revoke rule working, and
    // letting it into a bounded sample spends the limit on the one reason
    // nobody chases.
    expect(view.recent).toHaveLength(1);
    expect(view.recent[0]).toMatchObject({
      channel: 'run',
      reason: 'rejected',
      lastError: 'BadCollapseId',
    });
  });

  it('bounds the sample it returns', async () => {
    const { controller, notices } = subject();
    for (let i = 0; i < MAX_DEAD_NOTICES_RETURNED + 5; i += 1) {
      const row = await notices.append({
        channel: 'run',
        fleetId: 'fleet-a',
        runId: `run_${i}`,
        kind: 'done',
        title: 't',
        body: 'b',
        deviceIds: ['device-1'],
        createdAt: NOW,
      });
      await notices.bury(row.id, Date.now(), 'attempts', null);
    }

    const view = await controller.view({ actor: 'ops@dossier.example' });

    expect(view.recent).toHaveLength(MAX_DEAD_NOTICES_RETURNED);
    // The arithmetic is not bounded with it — a limit on the sample must not
    // become a limit on the counts.
    expect(view.dead).toEqual([
      { channel: 'run', reason: 'attempts', count: MAX_DEAD_NOTICES_RETURNED + 5 },
    ]);
  });

  /**
   * A12, asserted on the bytes rather than on known field names.
   *
   * The spec's claim is that every actionable reason is a deployment fact, so
   * the view needs no tenant identifier to be useful — which is only worth
   * something if the response really carries none. Serialising and searching
   * means a field added later fails here instead of shipping quietly.
   */
  it('carries no fleet id, run id, device id or notice text', async () => {
    const { controller, notices } = subject();
    const row = await notices.append({
      channel: 'run',
      fleetId: 'fleet-distinctive',
      runId: 'run-distinctive',
      kind: 'done',
      title: 'title-distinctive',
      body: 'body-distinctive',
      deviceIds: ['device-distinctive'],
      createdAt: NOW,
    });
    await notices.bury(row.id, Date.now(), 'attempts', 'ECONNRESET');

    const view = await controller.view({ actor: 'ops@dossier.example' });
    const serialised = JSON.stringify(view);

    for (const identifier of [
      'fleet-distinctive',
      'run-distinctive',
      'device-distinctive',
      'title-distinctive',
      'body-distinctive',
      row.id,
    ]) {
      expect(serialised).not.toContain(identifier);
    }
    // And not vacuously: there IS a burial in the view to have leaked one.
    expect(view.recent).toHaveLength(1);
    expect(view.recent[0]?.lastError).toBe('ECONNRESET');
  });
});
