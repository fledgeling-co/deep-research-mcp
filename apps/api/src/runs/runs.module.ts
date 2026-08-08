import { Module } from '@nestjs/common';
import { DeviceCredentialGuard } from '../auth/device-credential.guard';
import { BudgetsModule } from '../budgets/budgets.module';
import { DevicesModule } from '../devices/devices.module';
import { RunsController } from './runs.controller';
import { RunsService } from './runs.service';

/**
 * Dispatch, progress, clarifying questions and stop.
 *
 * Imports `DevicesModule` for the dispatch guard and `BudgetsModule` for the
 * pre-spend refusal rather than re-deriving either. Both are already the single
 * owner of their answer, and this feature's whole job depends on those answers
 * being the same ones every other surface gets.
 */
@Module({
  imports: [DevicesModule, BudgetsModule],
  controllers: [RunsController],
  providers: [RunsService, DeviceCredentialGuard],
  exports: [RunsService],
})
export class RunsModule {}
