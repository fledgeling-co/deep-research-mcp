import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AdminSignatureGuard } from '../auth/admin-signature.guard';
import { MemoryRunStore } from '../persistence/run.memory.stores';
import { MongoRunStore } from '../persistence/run.mongo.stores';
import type { RunStore } from '../runs/ports';
import { ReconciliationController } from './reconciliation.controller';

/**
 * The properties this feature's licence to move money rests on.
 *
 * `ReconciliationService` releases a reservation when no run record names it.
 * That is only sound because a missing record can have exactly one cause — the
 * pre-persistence restart — and it stops being sound the moment anything else in
 * the product can remove a run record or mint one under a caller's chosen id.
 *
 * Neither of those is true today. Both could be made true by a later feature in
 * a change that looks entirely reasonable on its own, and every other gate would
 * stay green while somebody's live run started getting swept. So they are
 * asserted here, and these tests are meant to be the thing that fails.
 *
 * They are deliberately structural rather than behavioural. "No delete exists"
 * is not a claim any amount of calling can establish — you cannot test for the
 * absence of a method by using it — so this reads the port and the adapters.
 */
describe('the evidence a release is licensed on', () => {
  /**
   * A1 of the safety argument: nothing removes a run record.
   *
   * Asserted three ways, because the interface alone would not catch an adapter
   * that grew a delete outside the port and a caller that reached for it.
   */
  it('exposes no way to delete a run record', () => {
    // The port, as TypeScript sees it. A structural type cannot be enumerated at
    // runtime, so the check is on the shape every implementation must satisfy:
    // if `RunStore` grew a delete, these would have to implement it.
    const memory: RunStore = new MemoryRunStore();
    const surface = new Set([
      ...Object.getOwnPropertyNames(Object.getPrototypeOf(memory)),
      ...Object.getOwnPropertyNames(Object.getPrototypeOf(new MongoRunStore({} as never))),
    ]);

    const destructive = [...surface].filter((name) =>
      /delete|remove|drop|purge|clear|prune/i.test(name),
    );

    // Named in the failure, so a future reader is told WHICH method broke the
    // premise rather than that a boolean changed.
    expect(destructive).toEqual([]);
  });

  /**
   * The port's own declaration, read as text.
   *
   * The runtime check above sees only what the adapters implement. This one sees
   * the contract itself, so a port that declares `delete` fails here even before
   * an adapter implements it.
   */
  it('declares no destructive method on the RunStore port', () => {
    const ports = readFileSync(join(__dirname, '..', 'runs', 'ports.ts'), 'utf8');
    const runStoreBlock = ports.slice(
      ports.indexOf('export interface RunStore'),
      ports.indexOf('}', ports.indexOf('export interface RunStore')),
    );

    expect(runStoreBlock).not.toMatch(/\b(delete|remove|drop|purge)\w*\s*\(/i);
  });

  /**
   * A2 of the safety argument: no caller can choose a run id.
   *
   * `RunsService.start` mints it (`run_${cryptoId()}`) and that is what makes
   * "a reservation names a run that was stored" true. If a route ever accepted a
   * client-supplied id, a caller could create a record for an id this sweep had
   * already judged — or, worse, hold money under an id no `start` ever produced.
   */
  it('mints every run id server-side rather than taking one from a caller', () => {
    const service = readFileSync(join(__dirname, '..', 'runs', 'runs.service.ts'), 'utf8');

    // The id is assigned from the generator, in the service, and from nothing
    // else. `cryptoId` wraps `crypto.randomUUID` — never `Math.random` (CP §4).
    expect(service).toMatch(/id:\s*`run_\$\{cryptoId\(\)\}`/);
    expect(service).toMatch(/globalThis\.crypto\.randomUUID\(\)/);
    expect(service).not.toMatch(/Math\.random/);

    // And the start request carries no id for a caller to supply.
    const dto = readFileSync(
      join(__dirname, '..', 'runs', 'dto', 'runs.dto.ts'),
      'utf8',
    );
    const startBlock = dto.slice(dto.indexOf('class StartRunDto'));
    expect(startBlock.slice(0, startBlock.indexOf('}'))).not.toMatch(/\bid\b\s*[!?]?:/);
  });

  /**
   * A10: the route that gives money back is not reachable unsigned.
   *
   * The guard is declared on the CLASS so that a route added to this controller
   * later is protected by default rather than public by default (CP §4 A01) —
   * and that is exactly the kind of decorator a refactor drops while every other
   * gate stays green. Asserted on Nest's own metadata rather than by issuing a
   * request, because the defect is "the decorator is not there" and a request
   * test would need the whole HTTP stack to say so.
   */
  it('protects the reconciliation route with the admin signature guard', () => {
    // Nest's own key for `@UseGuards(...)`.
    const GUARDS_METADATA = '__guards__';
    const guards = (Reflect.getMetadata(GUARDS_METADATA, ReconciliationController) ??
      []) as unknown[];

    expect(guards).toContain(AdminSignatureGuard);
  });
});
