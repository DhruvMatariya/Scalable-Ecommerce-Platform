import { UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../../lib/database/prisma.service.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

const activeRefreshRecord = () => ({
  id: 'old-token-id',
  sessionId: 'session-id',
  expiresAt: new Date(Date.now() + 86_400_000),
  consumedAt: null,
  revokedAt: null,
  session: {
    id: 'session-id',
    userId: 'user-id',
    expiresAt: new Date(Date.now() + 86_400_000),
    revokedAt: null,
    user: { status: 'ACTIVE' },
  },
});

function createService(tx: object, tokensOverride: object = {}) {
  const prisma = {
    $transaction: vi.fn((callback: (transaction: never) => unknown) => callback(tx as never)),
    session: { create: vi.fn(), findMany: vi.fn() },
  };
  const tokens = {
    hashOpaqueToken: vi.fn((token: string) => `hash:${token}`),
    createOpaqueToken: vi.fn(() => 'next-refresh-token'),
    issueAccessToken: vi.fn().mockResolvedValue('new-access-token'),
    accessTokenTtlSeconds: 900,
    refreshTokenTtlDays: 30,
    ...tokensOverride,
  };
  return Test.createTestingModule({
    providers: [
      SessionService,
      { provide: PrismaService, useValue: prisma },
      { provide: TokenService, useValue: tokens },
    ],
  }).compile().then((module) => ({ module, service: module.get(SessionService), prisma, tokens }));
}

describe('SessionService', () => {
  it('persists only a refresh-token hash with the session', async () => {
    const tx = {
      $queryRaw: vi.fn(),
      session: { create: vi.fn().mockResolvedValue({ id: 'session-id' }) },
    };
    const prisma = {
      $transaction: vi.fn((callback: (transaction: typeof tx) => unknown) => callback(tx)),
    };
    const tokens = {
      createOpaqueToken: vi.fn(() => 'raw-refresh-token'),
      hashOpaqueToken: vi.fn(() => 'sha256-hash'),
      refreshTokenTtlDays: 30,
    };
    const module = await Test.createTestingModule({
      providers: [
        SessionService,
        { provide: PrismaService, useValue: prisma },
        { provide: TokenService, useValue: tokens },
      ],
    }).compile();

    const result = await module.get(SessionService).create('user-id', { userAgent: 'test' });
    const createData = tx.session.create.mock.calls[0][0].data;

    expect(result.refreshToken).toBe('raw-refresh-token');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(createData.tokens.create.tokenHash).toBe('sha256-hash');
    expect(JSON.stringify(createData)).not.toContain('raw-refresh-token');
    await module.close();
  });

  it('rotates a refresh token once using a conditional database update', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      refreshToken: {
        findUnique: vi.fn().mockResolvedValue(activeRefreshRecord()),
        create: vi.fn().mockResolvedValue({ id: 'new-token-id' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      session: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const { module, service, tokens } = await createService(tx);

    const result = await service.rotate('old-refresh-token');

    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'old-token-id',
        consumedAt: null,
        revokedAt: null,
        expiresAt: expect.objectContaining({ gt: expect.any(Date) }),
      }),
      data: expect.objectContaining({ consumedAt: expect.any(Date), replacedByTokenId: 'new-token-id' }),
    });
    expect(tokens.issueAccessToken).toHaveBeenCalledWith('user-id', 'session-id');
    expect(result).toMatchObject({ accessToken: 'new-access-token', refreshToken: 'next-refresh-token' });
    await module.close();
  });

  it('treats a lost conditional update as refresh-token reuse and revokes the session family', async () => {
    const rotateTx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      refreshToken: {
        findUnique: vi.fn()
          .mockResolvedValueOnce(activeRefreshRecord())
          .mockResolvedValueOnce(activeRefreshRecord())
          .mockResolvedValueOnce({ consumedAt: new Date() }),
        create: vi.fn().mockResolvedValue({ id: 'losing-replacement' }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      session: { updateMany: vi.fn() },
    };
    const revokeTx = {
      session: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
    };
    let transactionCount = 0;
    const prisma = {
      $transaction: vi.fn((callback: (transaction: never) => unknown) => {
        transactionCount++;
        return callback((transactionCount === 1 ? rotateTx : revokeTx) as never);
      }),
    };
    const tokens = {
      hashOpaqueToken: vi.fn((token: string) => `hash:${token}`),
      createOpaqueToken: vi.fn(() => 'next-refresh-token'),
      issueAccessToken: vi.fn(),
      accessTokenTtlSeconds: 900,
      refreshTokenTtlDays: 30,
    };
    const module = await Test.createTestingModule({
      providers: [
        SessionService,
        { provide: PrismaService, useValue: prisma },
        { provide: TokenService, useValue: tokens },
      ],
    }).compile();

    await expect(module.get(SessionService).rotate('old-refresh-token'))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(revokeTx.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'session-id' }) }),
    );
    expect(revokeTx.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sessionId: 'session-id', revokedAt: null } }),
    );
    expect(tokens.issueAccessToken).not.toHaveBeenCalled();
    await module.close();
  });

  it('rejects an expired or revoked token without rotating it', async () => {
    const expired = { ...activeRefreshRecord(), expiresAt: new Date(0) };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      refreshToken: {
        findUnique: vi.fn().mockResolvedValue(expired),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
      session: { updateMany: vi.fn() },
    };
    const { module, service } = await createService(tx);

    await expect(service.rotate('expired-refresh-token')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tx.refreshToken.create).not.toHaveBeenCalled();
    await module.close();
  });
});
