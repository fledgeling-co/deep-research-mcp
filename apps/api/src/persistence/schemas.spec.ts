import { SELECTABLE_BUDGET_PERIODS } from '@dossier/contract';
import { model } from 'mongoose';
import { budgetSchema } from './budget.schemas';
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

/**
 * The stored budget period, constrained where it is written.
 *
 * Asserted here, without a database, for the reason this file already states:
 * every read path calls `periodWindow(doc.period, …)` on **stored** data
 * (`budgets.service.ts:100,266,340,446`, `admin.service.ts:480`), and that
 * function throws for any period it cannot label. So one document carrying
 * `rolling-30d` makes every subsequent read of the whole budgets board answer
 * 500 — for every provider at once, not just the offending row. That shipped
 * once, and closing the HTTP write door left this layer still able to do it:
 * a migration or a partially-rolled-out writer needs no request.
 *
 * `spec-DOS-budget-period-picker` §5.
 */
describe('the stored budget period', () => {
  it('accepts only the periods the server can label', () => {
    expect(budgetSchema.path('period').options.enum).toEqual([...SELECTABLE_BUDGET_PERIODS]);
  });

  it('refuses a period that is on the wire but has no window', async () => {
    const Budget = model('BudgetPeriodEnumSpec', budgetSchema);
    const validate = (period: string): Promise<void> =>
      new Budget({
        fleetId: 'fleet-1',
        provider: 'openai',
        limitCents: 6000,
        period,
        warnThreshold: 0.8,
        keyState: 'held-locally',
        updatedAt: 1,
      }).validate();

    // Decodable by every client, and still not storable — the two sets are
    // deliberately different, and this is the one the database enforces.
    await expect(validate('rolling-30d')).rejects.toThrow(/period/);
    await expect(validate('provider-cycle')).rejects.toThrow(/period/);
    await expect(validate('calendar-month')).resolves.toBeUndefined();
  });
});
