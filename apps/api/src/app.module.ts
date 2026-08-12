import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { DeviceThrottlerGuard } from './auth/device-throttler.guard';
import { HealthController } from './health.controller';
import { AdminModule } from './admin/admin.module';
import { SuspensionModule } from './admin/suspension.module';
import { BillingModule } from './billing/billing.module';
import { BudgetsModule } from './budgets/budgets.module';
import { CreditsModule } from './credits/credits.module';
import { DevicesModule } from './devices/devices.module';
import { LedgerModule } from './ledger/ledger.module';
import { PairingModule } from './pairing/pairing.module';
import { PersistenceModule } from './persistence/persistence.module';
import { PushModule } from './push/push.module';
import { ReconciliationModule } from './reconciliation/reconciliation.module';
import { ReportsModule } from './reports/reports.module';
import { RunsModule } from './runs/runs.module';
import { SecretsModule } from './pairing/secrets.module';
import { SyncModule } from './sync/sync.module';
import { VaultModule } from './vault/vault.module';

// The dAIolog platform baseline: global env config, in-process scheduling
// (BP §16: a persistent process runs its own cron — no CRON_SECRET endpoints
// for work it can run directly), and a default rate limit on every route.
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    SecretsModule,
    PersistenceModule.forRoot(),
    // Global, and after PersistenceModule because it reads DEVICE_STORE. It
    // owns RUN_NOTIFIER and BUDGET_NOTIFIER, which were placeholders until
    // DOS-push-transport gave them a wire.
    PushModule,
    SuspensionModule,
    PairingModule,
    DevicesModule,
    BudgetsModule,
    BillingModule,
    CreditsModule,
    RunsModule,
    LedgerModule,
    ReportsModule,
    SyncModule,
    VaultModule,
    AdminModule,
    ReconciliationModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: DeviceThrottlerGuard }],
})
export class AppModule {}
