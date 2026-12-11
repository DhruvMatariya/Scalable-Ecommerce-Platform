import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { VendorApplicationStatus } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../lib/database/prisma.service.js';
import type { ListAdminVendorApplicationsDto } from './dto/list-admin-vendor-applications.dto.js';

const applicantSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  status: true,
  emailVerifiedAt: true,
} as const;

const summarySelect = {
  id: true,
  status: true,
  submittedAt: true,
  createdAt: true,
  decisionAt: true,
  businessName: true,
  displayName: true,
  businessType: true,
  countryCode: true,
  applicant: { select: applicantSelect },
} as const;

const detailSelect = {
  id: true,
  applicantUserId: true,
  status: true,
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
  submittedAt: true,
  decisionByUserId: true,
  decisionAt: true,
  rejectionReason: true,
  withdrawnAt: true,
  createdAt: true,
  updatedAt: true,
  applicant: { select: applicantSelect },
} as const;

type ReviewRow = {
  id: string;
  applicantUserId: string;
  status: VendorApplicationStatus;
  businessName: string;
  displayName: string | null;
  businessType: string;
  registrationNumber: string | null;
  contactEmail: string;
  contactPhone: string;
  websiteUrl: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  region: string;
  postalCode: string;
  countryCode: string;
  submittedAt: Date;
  decisionByUserId: string | null;
  decisionAt: Date | null;
  rejectionReason: string | null;
  withdrawnAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  applicant: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    status: string;
    emailVerifiedAt: Date | null;
  };
};

@Injectable()
export class AdminVendorApplicationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list({ limit, cursor, status }: ListAdminVendorApplicationsDto) {
    if (cursor) {
      const cursorRow = await this.prisma.vendorApplication.findFirst({
        where: { id: cursor, ...(status ? { status } : {}) },
        select: { id: true },
      });
      if (!cursorRow) throw new BadRequestException('Invalid application cursor.');
    }

    const rows = await this.prisma.vendorApplication.findMany({
      where: status ? { status } : {},
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: summarySelect,
    });

    const hasMore = rows.length > limit;
    const items = (hasMore ? rows.slice(0, limit) : rows).map((row) => ({
      id: row.id,
      status: row.status,
      submittedAt: row.submittedAt,
      createdAt: row.createdAt,
      decisionAt: row.decisionAt,
      businessName: row.businessName,
      displayName: row.displayName,
      businessType: row.businessType,
      countryCode: row.countryCode,
      applicant: {
        id: row.applicant.id,
        email: row.applicant.email,
        firstName: row.applicant.firstName,
        lastName: row.applicant.lastName,
        status: row.applicant.status,
        emailVerifiedAt: row.applicant.emailVerifiedAt,
      },
    }));

    return { items, nextCursor: hasMore ? items.at(-1)?.id ?? null : null };
  }

  async findOne(id: string) {
    const row = await this.prisma.vendorApplication.findUnique({
      where: { id },
      select: detailSelect,
    });
    if (!row) throw new NotFoundException('Vendor application not found.');
    return this.toDetail(row as ReviewRow);
  }

  async approve(id: string, reviewerUserId: string) {
    const decisionAt = new Date();
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.vendorApplication.updateMany({
        where: {
          id,
          status: 'SUBMITTED',
          applicantUserId: { not: reviewerUserId },
        },
        data: {
          status: 'APPROVED',
          decisionByUserId: reviewerUserId,
          decisionAt,
          rejectionReason: null,
          withdrawnAt: null,
        },
      });

      if (claimed.count !== 1) {
        await this.throwIneligibleDecision(tx, id, reviewerUserId);
      }

      const row = await tx.vendorApplication.findUnique({
        where: { id },
        select: detailSelect,
      });
      if (!row) throw new NotFoundException('Vendor application not found.');

      const vendor = await tx.vendor.create({
        data: {
          sourceApplicationId: row.id,
          businessName: row.businessName,
          displayName: row.displayName,
          businessType: row.businessType,
          registrationNumber: row.registrationNumber,
          contactEmail: row.contactEmail,
          contactPhone: row.contactPhone,
          websiteUrl: row.websiteUrl,
          addressLine1: row.addressLine1,
          addressLine2: row.addressLine2,
          city: row.city,
          region: row.region,
          postalCode: row.postalCode,
          countryCode: row.countryCode,
        },
        select: { id: true },
      });

      const membership = await tx.vendorMembership.create({
        data: {
          vendorId: vendor.id,
          userId: row.applicantUserId,
          createdByUserId: reviewerUserId,
          role: 'OWNER',
          status: 'ACTIVE',
        },
        select: { id: true, userId: true, role: true, status: true },
      });

      return {
        application: this.toDetail(row as ReviewRow),
        vendorId: vendor.id,
        membership,
      };
    });
  }

  async reject(id: string, reviewerUserId: string, rejectionReason: string) {
    const decisionAt = new Date();
    const result = await this.prisma.vendorApplication.updateMany({
      where: {
        id,
        status: 'SUBMITTED',
        applicantUserId: { not: reviewerUserId },
      },
      data: {
        status: 'REJECTED',
        decisionByUserId: reviewerUserId,
        decisionAt,
        rejectionReason,
        withdrawnAt: null,
      },
    });

    if (result.count !== 1) {
      await this.throwIneligibleDecision(this.prisma, id, reviewerUserId);
    }
    return this.findOne(id);
  }

  private async throwIneligibleDecision(
    db: Pick<PrismaService, 'vendorApplication'>,
    id: string,
    reviewerUserId: string,
  ): Promise<never> {
    const current = await db.vendorApplication.findUnique({
      where: { id },
      select: { applicantUserId: true, status: true },
    });
    if (!current) throw new NotFoundException('Vendor application not found.');
    if (current.applicantUserId === reviewerUserId) {
      throw new ForbiddenException('Reviewers cannot decide their own applications.');
    }
    throw new ConflictException('Vendor application is no longer submitted.');
  }

  private toDetail(row: ReviewRow) {
    return {
      id: row.id,
      applicantUserId: row.applicantUserId,
      status: row.status,
      businessName: row.businessName,
      displayName: row.displayName,
      businessType: row.businessType,
      registrationNumber: row.registrationNumber,
      contactEmail: row.contactEmail,
      contactPhone: row.contactPhone,
      websiteUrl: row.websiteUrl,
      addressLine1: row.addressLine1,
      addressLine2: row.addressLine2,
      city: row.city,
      region: row.region,
      postalCode: row.postalCode,
      countryCode: row.countryCode,
      submittedAt: row.submittedAt,
      decisionByUserId: row.decisionByUserId,
      decisionAt: row.decisionAt,
      rejectionReason: row.rejectionReason,
      withdrawnAt: row.withdrawnAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      applicant: {
        id: row.applicant.id,
        email: row.applicant.email,
        firstName: row.applicant.firstName,
        lastName: row.applicant.lastName,
        status: row.applicant.status,
        emailVerifiedAt: row.applicant.emailVerifiedAt,
      },
    };
  }
}
