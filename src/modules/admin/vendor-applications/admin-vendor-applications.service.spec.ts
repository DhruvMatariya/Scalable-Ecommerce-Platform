import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../../../lib/database/prisma.service.js';
import { AdminVendorApplicationsService } from './admin-vendor-applications.service.js';

const reviewerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const applicantId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const applicationId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const now = new Date('2026-12-11T00:00:00.000Z');

function initialApplication(displayName: string | null = 'Requested Name') {
  return {
    id: applicationId,
    applicantUserId: applicantId,
    status: 'SUBMITTED',
    businessName: 'Legal Name LLC',
    displayName,
    businessType: 'Retail',
    registrationNumber: null,
    contactEmail: 'owner@example.com',
    contactPhone: '+1 555 0100',
    websiteUrl: null,
    addressLine1: '1 Main Street',
    addressLine2: null,
    city: 'Example City',
    region: 'Example Region',
    postalCode: '12345',
    countryCode: 'US',
    submittedAt: now,
    decisionByUserId: null,
    decisionAt: null,
    rejectionReason: null,
    withdrawnAt: null,
    createdAt: now,
    updatedAt: now,
    applicant: {
      id: applicantId,
      email: 'owner@example.com',
      firstName: 'Owner',
      lastName: 'Applicant',
      status: 'ACTIVE',
      emailVerifiedAt: now,
    },
  };
}

async function createHarness(options: { displayName?: string | null; failVendor?: boolean; failMembership?: boolean } = {}) {
  const state = {
    application: initialApplication(options.displayName === undefined ? 'Requested Name' : options.displayName),
    vendors: [] as Record<string, unknown>[],
    memberships: [] as Record<string, unknown>[],
  };

  const detail = () => state.application;
  const matches = (where: any) => where.id === state.application.id &&
    where.status === state.application.status &&
    (where.applicantUserId?.not ? where.applicantUserId.not !== state.application.applicantUserId : true);
  const tx: any = {
    vendorApplication: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(state.application, data);
        state.application.updatedAt = new Date();
        return { count: 1 };
      }),
      findUnique: vi.fn(async ({ where }: any) => where.id === state.application.id ? detail() : null),
    },
    vendor: {
      create: vi.fn(async ({ data }: any) => {
        if (options.failVendor) throw new Error('vendor create failed');
        const vendor = { id: `vendor-${state.vendors.length + 1}`, ...data };
        state.vendors.push(vendor);
        return { id: vendor.id };
      }),
    },
    vendorMembership: {
      create: vi.fn(async ({ data }: any) => {
        if (options.failMembership) throw new Error('membership create failed');
        const membership = { id: `membership-${state.memberships.length + 1}`, ...data };
        state.memberships.push(membership);
        return { id: membership.id, userId: membership.userId, role: membership.role, status: membership.status };
      }),
    },
  };

  const prisma: any = {
    vendorApplication: {
      findFirst: vi.fn(async ({ where }: any) =>
        where.id === state.application.id && (!where.status || where.status === state.application.status)
          ? { id: state.application.id }
          : null),
      findMany: vi.fn(async ({ where }: any) =>
        (!where.status || where.status === state.application.status) ? [state.application] : []),
      findUnique: vi.fn(async ({ where }: any) => where.id === state.application.id ? detail() : null),
      updateMany: tx.vendorApplication.updateMany,
    },
    vendor: tx.vendor,
    vendorMembership: tx.vendorMembership,
    $transaction: vi.fn(async (callback: (transaction: any) => unknown) => {
      const before = structuredClone(state);
      try {
        return await callback(tx);
      } catch (error) {
        if (before.application.status === 'SUBMITTED' && state.application.status === 'APPROVED') {
          state.application = before.application;
          state.vendors = before.vendors;
          state.memberships = before.memberships;
        }
        throw error;
      }
    }),
  };

  const module = await Test.createTestingModule({
    providers: [AdminVendorApplicationsService, { provide: PrismaService, useValue: prisma }],
  }).compile();
  return { service: module.get(AdminVendorApplicationsService), module, state, prisma, tx };
}

