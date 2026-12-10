import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';
import { positiveInteger } from '../auth.config.js';
import type { AccessTokenClaims } from '../auth.types.js';

@Injectable()
export class TokenService {
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlDays: number;
  readonly emailVerificationTtlMinutes: number;

  constructor(
    private readonly jwt: JwtService,
    config: ConfigService,
  ) {
    this.accessTokenTtlSeconds = positiveInteger(config, 'JWT_ACCESS_TTL_SECONDS', 900);
    this.refreshTokenTtlDays = positiveInteger(config, 'REFRESH_TOKEN_TTL_DAYS', 30);
    this.emailVerificationTtlMinutes = positiveInteger(
      config,
      'EMAIL_VERIFICATION_TTL_MINUTES',
      60,
    );
  }

  issueAccessToken(userId: string, sessionId: string): Promise<string> {
    const claims: AccessTokenClaims = { sub: userId, sid: sessionId };
    return this.jwt.signAsync(claims);
  }

  createOpaqueToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashOpaqueToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }
}
