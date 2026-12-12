import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { AddVendorMemberDto } from './dto/add-vendor-member.dto.js';
import { ChangeVendorMemberRoleDto } from './dto/change-vendor-member-role.dto.js';
import { ListVendorMembershipsDto } from './dto/list-vendor-memberships.dto.js';
import { ReactivateVendorMemberDto } from './dto/reactivate-vendor-member.dto.js';
import { TransferVendorOwnershipDto } from './dto/transfer-vendor-ownership.dto.js';
import { VendorMembershipsService } from './vendor-memberships.service.js';

@Controller()
export class VendorMembershipsController {
  constructor(private readonly memberships: VendorMembershipsService) {}

  @Get('vendors/:vendorId/members')
  list(
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListVendorMembershipsDto,
  ) {
    return this.memberships.list(vendorId, user, query);
  }

  @Get('me/vendor-memberships')
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListVendorMembershipsDto,
  ) {
    return this.memberships.listMine(user, query);
  }

  @Post('vendors/:vendorId/members')
  add(
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AddVendorMemberDto,
  ) {
    return this.memberships.add(vendorId, user, dto);
  }

  @Post('vendors/:vendorId/members/:membershipId/reactivate')
  @HttpCode(HttpStatus.OK)
  reactivate(
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ReactivateVendorMemberDto = {},
  ) {
    return this.memberships.reactivate(vendorId, membershipId, user, dto);
  }

  @Patch('vendors/:vendorId/members/:membershipId/role')
  changeRole(
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangeVendorMemberRoleDto,
  ) {
    return this.memberships.changeRole(vendorId, membershipId, user, dto);
  }

  @Post('vendors/:vendorId/members/:membershipId/suspend')
  @HttpCode(HttpStatus.OK)
  suspend(
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.memberships.suspend(vendorId, membershipId, user);
  }

  @Delete('vendors/:vendorId/members/:membershipId')
  remove(
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.memberships.remove(vendorId, membershipId, user);
  }

  @Post('vendors/:vendorId/members/:membershipId/transfer-ownership')
  @HttpCode(HttpStatus.OK)
  transferOwnership(
    @Param('vendorId', ParseUUIDPipe) vendorId: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TransferVendorOwnershipDto,
  ) {
    return this.memberships.transferOwnership(vendorId, membershipId, user, dto);
  }
}
