import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { REPORT_BODY_PORT } from './ports';
import { HttpReportBody } from './report-body.http';

/**
 * The report-body module.
 *
 * `DeviceCredentialGuard` needs `DEVICE_STORE` and `PairingSecrets`, both of
 * which are provided globally — `PersistenceModule.forRoot()` and
 * `SecretsModule` — so this module binds only what it owns. That is the same
 * arrangement `SyncModule` and `VaultModule` use.
 *
 * **`HttpReportBody` takes no constructor parameters**, deliberately. This repo
 * has twice shipped a provider registered with `useClass` whose constructor
 * carried a parameter Nest could not resolve — `design:paramtypes` gave it
 * `String` or a class where a symbol token was needed — and the API failed to
 * start while lint, typecheck and build all passed, because none of them
 * instantiate anything. The adapter reads its configuration from `process.env`
 * at call time, so there is no parameter to mis-declare, and
 * `app.module.spec.ts` builds a real container to prove the wiring resolves.
 */
@Module({
  controllers: [ReportsController],
  providers: [ReportsService, { provide: REPORT_BODY_PORT, useClass: HttpReportBody }],
  exports: [ReportsService],
})
export class ReportsModule {}
