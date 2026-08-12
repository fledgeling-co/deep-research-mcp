import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationService } from './reconciliation.service';

/**
 * The container actually resolves this module.
 *
 * `pnpm gate` is lint, typecheck, build and unit tests, and **not one of them
 * instantiates a module** — every unit test in this app constructs its classes
 * directly. The repo has already paid for that gap twice: providers registered
 * with `useClass` whose defaulted constructor parameters Nest could not see, and
 * a provider taking a class-typed parameter that was really provided under a
 * symbol. Both compiled, both linted, and neither would start.
 *
 * `ReconciliationService` injects four tokens from the global
 * `PersistenceModule` and one service from `LedgerModule`, which this module has
 * to import for it. That import is precisely the kind of line a refactor drops
 * without any other gate noticing.
 *
 * **`NestFactory.create`, not `@nestjs/testing`** — the same choice
 * `app.module.spec.ts` made and for the same reason: the testing package is not
 * a dependency here and adding it would touch `pnpm-lock.yaml`, a shared surface
 * with sibling branches in flight. Building the real application is the stronger
 * check anyway, because it is the call the process itself makes.
 *
 * Deliberately narrow: this asserts the wiring resolves, not that anything
 * works. The behaviour is in `reconciliation.service.spec.ts`.
 */
describe('the reconciliation container', () => {
  it('builds the API with the reconciliation module wired in', async () => {
    const app = await NestFactory.create(AppModule, { abortOnError: false });
    try {
      await app.init();

      expect(app.get(ReconciliationService, { strict: false })).toBeInstanceOf(
        ReconciliationService,
      );
      expect(app.get(ReconciliationController, { strict: false })).toBeInstanceOf(
        ReconciliationController,
      );
    } finally {
      await app.close();
    }
  });
});
