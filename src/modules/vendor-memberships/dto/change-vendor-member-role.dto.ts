import { IsEnum } from 'class-validator';
import { VendorMembershipRole } from '../../../generated/prisma/client.js';

export class ChangeVendorMemberRoleDto {
  @IsEnum(VendorMembershipRole)
  role!: VendorMembershipRole;
}
