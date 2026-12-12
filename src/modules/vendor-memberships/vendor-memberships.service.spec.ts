import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VendorMembershipsService } from './vendor-memberships.service.js';

const vendorId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const membershipId = '33333333-3333-4333-8333-333333333333';
const timestamp = new Date('2026-12-11T00:00:00.000Z');

describe('VendorMembershipsService reads', () => {
  const authorization = { requireReadAccess: vi.fn() };
  const prisma = {
    vendorMembership: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
  };
  const service = new VendorMembershipsService(prisma as any, authorization as any);

  beforeEach(() => vi.clearAllMocks());

  it('uses stable cursor pagination and omits other member emails for STAFF', async () => {
    authorization.requireReadAccess.mockResolvedValue({ canSeeMemberEmails: false });
    prisma.vendorMembership.findFirst.mockResolvedValue({ id: membershipId });
    prisma.vendorMembership.findMany.mockResolvedValue([
      {
        id: membershipId, userId, role: 'STAFF', status: 'ACTIVE', createdAt: timestamp, updatedAt: timestamp,
        user: { id: userId, email: 'staff@example.test', firstName: 'Staff', lastName: 'Member' },
      },
      {
        id: '44444444-4444-4444-8444-444444444444', userId: '55555555-5555-4555-8555-555555555555',
        role: 'OWNER', status: 'ACTIVE', createdAt: timestamp, updatedAt: timestamp,
        user: { id: '55555555-5555-4555-8555-555555555555', email: 'owner@example.test', firstName: 'Owner', lastName: 'Member' },
      },
    ]);

    const result = await service.list(vendorId, { id: userId } as any, { limit: 1, cursor: membershipId });

    expect(prisma.vendorMembership.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { vendorId },
      cursor: { id: membershipId },
      skip: 1,
      take: 2,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(result.items[0].user).toEqual({ id: userId, firstName: 'Staff', lastName: 'Member', email: 'staff@example.test' });
    expect(result.nextCursor).toBe(membershipId);
  });

  it('rejects a cursor not scoped to the requested Vendor', async () => {
    authorization.requireReadAccess.mockResolvedValue({ canSeeMemberEmails: true });
    prisma.vendorMembership.findFirst.mockResolvedValue(null);

    await expect(service.list(vendorId, { id: userId } as any, { limit: 20, cursor: membershipId }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.vendorMembership.findFirst).toHaveBeenCalledWith({
      where: { id: membershipId, vendorId },
      select: { id: true },
    });
    expect(prisma.vendorMembership.findMany).not.toHaveBeenCalled();
  });

  it('lists only the authenticated user’s active memberships and omits history', async () => {
    prisma.vendorMembership.findMany.mockResolvedValue([{
      id: membershipId, role: 'OWNER', status: 'ACTIVE', createdAt: timestamp, updatedAt: timestamp,
      vendor: { id: vendorId, businessName: 'Business', displayName: null, status: 'ACTIVE' },
    }]);

    const result = await service.listMine({ id: userId } as any, { limit: 20 });

    expect(prisma.vendorMembership.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId, status: 'ACTIVE' },
      take: 21,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(result.items[0].vendor).toEqual({ id: vendorId, name: 'Business', status: 'ACTIVE' });
  });
});
