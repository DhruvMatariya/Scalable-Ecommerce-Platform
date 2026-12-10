import { Global, Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../lib/database/prisma.service.js';
import { ARCJET_CLIENT } from '../../common/security/arcjet/arcjet.constants.js';
import { ArcjetModule } from '../../common/security/arcjet/arcjet.module.js';
import { AuthModule } from './auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { HealthModule } from '../health/health.module.js';

function createMemoryPrisma() {
  const state: {
    user: null | { id: string; email: string; passwordHash: string; firstName: string; lastName: string; status: string; emailVerifiedAt: Date | null };
    verification: null | { id: string; userId: string; tokenHash: string; expiresAt: Date; consumedAt: Date | null };
    sessions: Map<string, { id: string; userId: string; expiresAt: Date; revokedAt: Date | null; lastUsedAt: Date; createdAt: Date; userAgent: string | null; ipAddress: string | null }>;
    refreshTokens: Map<string, { id: string; sessionId: string; tokenHash: string; expiresAt: Date; consumedAt: Date | null; revokedAt: Date | null; replacedByTokenId: string | null }>;
    nextId: number;
  } = {
    user: null,
    verification: null,
    sessions: new Map(),
    refreshTokens: new Map(),
    nextId: 0,
  };
  const id = (prefix: string) => `${prefix}-${++state.nextId}`;

  const prisma: any = {};
  const tx: any = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    role: { findUnique: vi.fn().mockResolvedValue({ id: 'customer-role-id' }) },
    user: {
      create: vi.fn(async ({ data }: any) => {
        if (state.user) throw { code: 'P2002' };
        state.user = {
          id: id('user'), email: data.email, passwordHash: data.passwordHash,
          firstName: data.firstName, lastName: data.lastName, status: 'PENDING_VERIFICATION', emailVerifiedAt: null,
        };
        state.verification = {
          id: id('verification'), userId: state.user.id,
          tokenHash: data.emailVerificationTokens.create.tokenHash,
          expiresAt: data.emailVerificationTokens.create.expiresAt, consumedAt: null,
        };
        return { id: state.user.id, email: state.user.email, firstName: state.user.firstName, lastName: state.user.lastName, status: state.user.status };
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (state.user?.id === where.id && state.user.status === where.status) {
          state.user.status = data.status;
          state.user.emailVerifiedAt = data.emailVerifiedAt;
          return { count: 1 };
        }
        return { count: 0 };
      }),
    },
    emailVerificationToken: {
      findUnique: vi.fn(async ({ where }: any) => state.verification?.tokenHash === where.tokenHash ? { ...state.verification } : null),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (state.verification?.id === where.id && state.verification.consumedAt === null && state.verification.expiresAt > where.expiresAt.gt) {
          state.verification.consumedAt = data.consumedAt;
          return { count: 1 };
        }
        return { count: 0 };
      }),
    },
    session: {
      create: vi.fn(async ({ data }: any) => {
        const sessionId = id('session');
        const now = new Date();
        state.sessions.set(sessionId, {
          id: sessionId, userId: data.userId, expiresAt: data.expiresAt, revokedAt: null,
          lastUsedAt: now, createdAt: now, userAgent: data.userAgent ?? null, ipAddress: data.ipAddress ?? null,
        });
        const tokenId = id('refresh');
        state.refreshTokens.set(data.tokens.create.tokenHash, {
          id: tokenId, sessionId, tokenHash: data.tokens.create.tokenHash,
          expiresAt: data.tokens.create.expiresAt, consumedAt: null, revokedAt: null, replacedByTokenId: null,
        });
        return { id: sessionId };
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        const session = state.sessions.get(where.id);
        if (!session || session.userId !== where.userId || session.revokedAt || session.expiresAt <= where.expiresAt.gt || state.user?.status !== 'ACTIVE') return null;
        return {
          id: session.id,
          user: {
            id: state.user.id, email: state.user.email, firstName: state.user.firstName,
            lastName: state.user.lastName, status: state.user.status, emailVerifiedAt: state.user.emailVerifiedAt,
            roles: [{ role: { name: 'CUSTOMER', permissions: [{ permission: { code: 'profile:read' } }] } }],
          },
        };
      }),
      findMany: vi.fn(async ({ where }: any) => [...state.sessions.values()]
        .filter((session) => session.userId === where.userId && !session.revokedAt && (!where.expiresAt?.gt || session.expiresAt > where.expiresAt.gt))
        .map(({ id, userAgent, ipAddress, expiresAt, lastUsedAt, createdAt }) => ({ id, userAgent, ipAddress, expiresAt, lastUsedAt, createdAt }))),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const matches = [...state.sessions.values()].filter((session) => {
          const ids = where.id?.in ?? [where.id];
          return ids.includes(session.id) && (!where.userId || where.userId === session.userId) && (!where.revokedAt || session.revokedAt === where.revokedAt);
        });
        for (const session of matches) {
          if (data.revokedAt) session.revokedAt = data.revokedAt;
          if (data.lastUsedAt) session.lastUsedAt = data.lastUsedAt;
        }
        return { count: matches.length };
      }),
    },
    refreshToken: {
      findUnique: vi.fn(async ({ where }: any) => {
        const byHash = state.refreshTokens.get(where.tokenHash);
        const record = byHash ?? [...state.refreshTokens.values()].find((token) => token.id === where.id);
        if (!record) return null;
        const session = state.sessions.get(record.sessionId);
        return {
          ...record,
          session: session && {
            id: session.id, userId: session.userId, expiresAt: session.expiresAt,
            revokedAt: session.revokedAt, user: { status: state.user?.status },
          },
        };
      }),
      create: vi.fn(async ({ data }: any) => {
        const tokenId = id('refresh');
        state.refreshTokens.set(data.tokenHash, {
          id: tokenId, sessionId: data.sessionId, tokenHash: data.tokenHash,
          expiresAt: data.expiresAt, consumedAt: null, revokedAt: null, replacedByTokenId: null,
        });
        return { id: tokenId };
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const token of state.refreshTokens.values()) {
          const matches = where.id ? token.id === where.id : token.sessionId === where.sessionId;
          if (!matches || (where.consumedAt === null && token.consumedAt !== null) || (where.revokedAt === null && token.revokedAt !== null)) continue;
          if (data.consumedAt) token.consumedAt = data.consumedAt;
          if (data.revokedAt) token.revokedAt = data.revokedAt;
          if (data.replacedByTokenId) token.replacedByTokenId = data.replacedByTokenId;
          count++;
        }
        return { count };
      }),
    },
  };
  Object.assign(prisma, tx, {
    $transaction: vi.fn((callback: (transaction: any) => unknown) => callback(tx)),
    user: {
      ...tx.user,
      findUnique: vi.fn(async ({ where }: any) => state.user?.email === where.email ? { ...state.user } : null),
    },
  });
  return { prisma, state };
}

