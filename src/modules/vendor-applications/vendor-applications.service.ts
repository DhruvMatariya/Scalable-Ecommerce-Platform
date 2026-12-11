import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../lib/database/prisma.service.js';
import type { CreateVendorApplicationDto } from './dto/create-vendor-application.dto.js';
import type { ListVendorApplicationsDto } from './dto/list-vendor-applications.dto.js';

const applicationSelect = {
  id: true,
  status: true,
  submittedAt: true,
  businessName: true,
  displayName: true,
  businessType: true,
  registrationNumber: true,
  contactEmail: true,
  contactPhone: true,
  websiteUrl: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  region: true,
  postalCode: true,
  countryCode: true,
} as const;

function isPendingApplicationUniqueViolation(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) return false;

  const target = error.meta?.target;
  return target === 'VendorApplication_one_pending_per_applicant_key' ||
    (Array.isArray(target) && target.length === 1 && target[0] === 'applicantUserId');
}

@Injectable()
export class VendorApplicationsService {
  constructor(private readonly prisma: PrismaService) {}

  async submit(applicantUserId: string, input: CreateVendorApplicationDto) {
    try {
      return await this.prisma.vendorApplication.create({
        data: {
          businessName: input.businessName,
          displayName: input.displayName,
          businessType: input.businessType,
          registrationNumber: input.registrationNumber,
          contactEmail: input.contactEmail,
          contactPhone: input.contactPhone,
          websiteUrl: input.websiteUrl,
          addressLine1: input.addressLine1,
          addressLine2: input.addressLine2,
          city: input.city,
          region: input.region,
          postalCode: input.postalCode,
          countryCode: input.countryCode,
          applicantUserId,
          status: 'SUBMITTED',
        },
        select: applicationSelect,
      });
    } catch (error) {
      if (isPendingApplicationUniqueViolation(error)) {
        throw new ConflictException('A submitted vendor application already exists.');
      }
      throw error;
    }
  }

  async list(applicantUserId: string, { limit, cursor }: ListVendorApplicationsDto) {
    if (cursor) {
      const ownedCursor = await this.prisma.vendorApplication.findFirst({
        where: { id: cursor, applicantUserId },
        select: { id: true },
      });
      if (!ownedCursor) throw new BadRequestException('Invalid application cursor.');
    }

    const applications = await this.prisma.vendorApplication.findMany({
      where: { applicantUserId },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: applicationSelect,
    });

    const hasMore = applications.length > limit;
    const items = hasMore ? applications.slice(0, limit) : applications;
    return {
      items,
      nextCursor: hasMore ? items.at(-1)?.id ?? null : null,
    };
  }

  async findOne(applicantUserId: string, id: string) {
    const application = await this.prisma.vendorApplication.findFirst({
      where: { id, applicantUserId },
      select: applicationSelect,
    });
    if (!application) throw new NotFoundException('Vendor application not found.');
    return application;
  }
}
