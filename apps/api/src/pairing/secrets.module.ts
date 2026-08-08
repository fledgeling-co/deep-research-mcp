import { Global, Module } from '@nestjs/common';
import { PairingSecrets } from './pairing.secrets';

/**
 * `PairingSecrets` must be a singleton, and Nest scopes providers per module.
 *
 * Listing it in `PairingModule` and `DevicesModule` produced two instances.
 * With `PAIRING_HMAC_SECRET` set they agree, so the fault is invisible in
 * production — but in development each instance generates its OWN ephemeral
 * key, so `PairingService` stored a credential hashed with one key and
 * `DeviceCredentialGuard` verified it against another. Every request after a
 * successful pair returned 401, with nothing in the logs to say why.
 *
 * Global, once, is the fix. It is a `@Global()` module rather than an export
 * because both feature modules and the guards they instantiate need it.
 */
@Global()
@Module({
  providers: [PairingSecrets],
  exports: [PairingSecrets],
})
export class SecretsModule {}
