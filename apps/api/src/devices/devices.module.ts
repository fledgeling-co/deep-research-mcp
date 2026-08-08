import { Module } from '@nestjs/common';
import { DeviceCredentialGuard } from '../auth/device-credential.guard';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

/** Fleet read, rename, unpair, heartbeat and the dispatch guard. */
@Module({
  controllers: [DevicesController],
  providers: [DevicesService, DeviceCredentialGuard],
  exports: [DevicesService],
})
export class DevicesModule {}
