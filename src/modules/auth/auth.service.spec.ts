import { ConflictException, ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EMAIL_DELIVERY } from './auth.constants.js';
import { AuthService } from './auth.service.js';
import { EmailVerificationService } from './services/email-verification.service.js';
import { PasswordService } from './services/password.service.js';
import { SessionService } from './services/session.service.js';
import { TokenService } from './services/token.service.js';
import { UsersService } from '../users/users.service.js';

describe('AuthService', () => {
  let auth: AuthService;
  let users: { createPendingCustomer: ReturnType<typeof vi.fn>; findCredentialsByEmail: ReturnType<typeof vi.fn> };
  let passwords: { hash: ReturnType<typeof vi.fn>; verify: ReturnType<typeof vi.fn> };
  let tokens: { createOpaqueToken: ReturnType<typeof vi.fn>; hashOpaqueToken: ReturnType<typeof vi.fn>; issueAccessToken: ReturnType<typeof vi.fn>; accessTokenTtlSeconds: number };
  let sessions: { create: ReturnType<typeof vi.fn>; rotate: ReturnType<typeof vi.fn>; revokeCurrent: ReturnType<typeof vi.fn>; revokeAll: ReturnType<typeof vi.fn>; listActive: ReturnType<typeof vi.fn> };
  let verification: { createToken: ReturnType<typeof vi.fn>; verify: ReturnType<typeof vi.fn> };
  let emailDelivery: { configured: boolean; sendVerificationLink: ReturnType<typeof vi.fn>; getDevelopmentLink: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    users = {
      createPendingCustomer: vi.fn().mockResolvedValue({ id: 'user-id', email: 'user@example.com', firstName: 'Jo', lastName: 'Doe', status: 'PENDING_VERIFICATION' }),
      findCredentialsByEmail: vi.fn(),
    };
    passwords = { hash: vi.fn().mockResolvedValue('argon-hash'), verify: vi.fn() };
    tokens = {
      createOpaqueToken: vi.fn().mockReturnValue('verification-token'),
      hashOpaqueToken: vi.fn().mockReturnValue('sha256-hash'),
      issueAccessToken: vi.fn().mockResolvedValue('access-token'),
      accessTokenTtlSeconds: 900,
    };
    sessions = {
      create: vi.fn().mockResolvedValue({ sessionId: 'session-id', refreshToken: 'refresh-token', refreshTokenExpiresAt: new Date('2030-01-01') }),
      rotate: vi.fn(), revokeCurrent: vi.fn(), revokeAll: vi.fn(), listActive: vi.fn(),
    };
    verification = {
      createToken: vi.fn().mockResolvedValue({ token: 'verification-token', tokenHash: 'hashed-token', expiresAt: new Date(Date.now() + 60_000) }),
      verify: vi.fn(),
    };
    emailDelivery = {
      configured: true,
      sendVerificationLink: vi.fn().mockResolvedValue(undefined),
      getDevelopmentLink: vi.fn().mockReturnValue('http://localhost:3000/verify-email?token=dev-token'),
    };
    const config = { get: vi.fn((name: string) => name === 'NODE_ENV' ? 'development' : undefined) };
    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsersService, useValue: users },
        { provide: PasswordService, useValue: passwords },
        { provide: TokenService, useValue: tokens },
        { provide: SessionService, useValue: sessions },
        { provide: EmailVerificationService, useValue: verification },
        { provide: ConfigService, useValue: config },
        { provide: EMAIL_DELIVERY, useValue: emailDelivery },
      ],
    }).compile();
    auth = module.get(AuthService);
  });

  it('normalizes registration email, hashes the password, and returns a dev-only verification link', async () => {
    const result = await auth.register({
      email: '  USER@Example.COM ',
      password: 'StrongPassword123!',
      firstName: ' John ',
      lastName: ' Doe ',
    });

    expect(passwords.hash).toHaveBeenCalledWith('StrongPassword123!');
    expect(users.createPendingCustomer).toHaveBeenCalledWith(expect.objectContaining({
      email: 'user@example.com',
      passwordHash: 'argon-hash',
      firstName: 'John',
      lastName: 'Doe',
      verificationTokenHash: 'hashed-token',
    }));
    expect(emailDelivery.sendVerificationLink).toHaveBeenCalledWith(
      'user@example.com',
      expect.stringContaining('verification-token'),
    );
    expect(result).toMatchObject({ status: 'PENDING_VERIFICATION', verificationLink: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain('argon-hash');
  });

  it('maps the database unique violation to a safe conflict', async () => {
    users.createPendingCustomer.mockRejectedValue({ code: 'P2002' });

    await expect(auth.register({ email: 'user@example.com', password: 'StrongPassword123!', firstName: 'A', lastName: 'B' }))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('does not create an account when production email delivery is unavailable', async () => {
    emailDelivery.configured = false;

    await expect(auth.register({ email: 'user@example.com', password: 'StrongPassword123!', firstName: 'A', lastName: 'B' }))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(users.createPendingCustomer).not.toHaveBeenCalled();
    expect(passwords.hash).not.toHaveBeenCalled();
  });

  it('uses a generic error for unknown accounts and wrong passwords', async () => {
    users.findCredentialsByEmail.mockResolvedValue(null);
    passwords.verify.mockResolvedValue(false);

    await expect(auth.login({ email: 'unknown@example.com', password: 'WrongPassword123!' }, {}))
      .rejects.toMatchObject({ constructor: UnauthorizedException, message: 'Invalid email or password' });
    expect(passwords.verify).toHaveBeenCalledWith('WrongPassword123!', undefined);
  });

  it('rejects pending and suspended users after verifying credentials', async () => {
    passwords.verify.mockResolvedValue(true);
    users.findCredentialsByEmail.mockResolvedValue({ id: 'user-id', passwordHash: 'hash', status: 'PENDING_VERIFICATION', emailVerifiedAt: null });
    await expect(auth.login({ email: 'user@example.com', password: 'StrongPassword123!' }, {}))
      .rejects.toBeInstanceOf(ForbiddenException);

    users.findCredentialsByEmail.mockResolvedValue({ id: 'user-id', passwordHash: 'hash', status: 'SUSPENDED', emailVerifiedAt: new Date() });
    await expect(auth.login({ email: 'user@example.com', password: 'StrongPassword123!' }, {}))
      .rejects.toBeInstanceOf(UnauthorizedException);

    users.findCredentialsByEmail.mockResolvedValue({
      id: 'user-id', passwordHash: 'hash', status: 'ACTIVE', emailVerifiedAt: null,
    });
    await expect(auth.login({ email: 'user@example.com', password: 'StrongPassword123!' }, {}))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('creates a database session and issues a minimal access token for an active user', async () => {
    passwords.verify.mockResolvedValue(true);
    users.findCredentialsByEmail.mockResolvedValue({ id: 'user-id', passwordHash: 'hash', status: 'ACTIVE', emailVerifiedAt: new Date() });

    const result = await auth.login({ email: 'user@example.com', password: 'StrongPassword123!' }, { userAgent: 'test-client' });

    expect(sessions.create).toHaveBeenCalledWith('user-id', { userAgent: 'test-client' });
    expect(tokens.issueAccessToken).toHaveBeenCalledWith('user-id', 'session-id');
    expect(result).toMatchObject({ accessToken: 'access-token', refreshToken: 'refresh-token', tokenType: 'Bearer' });
  });
});
