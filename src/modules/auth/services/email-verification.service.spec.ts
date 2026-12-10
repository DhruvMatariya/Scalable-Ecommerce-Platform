import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../../lib/database/prisma.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { TokenService } from './token.service.js';

function setup(record: object | null, consumeCount = 1, activatedCount = 1) {
  const tx = {
    emailVerificationToken: {
      findUnique: vi.fn().mockResolvedValue(record),
      updateMany: vi.fn().mockResolvedValue({ count: consumeCount }),
    },
    user: { updateMany: vi.fn().mockResolvedValue({ count: activatedCount }) },
  };
  const prisma = { $transaction: vi.fn((callback: (tx: typeof tx) => unknown) => callback(tx)) };
  const tokens = { hashOpaqueToken: vi.fn(() => 'hashed-token') };
  return { tx, prisma, tokens };
}

describe('EmailVerificationService', () => {
  it('consumes a valid token and activates the pending user in the same transaction', async () => {
    const record = {
      id: 'token-id',
      userId: 'user-id',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const { tx, prisma, tokens } = setup(record);
    const module = await Test.createTestingModule({
      providers: [
        EmailVerificationService,
        { provide: PrismaService, useValue: prisma },
        { provide: TokenService, useValue: tokens },
      ],
    }).compile();

    await expect(module.get(EmailVerificationService).verify('raw-token')).resolves.toBeUndefined();
    expect(tokens.hashOpaqueToken).toHaveBeenCalledWith('raw-token');
    expect(tx.emailVerificationToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ consumedAt: null }) }),
    );
    expect(tx.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-id', status: 'PENDING_VERIFICATION' },
        data: expect.objectContaining({ status: 'ACTIVE' }),
      }),
    );
    await module.close();
  });

  it.each([
    ['unknown', null, 1, 1],
    ['expired', { id: 't', userId: 'u', consumedAt: null, expiresAt: new Date(0) }, 1, 1],
    ['reused', { id: 't', userId: 'u', consumedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }, 1, 1],
    ['raced', { id: 't', userId: 'u', consumedAt: null, expiresAt: new Date(Date.now() + 60_000) }, 0, 1],
    ['user no longer pending', { id: 't', userId: 'u', consumedAt: null, expiresAt: new Date(Date.now() + 60_000) }, 1, 0],
  ])('rejects %s verification atomically', async (_case, record, consumeCount, activatedCount) => {
    const { tx, prisma, tokens } = setup(record, consumeCount, activatedCount);
    const module = await Test.createTestingModule({
      providers: [
        EmailVerificationService,
        { provide: PrismaService, useValue: prisma },
        { provide: TokenService, useValue: tokens },
      ],
    }).compile();

    await expect(module.get(EmailVerificationService).verify('raw-token')).rejects.toBeInstanceOf(BadRequestException);
    if (!record || (record as { expiresAt: Date }).expiresAt <= new Date() || (record as { consumedAt: Date | null }).consumedAt) {
      expect(tx.emailVerificationToken.updateMany).not.toHaveBeenCalled();
    }
    await module.close();
  });
});
