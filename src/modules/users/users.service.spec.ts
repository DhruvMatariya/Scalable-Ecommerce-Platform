import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../lib/database/prisma.service.js';
import { UsersService } from './users.service.js';

describe('UsersService', () => {
  it('creates a pending user with only the CUSTOMER role and a hashed verification token in one transaction', async () => {
    const tx = {
      role: { findUnique: vi.fn().mockResolvedValue({ id: 'customer-role-id' }) },
      user: { create: vi.fn().mockResolvedValue({ id: 'user-id', email: 'user@example.com', status: 'PENDING_VERIFICATION' }) },
    };
    const prisma = { $transaction: vi.fn((callback: (transaction: typeof tx) => unknown) => callback(tx)) };
    const module = await Test.createTestingModule({
      providers: [UsersService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    await module.get(UsersService).createPendingCustomer({
      email: 'user@example.com',
      passwordHash: 'argon-hash',
      firstName: 'A',
      lastName: 'B',
      verificationTokenHash: 'token-hash',
      verificationExpiresAt: new Date(Date.now() + 60_000),
    });

    expect(tx.role.findUnique).toHaveBeenCalledWith({ where: { name: 'CUSTOMER' }, select: { id: true } });
    const createArgs = tx.user.create.mock.calls[0][0];
    expect(createArgs.data.roles.create).toEqual({ role: { connect: { id: 'customer-role-id' } } });
    expect(createArgs.data).not.toHaveProperty('role');
    expect(createArgs.data.emailVerificationTokens.create.tokenHash).toBe('token-hash');
    expect(createArgs.select).not.toHaveProperty('passwordHash');
    await module.close();
  });

  it('does not create a user if the CUSTOMER role has not been seeded', async () => {
    const tx = {
      role: { findUnique: vi.fn().mockResolvedValue(null) },
      user: { create: vi.fn() },
    };
    const prisma = { $transaction: vi.fn((callback: (transaction: typeof tx) => unknown) => callback(tx)) };
    const module = await Test.createTestingModule({
      providers: [UsersService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    await expect(module.get(UsersService).createPendingCustomer({
      email: 'user@example.com', passwordHash: 'hash', firstName: 'A', lastName: 'B',
      verificationTokenHash: 'token-hash', verificationExpiresAt: new Date(),
    })).resolves.toBeNull();
    expect(tx.user.create).not.toHaveBeenCalled();
    await module.close();
  });

  it('loads active session users with current roles and permission codes only', async () => {
    const prisma = {
      session: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'session-id',
          user: {
            id: 'user-id', email: 'user@example.com', firstName: 'A', lastName: 'B', status: 'ACTIVE', emailVerifiedAt: new Date(),
            roles: [
              { role: { name: 'CUSTOMER', permissions: [{ permission: { code: 'profile:read' } }] } },
              { role: { name: 'SELLER', permissions: [{ permission: { code: 'product:create' } }, { permission: { code: 'profile:read' } }] } },
            ],
          },
        }),
      },
    };
    const module = await Test.createTestingModule({
      providers: [UsersService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    const user = await module.get(UsersService).findAuthenticatedUser('user-id', 'session-id');
    expect(user).toEqual({
      id: 'user-id', sessionId: 'session-id', email: 'user@example.com', firstName: 'A', lastName: 'B',
      roles: ['CUSTOMER', 'SELLER'], permissions: ['profile:read', 'product:create'],
    });
    expect(user).not.toHaveProperty('passwordHash');
    await module.close();
  });

  it('rejects an inactive account or missing session', async () => {
    const prisma = { session: { findFirst: vi.fn().mockResolvedValue(null) } };
    const module = await Test.createTestingModule({
      providers: [UsersService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    await expect(module.get(UsersService).findAuthenticatedUser('user-id', 'session-id')).resolves.toBeNull();
    expect(prisma.session.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'user-id', id: 'session-id', revokedAt: null }),
    }));
    await module.close();
  });
});
