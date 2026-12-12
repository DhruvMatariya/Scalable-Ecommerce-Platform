import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './lib/database/prisma.module.js';
import { ArcjetModule } from './common/security/arcjet/arcjet.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { AuthorizationModule } from './modules/authorization/authorization.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { AdminVendorApplicationsModule } from './modules/admin/vendor-applications/admin-vendor-applications.module.js';
import { VendorApplicationsModule } from './modules/vendor-applications/vendor-applications.module.js';
import { VendorMembershipsModule } from './modules/vendor-memberships/vendor-memberships.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    ArcjetModule,
    AuthModule,
    AuthorizationModule,
    HealthModule,
    VendorApplicationsModule,
    VendorMembershipsModule,
    AdminVendorApplicationsModule,
  ],
})
export class AppModule {}
