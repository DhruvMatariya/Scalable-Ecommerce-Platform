import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsString,
  IsUrl,
  Length,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const optionalWhenMissing = (_: unknown, value: unknown) => value !== undefined;

export class CreateVendorApplicationDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  businessName!: string;

  @Transform(trimString)
  @ValidateIf(optionalWhenMissing)
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  displayName?: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  businessType!: string;

  @Transform(trimString)
  @ValidateIf(optionalWhenMissing)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  registrationNumber?: string;

  @Transform(trimString)
  @IsEmail()
  @MaxLength(320)
  contactEmail!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  contactPhone!: string;

  @Transform(trimString)
  @ValidateIf(optionalWhenMissing)
  @IsUrl({ require_protocol: true })
  @MaxLength(2048)
  websiteUrl?: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  addressLine1!: string;

  @Transform(trimString)
  @ValidateIf(optionalWhenMissing)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  addressLine2?: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  city!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  region!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  postalCode!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Length(2, 2)
  countryCode!: string;
}
