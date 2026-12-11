import { Module } from '@nestjs/common';
import { AdminVendorApplicationsController } from './admin-vendor-applications.controller.js';
import { AdminVendorApplicationsService } from './admin-vendor-applications.service.js';

@Module({
  controllers: [AdminVendorApplicationsController],
  providers: [AdminVendorApplicationsService],
})
export class AdminVendorApplicationsModule {}
