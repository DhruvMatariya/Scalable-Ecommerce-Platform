import { IsIn, IsUUID } from 'class-validator';

export class TransferVendorOwnershipDto {
  @IsUUID()
  successorMembershipId!: string;

  @IsIn(['MANAGER', 'STAFF'])
  previousOwnerRole!: 'MANAGER' | 'STAFF';
}
