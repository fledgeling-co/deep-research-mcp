import { getMetadataStorage } from 'class-validator';
import { MAX_VAULT_HISTORY_RETURNED } from '@dossier/contract';
import { AdminSignatureGuard } from '../auth/admin-signature.guard';
import { MemoryFleetLinkStore } from '../persistence/billing.memory.stores';
import { MemoryAuditLogStore } from '../persistence/admin.memory.stores';
import { MemoryVaultReleaseLogStore } from '../persistence/vault-release-log.memory.store';
import type { VaultReleaseRecord } from '../vault/vault-release-log.ports';
import {
  VaultHistoryController,
  VaultHistoryQueryDto,
  VaultHistoryService,
} from './vault-history.controller';

/**
 * The one console surface whose subject is who has been reading a secret.
 *
 * Constructed with `new` rather than through `@nestjs/testing`, matching
 * `delivery-health.controller.spec.ts` and `app.module.spec.ts` — no test-only
 * Nest dependency is added to this app.
 */

const NOW = 1_700_000_000_000;
const FLEET = 'flt_subject';
const ACTOR = 'ops@dossier.example';

function subject(): {
  controller: VaultHistoryController;
  service: VaultHistoryService;
  releases: MemoryVaultReleaseLogStore;
  links: MemoryFleetLinkStore;
  audit: MemoryAuditLogStore;
} {
  const releases = new MemoryVaultReleaseLogStore();
  const links = new MemoryFleetLinkStore();
  const audit = new MemoryAuditLogStore();
  const service = new VaultHistoryService(releases, links, audit);
  return { controller: new VaultHistoryController(service), service, releases, links, audit };
}

/**
 * The id is opaque and is NOT derived from anything the row carries.
 *
 * Production uses `randomUUID()`. The first version of this fixture built it as
 * `vrl_<at>_<runId>` and the redaction test below caught it immediately — the
 * run id travelled to the admin inside the id that exists to replace it. Worth
 * keeping as a comment rather than a lesson somebody re-learns: a composite key
 * here would defeat D5 while every field-level check still passed.
 */
let nextId = 0;
const record = (over: Partial<VaultReleaseRecord> = {}): VaultReleaseRecord => ({
  id: `vrl_${(nextId += 1)}`,
  at: NOW,
  fleetId: FLEET,
  provider: 'gemini',
  runId: 'run_1',
  executor: 'cloud-executor@sandbox-7',
  outcome: 'released',
  ...over,
});

const query = (over: Record<string, unknown> = {}) => ({
  subject: { kind: 'fleet' as const, id: FLEET },
  provider: 'gemini' as const,
  actor: ACTOR,
  ...over,
});

