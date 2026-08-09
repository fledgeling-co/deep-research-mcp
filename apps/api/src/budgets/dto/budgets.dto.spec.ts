import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SetBudgetDto } from './budgets.dto';

/**
 * The HTTP boundary's own refusal, asserted here rather than only in the
 * contract's Zod schema.
 *
 * Nest's global `ValidationPipe` enforces class-validator metadata and nothing
 * else (CP §2), so a period the Zod schema refuses is still accepted by this
 * endpoint unless the decorator refuses it too. Testing the schema alone would
 * have proved nothing about the route that actually took the bad value.
 *
 * `validateSync` over a `plainToInstance` is exactly what the pipe does; the
 * pipe's own `whitelist`/`forbidNonWhitelisted` behaviour is configured in
 * `main.ts` and is not what this file is about.
 */
describe('SetBudgetDto', () => {
  const validate = (body: unknown) =>
    validateSync(plainToInstance(SetBudgetDto, body), { whitelist: true });

  it('accepts the one period that can be rendered', () => {
    expect(validate({ limitCents: 6000, period: 'calendar-month' })).toHaveLength(0);
  });

  it('accepts an omitted period, which the service defaults', () => {
    expect(validate({ limitCents: 6000 })).toHaveLength(0);
  });

  it.each(['rolling-30d', 'provider-cycle'])(
    'refuses %s at the boundary, so it can never be stored',
    (period) => {
      // Before this, the value validated here, was stored, and then the SAME
      // request returned `rowsFor()` — which calls `periodWindow` on every
      // stored period and throws for this one. The board then answered 500 for
      // that fleet on every client and on the support console, and `DELETE`
      // answered 500 on its way out too. A 400 here is the whole fix.
      const errors = validate({ limitCents: 6000, period });
      expect(errors).toHaveLength(1);
      expect(errors[0]?.property).toBe('period');
    },
  );

  it('still refuses a limit beyond the cap, so the period change did not loosen the rest', () => {
    expect(validate({ limitCents: -1 })).not.toHaveLength(0);
  });
});