const memory = createMemoryPrisma();

@Global()
@Module({
  providers: [{ provide: PrismaService, useValue: memory.prisma }],
  exports: [PrismaService],
})
class MemoryPrismaModule {}

describe('Auth routes with the real Passport/JWT and mocked persistence', () => {
  let app: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('registers, verifies, logs in, rotates, returns current sessions, then revokes on logout', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'invalid@example.com', password: 'weak', firstName: 'A', lastName: 'B' })
      .expect(400);

    const registration = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: '  USER@example.com ', password: 'StrongPassword123!', firstName: 'Jane', lastName: 'Doe' })
      .expect(201);

    expect(registration.body).toMatchObject({ email: 'user@example.com', status: 'PENDING_VERIFICATION' });
    const verificationToken = new URL(registration.body.verificationLink).searchParams.get('token');
    expect(verificationToken).toBeTruthy();

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: verificationToken })
      .expect(200, { status: 'verified' });

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'USER@example.com', password: 'StrongPassword123!' })
      .expect(200);
    expect(login.body).toMatchObject({ tokenType: 'Bearer', accessTokenExpiresIn: 900 });
    expect(login.body).not.toHaveProperty('passwordHash');

    await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.value')
      .expect(401);
    const profile = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
    expect(profile.body).toMatchObject({ email: 'user@example.com', roles: ['CUSTOMER'], permissions: ['profile:read'] });
    expect(profile.body).not.toHaveProperty('passwordHash');

    const sessions = await request(app.getHttpServer())
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
    expect(sessions.body).toHaveLength(1);
    expect(JSON.stringify(sessions.body)).not.toContain('tokenHash');

    const refreshed = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(200);
    expect(refreshed.body.refreshToken).not.toBe(login.body.refreshToken);

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${refreshed.body.accessToken}`)
      .expect(204);
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${refreshed.body.accessToken}`)
      .expect(401);
  });

  it('rejects privileged registration fields and duplicate emails', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'admin@example.com', password: 'StrongPassword123!', firstName: 'A', lastName: 'B', role: 'ADMIN' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'user@example.com', password: 'StrongPassword123!', firstName: 'Jane', lastName: 'Doe' })
      .expect(409);
  });

  it('supports logout-all and leaves the health endpoint public', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'user@example.com', password: 'StrongPassword123!' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(204);
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(401);
    await request(app.getHttpServer()).get('/api/v1/health').expect(200);
  });

  it('detects refresh-token reuse and revokes the whole session family', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'user@example.com', password: 'StrongPassword123!' })
      .expect(200);
    const firstRotation = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: firstRotation.body.refreshToken })
      .expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${firstRotation.body.accessToken}`)
      .expect(401);
  });
});

async function createTestApp() {
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [() => ({
          JWT_SECRET: 'test-only-jwt-secret-with-at-least-32-bytes',
          JWT_ACCESS_TTL_SECONDS: '900',
          NODE_ENV: 'development',
          APP_PUBLIC_URL: 'http://localhost:3000',
        })],
      }),
      MemoryPrismaModule,
      ArcjetModule,
      AuthModule,
      AuthorizationModule,
      HealthModule,
    ],
  })
    .overrideProvider(ARCJET_CLIENT)
    .useValue(null)
    .compile();

  const app = module.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));
  await app.init();
  return app;
}
