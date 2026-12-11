import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { Permissions } from '../../authorization/decorators/permissions.decorator.js';
import { Roles } from '../../authorization/decorators/roles.decorator.js';
import { AdminVendorApplicationsService } from './admin-vendor-applications.service.js';
import { ListAdminVendorApplicationsDto } from './dto/list-admin-vendor-applications.dto.js';
import { RejectVendorApplicationDto } from './dto/reject-vendor-application.dto.js';

@Controller('admin/vendor-applications')
@Roles('ADMIN')
@Permissions('seller:approve')
export class AdminVendorApplicationsController {
  constructor(private readonly applications: AdminVendorApplicationsService) {}

  @Get()
  list(@Query() query: ListAdminVendorApplicationsDto) {
    return this.applications.list(query);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.applications.findOne(id);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() reviewer: AuthenticatedUser,
  ) {
    return this.applications.approve(id, reviewer.id);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() reviewer: AuthenticatedUser,
    @Body() dto: RejectVendorApplicationDto,
  ) {
    return this.applications.reject(id, reviewer.id, dto.rejectionReason);
  }
}
