import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { VaultService } from './vault/vault.service';
import { VAULT_STORE } from './vault/ports';
import { VAULT_KEYRING, type VaultKeyringPort } from './vault/vault.keyring';

/**
 * The container actually resolves, and the controllers actually instantiate.
 *
 * `apps/api` had no test that built a module until this one, and the repo has
 * already paid for that: two providers registered with `useClass` took
 * defaulted constructor parameters, Nest read `design:paramtypes`, found
 * `String` and `Function`, and threw `UndefinedDependencyException` — so the
 * API did not start at all. Lint, typecheck and build all passed, because none
 * of them instantiate anything. `persistence.module.ts` records the incident.
 *
 * `DOS-key-vault` adds a module, a controller and two providers to that
 * container, so it adds the check it needs.
 *
 * **`NestFactory.create`, not `@nestjs/testing`.** The testing package is not a
 * dependency here, and adding one would touch `pnpm-lock.yaml` — a shared
 * surface with two branches in flight, and the conflict the orchestrator's
 * merge-ordering note exists for. `NestFactory` is already imported by
 * `main.ts`, and building the real application is a stronger check than
 * compiling a testing module anyway: it is the same call the process makes.
 *
 * Deliberately narrow. This asserts that the wiring resolves, not that anything
 * works — the behaviour lives in `vault.service.spec.ts`.
 */
describe('the API container', () => {
  it('builds, and the vault resolves with its store and its keyring', async () => {
    const app = await NestFactory.create(AppModule, { abortOnError: false });
    try {
      await app.init();

      expect(app.get(VaultService, { strict: false })).toBeInstanceOf(VaultService);
      expect(app.get(VAULT_STORE, { strict: false })).toBeDefined();

      // The keyring resolves and reports a posture rather than throwing. In
      // this configuration there is no DOSSIER_VAULT_KEK, so the honest answer
      // is "not accepting deposits" — which the status route then states.
      const keyring = app.get<VaultKeyringPort>(VAULT_KEYRING, { strict: false });
      expect(typeof keyring.available).toBe('boolean');
    } finally {
      await app.close();
    }
  });
});
