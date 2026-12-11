import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CreateVendorApplicationDto } from './dto/create-vendor-application.dto.js';
import { ListVendorApplicationsDto } from './dto/list-vendor-applications.dto.js';
import { VendorApplicationsService } from './vendor-applications.service.js';

@Controller('vendor-applications')
export class VendorApplicationsController {
  constructor(private readonly applications: VendorApplicationsService) {}

  @Post()
  submit(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateVendorApplicationDto,
  ) {
    return this.applications.submit(user.id, dto);
  }

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListVendorApplicationsDto,
  ) {
    return this.applications.list(user.id, query);
  }

  @Get(':id')
  findOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.applications.findOne(user.id, id);
  }
}
