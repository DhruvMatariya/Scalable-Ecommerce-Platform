import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { TokenService } from './token.service.js';

describe('TokenService', () => {
  it('issues only subject and session claims and creates high-entropy opaque tokens', async () => {
    const jwt = { signAsync: vi.fn().mockResolvedValue('signed-jwt') };
    const config = { get: vi.fn((key: string) => ({ JWT_ACCESS_TTL_SECONDS: '600', REFRESH_TOKEN_TTL_DAYS: '14' }[key])) };
    const module = await Test.createTestingModule({
      providers: [
        TokenService,
        { provide: JwtService, useValue: jwt },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();

    const tokens = module.get(TokenService);
    await expect(tokens.issueAccessToken('user-id', 'session-id')).resolves.toBe('signed-jwt');
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: 'user-id', sid: 'session-id' });
    expect(tokens.accessTokenTtlSeconds).toBe(600);
    expect(tokens.refreshTokenTtlDays).toBe(14);
    const raw = tokens.createOpaqueToken();
    expect(raw).toHaveLength(43);
    expect(tokens.hashOpaqueToken(raw)).toHaveLength(64);
    expect(tokens.hashOpaqueToken(raw)).not.toBe(raw);
    await module.close();
  });
});
