import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { UsersService } from '../../users/users.service.js';
import { JwtStrategy } from './jwt.strategy.js';

describe('JwtStrategy', () => {
  it('requires an active user with a live database session and returns fresh access data', async () => {
    const current = { id: 'user-id', sessionId: 'session-id', roles: ['CUSTOMER'], permissions: ['profile:read'] };
    const users = { findAuthenticatedUser: vi.fn().mockResolvedValue(current) };
    const config = { getOrThrow: vi.fn(() => 'a-test-secret-of-at-least-32-bytes-long') };
    const module = await Test.createTestingModule({
      providers: [
        JwtStrategy,
        { provide: UsersService, useValue: users },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();

    await expect(module.get(JwtStrategy).validate({ sub: 'user-id', sid: 'session-id' }))
      .resolves.toBe(current);
    expect(users.findAuthenticatedUser).toHaveBeenCalledWith('user-id', 'session-id');
    await module.close();
  });

  it('rejects malformed claims and revoked, expired, deleted, or inactive session users', async () => {
    const users = { findAuthenticatedUser: vi.fn().mockResolvedValue(null) };
    const config = { getOrThrow: vi.fn(() => 'a-test-secret-of-at-least-32-bytes-long') };
    const module = await Test.createTestingModule({
      providers: [
        JwtStrategy,
        { provide: UsersService, useValue: users },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    const strategy = module.get(JwtStrategy);

    await expect(strategy.validate({ sub: '', sid: 'session-id' })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(strategy.validate({ sub: 'user-id', sid: 'revoked-session' })).rejects.toBeInstanceOf(UnauthorizedException);
    await module.close();
  });
});
