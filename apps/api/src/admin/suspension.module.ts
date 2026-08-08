import { Module } from '@nestjs/common';
import { SuspensionService } from './suspension.service';

/**
 * Suspension, alone in a module — and the module boundary is the point.
 *
 * `BillingModule` needs it to fold a hold into the `CloudAccess` every client
 * reads. `AdminModule` needs it to place and lift holds, and it also imports
 * `BillingModule` to compose the console's view. If suspension lived in
 * `AdminModule`, those two imports would form a cycle and the answer would be a
 * `forwardRef`, which CP §2 says to avoid by extracting shared logic into a
 * third module. This is that third module.
 *
 * The stores it reads come from the global `PersistenceModule`, so this module
 * imports nothing at all.
 */
@Module({
  providers: [SuspensionService],
  exports: [SuspensionService],
})
export class SuspensionModule {}