describe('AdminVendorApplicationsService', () => {
  it('filters and paginates the review queue with stable ordering', async () => {
    const harness = await createHarness();
    await harness.service.list({ status: 'SUBMITTED', limit: 10, cursor: applicationId });
    expect(harness.prisma.vendorApplication.findFirst).toHaveBeenCalledWith({
      where: { id: applicationId, status: 'SUBMITTED' }, select: { id: true },
    });
    expect(harness.prisma.vendorApplication.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'SUBMITTED' }, cursor: { id: applicationId }, skip: 1, take: 11,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    await harness.module.close();
  });

  it('returns the last included ID as nextCursor when another page exists', async () => {
    const harness = await createHarness();
    const rows = Array.from({ length: 21 }, (_, index) => ({
      ...initialApplication(),
      id: `application-${index}`,
    }));
    harness.prisma.vendorApplication.findMany.mockResolvedValue(rows);
    const result = await harness.service.list({ limit: 20 });
    expect(result.items).toHaveLength(20);
    expect(result.nextCursor).toBe('application-19');
    expect(harness.prisma.vendorApplication.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 21 }));
    await harness.module.close();
  });

  it('returns review details without authentication or session fields', async () => {
    const harness = await createHarness();
    const result = await harness.service.findOne(applicationId);
    expect(result.applicant).toMatchObject({ id: applicantId, email: 'owner@example.com' });
    expect(result.applicant).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('sessions');
    await harness.module.close();
  });

  it('approves once and creates an ACTIVE OWNER from the immutable snapshot', async () => {
    const harness = await createHarness();
    const result = await harness.service.approve(applicationId, reviewerId);
    expect(harness.state.application).toMatchObject({
      status: 'APPROVED', decisionByUserId: reviewerId, rejectionReason: null, withdrawnAt: null,
    });
    expect(harness.state.application.businessName).toBe('Legal Name LLC');
    expect(harness.state.vendors).toHaveLength(1);
    expect(harness.state.vendors[0]).toMatchObject({
      sourceApplicationId: applicationId,
      businessName: 'Legal Name LLC',
      displayName: 'Requested Name',
    });
    expect(harness.state.memberships).toEqual([expect.objectContaining({
      vendorId: 'vendor-1', userId: applicantId, createdByUserId: reviewerId, role: 'OWNER', status: 'ACTIVE',
    })]);
    expect(result.vendorId).toBe('vendor-1');
    await harness.module.close();
  });

  it('copies a null requested displayName as null without a businessName fallback', async () => {
    const harness = await createHarness({ displayName: null });
    await harness.service.approve(applicationId, reviewerId);
    expect(harness.state.vendors[0]).toMatchObject({ businessName: 'Legal Name LLC', displayName: null });
    await harness.module.close();
  });

  it('allows only one concurrent approval to claim an application', async () => {
    const harness = await createHarness();
    const outcomes = await Promise.allSettled([
      harness.service.approve(applicationId, reviewerId),
      harness.service.approve(applicationId, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    expect((outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult).reason)
      .toBeInstanceOf(ConflictException);
    expect(harness.state.vendors).toHaveLength(1);
    expect(harness.state.memberships).toHaveLength(1);
    await harness.module.close();
  });

  it.each(['vendor', 'membership'])('rolls back application approval when %s creation fails', async (failure) => {
    const harness = await createHarness({ failVendor: failure === 'vendor', failMembership: failure === 'membership' });
    await expect(harness.service.approve(applicationId, reviewerId)).rejects.toThrow(`${failure} create failed`);
    expect(harness.state.application.status).toBe('SUBMITTED');
    expect(harness.state.vendors).toHaveLength(0);
    expect(harness.state.memberships).toHaveLength(0);
    await harness.module.close();
  });

  it('rejects with reviewer metadata and preserves the historical application', async () => {
    const harness = await createHarness();
    const result = await harness.service.reject(applicationId, reviewerId, 'Not eligible');
    expect(harness.state.application).toMatchObject({
      status: 'REJECTED', decisionByUserId: reviewerId, rejectionReason: 'Not eligible', withdrawnAt: null,
    });
    expect(result.status).toBe('REJECTED');
    expect(harness.state.vendors).toHaveLength(0);
    await harness.module.close();
  });

  it('returns 409 for an already decided application and 404 for a missing one', async () => {
    const harness = await createHarness();
    harness.state.application.status = 'REJECTED';
    await expect(harness.service.approve(applicationId, reviewerId)).rejects.toBeInstanceOf(ConflictException);
    await expect(harness.service.reject(applicationId, reviewerId, 'Reason')).rejects.toBeInstanceOf(ConflictException);
    await expect(harness.service.findOne('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'))
      .rejects.toBeInstanceOf(NotFoundException);
    await harness.module.close();
  });

  it('prevents a reviewer from deciding their own application', async () => {
    const harness = await createHarness();
    harness.state.application.applicantUserId = reviewerId;
    await expect(harness.service.approve(applicationId, reviewerId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(harness.service.reject(applicationId, reviewerId, 'Reason')).rejects.toBeInstanceOf(ForbiddenException);
    await harness.module.close();
  });
});
