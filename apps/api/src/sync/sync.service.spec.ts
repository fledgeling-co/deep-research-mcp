import {
  SEALED_KDF,
  SEALED_SECRET_VERSION,
  emptyEnvelope,
  syncEnvelopeSchema,
  type SealedSecret,
  type SyncEnvelope,
} from '@dossier/contract';
import { MemorySyncStore } from '../persistence/sync.memory.store';
import { SyncService } from './sync.service';

/**
 * The settings envelope, driven through the real in-memory store rather than a
 * mock, so the merge is exercised against something that actually round-trips.
 *
 * The acceptance criteria under test are spec §4 A4 (two devices converge on
 * one value under a stated rule) and A7 (the server can store a sealed key and
 * has no field a plaintext could occupy).
 */

const FLEET = 'fleet-1';
const OTHER_FLEET = 'fleet-2';
const NOW = Date.UTC(2026, 7, 15, 3, 0, 0);

const box = (over: Partial<SealedSecret> = {}): SealedSecret => ({
  v: SEALED_SECRET_VERSION,
  kdf: SEALED_KDF,
  iterations: 600_000,
  salt: 'c2FsdHNhbHRzYWx0c2FsdHNhbHRzYWx0c2FsdHNhbHQ',
  nonce: 'bm9uY2Vub25jZWFh',
  box: 'Y2lwaGVydGV4dA',
  ...over,
});

const envelope = (over: Partial<SyncEnvelope> = {}): SyncEnvelope => ({ ...emptyEnvelope(), ...over });

function harness() {
  const store = new MemorySyncStore();
  return { store, service: new SyncService(store) };
}

