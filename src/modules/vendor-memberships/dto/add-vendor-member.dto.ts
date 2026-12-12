import { IsEnum, IsUUID } from 'class-validator';
import { VendorMembershipRole } from '../../../generated/prisma/client.js';

export class AddVendorMemberDto {
  @IsUUID()
  userId!: string;

  @IsEnum(VendorMembershipRole)
  role!: VendorMembershipRole;
}
