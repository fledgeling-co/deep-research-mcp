import { model } from 'mongoose';
import { runSchema, questionSchema } from './run.schemas';
import { deviceSchema, pairingCodeSchema } from './schemas';

/**
 * The schema options that decide what `id` means, asserted without a database.
 *
 * Every schema in this repo that declares an `id` path means the domain id —
 * a device id, a run id, a question id — and none of them mean Mongoose's
 * `_id` stringified. `{ id: false }` is what says so. It is asserted here
 * rather than left to a Mongo suite because it is a property of the schema, and
 * a rule that only holds while a `mongod` happens to be reachable is a rule the
 * gate does not enforce.
 */
describe('id in the schema options', () => {
  it.each([
    ['deviceSchema', deviceSchema],
    ['runSchema', runSchema],
    ['questionSchema', questionSchema],
  ])('%s declares an id path and opts out of the default id virtual', (_label, schema) => {
    expect(schema.path('id')).toBeDefined();
    expect(schema.options.id).toBe(false);
    expect(Object.keys(schema.virtuals)).not.toContain('id');
  });

  /**
   * The behaviour the option protects. A declared path already wins on
   * Mongoose 9, so this passes either way today — which is the point: it fails
   * on the version, or the future option default, where the virtual wins and
   * every device silently starts reporting its `_id` as its id.
   */
  it('keeps the declared device id on a hydrated document, not the _id', () => {
    const Device = model('DeviceIdOptionSpec', deviceSchema);
    const doc = new Device({
      id: 'dev-123',
      fleetId: 'fleet-1',
      kind: 'mac',
      name: 'a mac',
      credentialHmac: 'h',
      pairedAt: 1,
    });

    expect(doc.id).toBe('dev-123');
    expect(doc.toObject({ virtuals: true }).id).toBe('dev-123');
    expect(String(doc._id)).not.toBe('dev-123');
  });

  /** The sibling that declares no `id` path, and so has nothing to opt out of. */
  it('leaves pairingCodeSchema alone — it has no id path', () => {
    expect(pairingCodeSchema.path('id')).toBeUndefined();
  });
});
