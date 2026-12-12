import { Module } from '@nestjs/common';
import { VendorAuthorizationService } from './vendor-authorization.service.js';
import { VendorMembershipsController } from './vendor-memberships.controller.js';
import { VendorMembershipsService } from './vendor-memberships.service.js';

@Module({
  controllers: [VendorMembershipsController],
  providers: [VendorAuthorizationService, VendorMembershipsService],
})
export class VendorMembershipsModule {}