describe('the vault history view', () => {
  /**
   * The guard is on the CLASS, so a route added to this controller later is
   * protected by default rather than public by default (CP §4 A01).
   */
  it('is behind the admin signature guard, on the class', () => {
    const guards = Reflect.getMetadata('__guards__', VaultHistoryController) as unknown[];
    expect(guards).toContain(AdminSignatureGuard);
  });

  it('validates its body with class-validator metadata, not with types alone', () => {
    const targets = getMetadataStorage()
      .getTargetValidationMetadatas(VaultHistoryQueryDto, VaultHistoryQueryDto.name, false, false)
      .map((meta) => meta.propertyName);
    expect(new Set(targets)).toEqual(new Set(['subject', 'provider', 'actor']));
  });

  it('answers what read this key, and when it started', async () => {
    const { controller, releases } = subject();
    await releases.append(record({ at: NOW - 5_000, runId: 'first' }));
    await releases.append(record({ at: NOW - 1_000, runId: 'latest', executor: 'other-executor' }));

    const view = await controller.view(query());

    expect(view.events.map((e) => e.executor)).toEqual([
      'other-executor',
      'cloud-executor@sandbox-7',
    ]);
    expect(view.firstAt).toBe(NOW - 5_000);
    expect(view.lastAt).toBe(NOW - 1_000);
    expect(view.released).toBe(2);
    expect(view.refused).toBe(0);
    expect(view.truncated).toBe(false);
  });

  it('counts refusals separately, because they are the opposite fact', async () => {
    const { controller, releases } = subject();
    await releases.append(record({ at: NOW - 3, outcome: 'released' }));
    await releases.append(record({ at: NOW - 2, outcome: 'absent', runId: 'probe_1' }));
    await releases.append(record({ at: NOW - 1, outcome: 'unopenable', runId: 'probe_2' }));

    const view = await controller.view(query());
    expect(view.released).toBe(1);
    expect(view.refused).toBe(2);
  });

  it('says a key has never been read, rather than returning nothing', async () => {
    const { controller } = subject();
    const view = await controller.view(query());
    expect(view.events).toEqual([]);
    expect(view.firstAt).toBeNull();
    expect(view.lastAt).toBeNull();
    expect(view.truncated).toBe(false);
  });

  /**
   * A bounded read that says it is bounded.
   *
   * "This started on Tuesday" and "this had already been going on when my
   * window opens" are opposite conclusions in an incident, and only `truncated`
   * separates them. A page exactly at the cap is NOT truncated; one row more
   * is — which is why the service reads `limit + 1` rather than inferring from
   * a full page.
   */
  it('says when the history is longer than the window it returned', async () => {
    const { controller, releases } = subject();
    for (let i = 0; i < MAX_VAULT_HISTORY_RETURNED + 1; i += 1) {
      await releases.append(record({ at: NOW - i, runId: `run_${i}` }));
    }

    const view = await controller.view(query());
    expect(view.events).toHaveLength(MAX_VAULT_HISTORY_RETURNED);
    expect(view.truncated).toBe(true);
  });

  it('is not truncated by a window it exactly fills', async () => {
    const { controller, releases } = subject();
    for (let i = 0; i < MAX_VAULT_HISTORY_RETURNED; i += 1) {
      await releases.append(record({ at: NOW - i, runId: `run_${i}` }));
    }

    const view = await controller.view(query());
    expect(view.events).toHaveLength(MAX_VAULT_HISTORY_RETURNED);
    expect(view.truncated).toBe(false);
  });

  it('scopes to the provider asked for', async () => {
    const { controller, releases } = subject();
    await releases.append(record({ provider: 'gemini', runId: 'gem' }));
    await releases.append(record({ provider: 'openai', runId: 'oai' }));

    const view = await controller.view(query());
    expect(view.events).toHaveLength(1);
    expect(view.provider).toBe('gemini');
  });

  it('covers every fleet an account holds, and no others', async () => {
    const { controller, releases, links } = subject();
    await links.link('flt_a', 'acct_1');
    await links.link('flt_b', 'acct_1');
    await links.link('flt_c', 'acct_2');
    await releases.append(record({ fleetId: 'flt_a', at: NOW - 3, runId: 'a' }));
    await releases.append(record({ fleetId: 'flt_b', at: NOW - 2, runId: 'b' }));
    await releases.append(record({ fleetId: 'flt_c', at: NOW - 1, runId: 'c' }));

    const view = await controller.view(query({ subject: { kind: 'account', id: 'acct_1' } }));
    expect(view.events).toHaveLength(2);
  });

  /**
   * A5 — the redaction, asserted on the BYTES rather than on known field names.
   *
   * Copied from `delivery-health.controller.spec.ts`'s A12 test rather than
   * restated, per the brief. Serialising and searching means a field added
   * later fails here instead of shipping quietly, and it holds the property
   * that matters: the response artifact — logged, exported, screenshotted —
   * cannot name a customer to whoever reads it afterwards.
   */
  it('carries no key material, no fleet id and no run id', async () => {
    const { controller, releases } = subject();
    await releases.append(
      record({
        fleetId: 'fleet-distinctive',
        runId: 'run-distinctive',
        executor: 'executor-distinctive',
      }),
    );

    const view = await controller.view(query({ subject: { kind: 'fleet', id: 'fleet-distinctive' } }));
    const serialised = JSON.stringify(view);

    for (const identifier of ['fleet-distinctive', 'run-distinctive']) {
      expect(serialised).not.toContain(identifier);
    }
    // And not vacuously: there IS a release in the view to have leaked one, and
    // the two things that ARE meant to travel did.
    expect(view.events).toHaveLength(1);
    expect(view.events[0]?.executor).toBe('executor-distinctive');
    // The log's own id goes back in place of the run id — the correlation
    // handle that identifies nothing outside the log.
    expect(serialised).toContain(view.events[0]?.id ?? 'no id');
  });

  /**
   * A6 — the read is an action.
   *
   * `DeliveryHealthController` audits nothing because it names no subject. This
   * one does, and `DOS-admin` §9's argument is at its strongest here: only an
   * access log catches an operator trawling who has been reading a secret.
   */
  it('records the read as an action, naming the admin and the subject', async () => {
    const { controller, audit } = subject();
    await controller.view(query());

    const rows = await audit.recent(10);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBe('vault.history');
    expect(rows[0]?.actor).toBe(ACTOR);
    expect(rows[0]?.subjectId).toBe(FLEET);
    expect(rows[0]?.subjectKind).toBe('fleet');
    // A read changes nothing, so there is no before and no after.
    expect(rows[0]?.before).toBeNull();
    expect(rows[0]?.after).toBeNull();
  });

  it('still answers when the audit store is down — CP §6.8', async () => {
    const { controller, releases, audit } = subject();
    await releases.append(record());
    audit.failNext = true;

    const view = await controller.view(query());
    expect(view.events).toHaveLength(1);
  });

  it('NEGATIVE CONTROL: a working audit store does record, so the case above is not vacuous', async () => {
    const { controller, audit } = subject();
    await controller.view(query());
    expect(await audit.recent(10)).toHaveLength(1);
  });
});
