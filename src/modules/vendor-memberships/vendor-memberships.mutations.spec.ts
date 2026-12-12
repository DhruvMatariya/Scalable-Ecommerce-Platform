import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VendorMembershipsService } from './vendor-memberships.service.js';

const vendorId = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';
const targetId = '33333333-3333-4333-8333-333333333333';
const membershipId = '44444444-4444-4444-8444-444444444444';
const successorMembershipId = '55555555-5555-4555-8555-555555555555';
const timestamp = new Date('2026-12-11T00:00:00.000Z');

describe('VendorMembershipsService mutations', () => {
  let actorRole: string;
  let targetRole: string;
  let targetStatus: string;
  let targetUserStatus: string;
  let targetMembershipUserId: string;
  let targetEmailVerifiedAt: Date | null;
  let created: any;
  let updated: any;
  let tx: any;
  let prisma: any;
  let authorization: any;
  let service: VendorMembershipsService;

  beforeEach(() => {
    actorRole = 'OWNER';
    targetRole = 'STAFF';
    targetStatus = 'REMOVED';
    targetUserStatus = 'ACTIVE';
    targetMembershipUserId = targetId;
    targetEmailVerifiedAt = timestamp;
    created = {
      id: membershipId, vendorId, userId: targetId, role: 'STAFF', status: 'ACTIVE',
      createdAt: timestamp, updatedAt: timestamp,
      user: { id: targetId, email: 'target@example.test', firstName: 'Target', lastName: 'Member' },
    };
    updated = { ...created, role: targetRole, status: 'ACTIVE', createdByUserId: actorId };
    tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: vendorId, status: 'ACTIVE' }]),
      vendorMembership: {
        findUnique: vi.fn().mockResolvedValue({ role: actorRole, status: 'ACTIVE' }),
        findFirst: vi.fn().mockImplementation(async ({ where }: any) => ({
          ...created,
          id: where.id,
          userId: where.id === membershipId ? targetMembershipUserId : targetId,
          role: where.id === membershipId ? targetRole : 'STAFF',
          status: where.id === membershipId ? targetStatus : 'ACTIVE',
          user: {
            ...created.user,
            status: targetUserStatus,
            emailVerifiedAt: targetEmailVerifiedAt,
          },
        })),
        create: vi.fn().mockResolvedValue(created),
        update: vi.fn().mockImplementation(async ({ where, data }: any) => ({ ...updated, id: where.id, ...data })),
      },
      user: {
        findUnique: vi.fn().mockImplementation(async () => ({
          id: targetId, status: targetUserStatus, emailVerifiedAt: targetEmailVerifiedAt,
        })),
      },
    };
    prisma = { $transaction: vi.fn((callback: (transaction: any) => unknown) => callback(tx)) };
    authorization = { requireMutationVendor: vi.fn(async () => actorRole) };
    service = new VendorMembershipsService(prisma, authorization as any);
  });

  it('adds an eligible existing user and derives creator/status from the server', async () => {
    const result = await service.add(vendorId, { id: actorId, roles: [] } as any, { userId: targetId, role: 'MANAGER' } as any);

    expect(authorization.requireMutationVendor).toHaveBeenCalledOnce();
    expect(tx.vendorMembership.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { vendorId, userId: targetId, createdByUserId: actorId, role: 'MANAGER', status: 'ACTIVE' },
    }));
    expect(result.status).toBe('ACTIVE');
  });

  it('restricts MANAGER additions to STAFF', async () => {
    actorRole = 'MANAGER';
    const auth = { requireMutationVendor: vi.fn(async () => actorRole) };
    service = new VendorMembershipsService(prisma, auth as any);

    await expect(service.add(vendorId, { id: actorId, roles: [] } as any, { userId: targetId, role: 'OWNER' } as any))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.user.findUnique).not.toHaveBeenCalled();
  });

  it('rejects ineligible users without creating a membership', async () => {
    targetEmailVerifiedAt = null;

    await expect(service.add(vendorId, { id: actorId, roles: [] } as any, { userId: targetId, role: 'STAFF' } as any))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(tx.vendorMembership.create).not.toHaveBeenCalled();
  });

  it('maps a concurrent duplicate membership insert to conflict', async () => {
    tx.vendorMembership.create.mockRejectedValue({ code: 'P2002', meta: { target: ['vendorId', 'userId'] } });

    await expect(service.add(vendorId, { id: actorId, roles: [] } as any, { userId: targetId, role: 'STAFF' } as any))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('reactivates the existing row by changing only status and checks target eligibility', async () => {
    const result = await service.reactivate(vendorId, membershipId, { id: actorId, roles: [] } as any, {} as any);

    expect(tx.vendorMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: membershipId, vendorId },
    }));
    expect(tx.vendorMembership.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: membershipId },
      data: { status: 'ACTIVE' },
    }));
    expect(result.id).toBe(membershipId);
  });

  it('requires explicit OWNER restoration for a removed OWNER', async () => {
    targetRole = 'OWNER';
    updated = { ...updated, role: 'OWNER' };
    tx.vendorMembership.update.mockResolvedValue(updated);

    await expect(service.reactivate(vendorId, membershipId, { id: actorId, roles: [] } as any, {} as any))
      .rejects.toBeInstanceOf(ConflictException);
    expect(tx.vendorMembership.update).not.toHaveBeenCalled();

    const result = await service.reactivate(vendorId, membershipId, { id: actorId, roles: [] } as any, { confirmOwnerRestore: true } as any);
    expect(result.role).toBe('OWNER');
  });

  it('does not allow a MANAGER to reactivate a non-STAFF membership', async () => {
    actorRole = 'MANAGER';
    targetRole = 'MANAGER';
    const auth = { requireMutationVendor: vi.fn(async () => actorRole) };
    service = new VendorMembershipsService(prisma, auth as any);

    await expect(service.reactivate(vendorId, membershipId, { id: actorId, roles: [] } as any, {} as any))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.vendorMembership.update).not.toHaveBeenCalled();
  });

  it('allows OWNER role changes only for another active member and rejects no-op or self changes', async () => {
    targetStatus = 'ACTIVE';
    const result = await service.changeRole(vendorId, membershipId, { id: actorId, roles: [] } as any, { role: 'MANAGER' } as any);
    expect(tx.vendorMembership.update).toHaveBeenCalledWith(expect.objectContaining({ data: { role: 'MANAGER' } }));
    expect(result.status).toBe('ACTIVE');

    await expect(service.changeRole(vendorId, membershipId, { id: actorId, roles: [] } as any, { role: 'STAFF' } as any))
      .rejects.toBeInstanceOf(ConflictException);
    targetMembershipUserId = actorId;
    await expect(service.changeRole(vendorId, membershipId, { id: actorId, roles: [] } as any, { role: 'OWNER' } as any))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies MANAGER role changes and OWNER or self suspension', async () => {
    actorRole = 'MANAGER';
    const auth = { requireMutationVendor: vi.fn(async () => actorRole) };
    service = new VendorMembershipsService(prisma, auth as any);
    targetStatus = 'ACTIVE';
    await expect(service.changeRole(vendorId, membershipId, { id: actorId, roles: [] } as any, { role: 'MANAGER' } as any))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.suspend(vendorId, membershipId, { id: targetId, roles: [] } as any))
      .rejects.toBeInstanceOf(ForbiddenException);

    actorRole = 'OWNER';
    targetRole = 'OWNER';
    await expect(service.suspend(vendorId, membershipId, { id: actorId, roles: [] } as any))
      .resolves.toMatchObject({ status: 'SUSPENDED' });
  });

  it('allows self-removal for every active Vendor role and leaves invariant failures as conflicts', async () => {
    targetStatus = 'ACTIVE';
    targetMembershipUserId = actorId;
    for (const role of ['OWNER', 'MANAGER', 'STAFF']) {
      actorRole = role;
      const auth = { requireMutationVendor: vi.fn(async () => actorRole) };
      service = new VendorMembershipsService(prisma, auth as any);
      await expect(service.remove(vendorId, membershipId, { id: actorId, roles: [] } as any))
        .resolves.toMatchObject({ status: 'REMOVED' });
    }

    tx.vendorMembership.update.mockRejectedValue({
      code: 'P2010', meta: { code: '23514', database_error: 'A Vendor must retain at least one active OWNER' },
    });
    await expect(service.remove(vendorId, membershipId, { id: actorId, roles: [] } as any))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('allows MANAGER to remove other STAFF but not another role', async () => {
    actorRole = 'MANAGER';
    targetRole = 'STAFF';
    targetStatus = 'ACTIVE';
    const auth = { requireMutationVendor: vi.fn(async () => actorRole) };
    service = new VendorMembershipsService(prisma, auth as any);
    await expect(service.remove(vendorId, membershipId, { id: actorId, roles: [] } as any))
      .resolves.toMatchObject({ status: 'REMOVED' });

    targetRole = 'MANAGER';
    await expect(service.remove(vendorId, membershipId, { id: actorId, roles: [] } as any))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('transfers ownership atomically and returns both updated memberships', async () => {
    targetMembershipUserId = actorId;
    tx.vendorMembership.findFirst.mockImplementation(async ({ where }: any) => ({
      id: where.id,
      userId: where.id === membershipId ? actorId : targetId,
      role: where.id === membershipId ? 'OWNER' : 'STAFF',
      status: 'ACTIVE',
    }));

    const result = await service.transferOwnership(
      vendorId,
      membershipId,
      { id: actorId, roles: [] } as any,
      { successorMembershipId, previousOwnerRole: 'MANAGER' } as any,
    );

    expect(tx.vendorMembership.update).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { id: successorMembershipId }, data: { role: 'OWNER' },
    }));
    expect(tx.vendorMembership.update).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: { id: membershipId }, data: { role: 'MANAGER' },
    }));
    expect(result.previousOwner.role).toBe('MANAGER');
    expect(result.successor.role).toBe('OWNER');
  });

  it('rejects self-transfer and a non-OWNER predecessor', async () => {
    targetMembershipUserId = actorId;
    tx.vendorMembership.findFirst.mockImplementation(async ({ where }: any) => ({
      id: where.id, userId: actorId, role: 'OWNER', status: 'ACTIVE',
    }));
    await expect(service.transferOwnership(vendorId, membershipId, { id: actorId, roles: [] } as any, {
      successorMembershipId: membershipId, previousOwnerRole: 'STAFF',
    } as any)).rejects.toBeInstanceOf(ConflictException);

    tx.vendorMembership.findFirst.mockImplementation(async ({ where }: any) => ({
      id: where.id, userId: where.id === membershipId ? actorId : targetId,
      role: where.id === membershipId ? 'STAFF' : 'STAFF', status: 'ACTIVE',
    }));
    await expect(service.transferOwnership(vendorId, membershipId, { id: actorId, roles: [] } as any, {
      successorMembershipId, previousOwnerRole: 'MANAGER',
    } as any)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.vendorMembership.update).not.toHaveBeenCalled();
  });
});
