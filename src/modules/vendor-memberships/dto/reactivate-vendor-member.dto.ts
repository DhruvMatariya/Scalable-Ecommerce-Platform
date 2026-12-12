import { Equals, IsOptional } from 'class-validator';

export class ReactivateVendorMemberDto {
  @IsOptional()
  @Equals(true)
  confirmOwnerRestore?: true;
}
