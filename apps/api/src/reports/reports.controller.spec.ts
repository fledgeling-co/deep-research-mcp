import { UnauthorizedException } from '@nestjs/common';
import { DeviceCredentialGuard } from '../auth/device-credential.guard';
import { ReportsController } from './reports.controller';
import type { ReportsService } from './reports.service';

/**
 * The controller's own two jobs, neither of which any other suite covers.
 *
 * `reports.service.spec.ts` proves what happens to a request once it has a
 * fleet. `app.module.spec.ts` proves the container builds and Nest maps the
 * route. Between them sits the thing that decides whether the route is
 * authenticated at all — and if `@UseGuards` were deleted tomorrow, every one
 * of those tests would still pass while the route served any caller's report
 * to anyone.
 */
describe('ReportsController', () => {
  it('is guarded by the device credential guard', () => {
    // Read off the class, so this fails if the decorator is removed, moved to a
    // single method and forgotten on the next one, or swapped for a weaker
    // guard. The guard is deliberately on the CONTROLLER rather than the
    // method: a route added here later is then born authenticated.
    const guards = Reflect.getMetadata('__guards__', ReportsController) as unknown[] | undefined;
    expect(guards).toContain(DeviceCredentialGuard);
  });

  it('reads with the fleet from the credential, and passes the caller nothing it chose', async () => {
    const calls: unknown[][] = [];
    const service = {
      readBody: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve({
          slug: 'a'.repeat(22),
          kind: 'source',
          contentType: 'text/markdown; charset=utf-8',
          text: 'x',
          totalChars: 1,
          truncated: false,
          truncationNote: null,
        });
      },
    } as unknown as ReportsService;

    await new ReportsController(service).body('a'.repeat(22), 'source', '5000', {
      deviceId: 'dev_AAAAAAAAAAAAAAAA',
      fleetId: 'flt_from_the_guard',
    });

    // The fleet is the guard's, first argument, ahead of anything from the
    // request. There is no path by which a caller supplies one.
    expect(calls[0]?.[0]).toBe('flt_from_the_guard');
    expect(calls[0]).toEqual(['flt_from_the_guard', 'a'.repeat(22), 'source', '5000']);
  });

  it('refuses rather than reading with an undefined fleet when there is no identity', async () => {
    // Unreachable behind the guard, and a throw rather than a non-null
    // assertion anyway: `undefined` in a Mongo filter is not an empty result on
    // every driver path, so the cost of being wrong here is a read scoped to
    // nothing in particular.
    const service = {
      readBody: () => Promise.reject(new Error('must not be called')),
    } as unknown as ReportsService;

    await expect(
      new ReportsController(service).body('a'.repeat(22), 'source', undefined, null),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