describe('SyncService', () => {
  it('returns an empty envelope for a fleet that has never synced', async () => {
    const { service } = harness();
    // Not a 404: "you have never synced" and "your envelope is empty" are the
    // same state to every client, and a 404 would make the first write a
    // special case on four surfaces.
    expect(await service.read(FLEET)).toEqual(emptyEnvelope());
  });

  it('stores and returns a sealed key without being able to see inside it', async () => {
    const { service, store } = harness();
    await service.write(
      FLEET,
      envelope({ keys: { gemini: { secret: box(), updatedAt: NOW, deviceId: 'dev_a' } } }),
      NOW,
    );

    const doc = await store.findByFleet(FLEET);
    // A7 as a literal check on what was persisted. The type has no plaintext
    // field; this asserts the property survives serialisation, which is where a
    // type guarantee stops.
    const serialised = JSON.stringify(doc);
    expect(serialised).toContain('Y2lwaGVydGV4dA');
    expect(serialised).not.toMatch(/sk-|pplx-|xai-/);
  });

  it('merges rather than replaces, so a stale client cannot erase a field it never knew about', async () => {
    const { service } = harness();
    // One Mac sets the endpoint.
    await service.write(
      FLEET,
      envelope({ fields: { endpointUrl: { value: 'https://one', updatedAt: NOW, deviceId: 'dev_a' } } }),
      NOW,
    );
    // A second Mac that has been asleep writes only what it knows.
    const merged = await service.write(
      FLEET,
      envelope({ fields: { appearance: { value: 'dark', updatedAt: NOW + 10, deviceId: 'dev_b' } } }),
      NOW + 10,
    );

    // A replacing write would have deleted `endpointUrl` here. For a fleet
    // where one Mac sleeps, that is the sleeping Mac silently reverting the
    // other's settings every time it wakes.
    expect(merged.fields.endpointUrl?.value).toBe('https://one');
    expect(merged.fields.appearance?.value).toBe('dark');
  });

  it('converges on one value whichever order two devices write in — A4', async () => {
    const a = { value: 'dark', updatedAt: NOW, deviceId: 'dev_aaa' };
    const b = { value: 'light', updatedAt: NOW + 5, deviceId: 'dev_bbb' };

    const forwards = harness();
    await forwards.service.write(FLEET, envelope({ fields: { appearance: a } }), NOW);
    await forwards.service.write(FLEET, envelope({ fields: { appearance: b } }), NOW + 5);

    const backwards = harness();
    await backwards.service.write(FLEET, envelope({ fields: { appearance: b } }), NOW + 5);
    await backwards.service.write(FLEET, envelope({ fields: { appearance: a } }), NOW);

    expect(await forwards.service.read(FLEET)).toEqual(await backwards.service.read(FLEET));
    expect((await backwards.service.read(FLEET)).fields.appearance?.value).toBe('light');
  });

  it('breaks a same-millisecond tie identically regardless of arrival order', async () => {
    const zulu = { value: 'zulu', updatedAt: NOW, deviceId: 'dev_zzz' };
    const alpha = { value: 'alpha', updatedAt: NOW, deviceId: 'dev_aaa' };

    const first = harness();
    await first.service.write(FLEET, envelope({ fields: { appearance: zulu } }), NOW);
    await first.service.write(FLEET, envelope({ fields: { appearance: alpha } }), NOW);

    const second = harness();
    await second.service.write(FLEET, envelope({ fields: { appearance: alpha } }), NOW);
    await second.service.write(FLEET, envelope({ fields: { appearance: zulu } }), NOW);

    // The tiebreak is what makes this a property of the data rather than of the
    // network. Without it these two would disagree.
    expect((await first.service.read(FLEET)).fields.appearance?.value).toBe('alpha');
    expect((await second.service.read(FLEET)).fields.appearance?.value).toBe('alpha');
  });

  it('is idempotent, so a retried write after a timeout changes nothing', async () => {
    const { service } = harness();
    const write = envelope({
      fields: { appearance: { value: 'dark', updatedAt: NOW, deviceId: 'dev_a' } },
    });
    const once = await service.write(FLEET, write, NOW);
    const twice = await service.write(FLEET, write, NOW + 1_000);
    expect(twice).toEqual(once);
  });

  it('keeps fleets apart', async () => {
    const { service } = harness();
    await service.write(
      FLEET,
      envelope({ keys: { gemini: { secret: box(), updatedAt: NOW, deviceId: 'dev_a' } } }),
      NOW,
    );
    // Every route scopes on the credential's fleet; this asserts the store does
    // too, so a routing mistake cannot expose one fleet's boxes to another.
    expect(await service.read(OTHER_FLEET)).toEqual(emptyEnvelope());
  });

  it('forgets a fleet on request, and says whether there was anything to forget', async () => {
    const { service } = harness();
    expect(await service.forget(FLEET)).toBe(false);
    await service.write(
      FLEET,
      envelope({ fields: { appearance: { value: 'dark', updatedAt: NOW, deviceId: 'dev_a' } } }),
      NOW,
    );
    expect(await service.forget(FLEET)).toBe(true);
    expect(await service.read(FLEET)).toEqual(emptyEnvelope());
  });

  it('does not let a caller mutate stored state through the value it was handed', async () => {
    const { service } = harness();
    const returned = await service.write(
      FLEET,
      envelope({ fields: { appearance: { value: 'dark', updatedAt: NOW, deviceId: 'dev_a' } } }),
      NOW,
    );
    // The store deep-copies on both sides. Without that, this line would
    // rewrite persisted state and every merge test would pass by aliasing.
    delete returned.fields.appearance;
    expect((await service.read(FLEET)).fields.appearance?.value).toBe('dark');
  });

  it('stores only envelopes the contract schema accepts', async () => {
    const { service, store } = harness();
    await service.write(
      FLEET,
      envelope({ keys: { gemini: { secret: box(), updatedAt: NOW, deviceId: 'dev_a' } } }),
      NOW,
    );
    const doc = await store.findByFleet(FLEET);
    expect(syncEnvelopeSchema.safeParse(doc?.envelope).success).toBe(true);
  });
});

describe('the envelope schema is what refuses a plaintext — A7', () => {
  it('rejects an extra field on a sealed secret', () => {
    // The controller validates with this schema rather than a class-validator
    // DTO, precisely because `.strict()` here is the refusal. A DTO would be a
    // second, weaker copy of it.
    const smuggled = {
      ...emptyEnvelope(),
      keys: {
        gemini: {
          secret: { ...box(), plaintext: 'sk-proj-real-key' },
          updatedAt: NOW,
          deviceId: 'dev_a',
        },
      },
    };
    expect(syncEnvelopeSchema.safeParse(smuggled).success).toBe(false);
  });

  it('rejects an extra field on the envelope itself', () => {
    expect(
      syncEnvelopeSchema.safeParse({ ...emptyEnvelope(), providerKeys: { gemini: 'sk-proj-real' } })
        .success,
    ).toBe(false);
  });
});
