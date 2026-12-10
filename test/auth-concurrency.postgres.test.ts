import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { UnauthorizedException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/lib/database/prisma.service.js';
import { SessionService } from '../src/modules/auth/services/session.service.js';
import { TokenService } from '../src/modules/auth/services/token.service.js';

const TEST_DATABASE_MARKER = 'commercescale-auth-concurrency-test-20261210';
const APP_NAME = 'commercescale-auth-concurrency-test';
const databaseUrl = process.env.AUTH_CONCURRENCY_TEST_DATABASE_URL;

if (!databaseUrl) {
  throw new Error('Run this suite through npm run test:auth-postgres with a disposable test database URL.');
}

const clientUrl = new URL(databaseUrl);
clientUrl.searchParams.set('application_name', APP_NAME);
const connectionString = clientUrl.toString();
const observerUrl = new URL(databaseUrl);
observerUrl.searchParams.set('application_name', 'auth-test-observer');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const observer = new Pool({ connectionString: observerUrl.toString(), max: 2 });
const createdUserIds: string[] = [];

const tokenProvider = {
  accessTokenTtlSeconds: 900,
  refreshTokenTtlDays: 30,
  hashOpaqueToken: (token: string) => createHash('sha256').update(token).digest('hex'),
  createOpaqueToken: () => randomBytes(32).toString('base64url'),
  issueAccessToken: async () => 'integration-test-access-token',
};

let testingModule: TestingModule;
let sessions: SessionService;

async function createUser() {
  const id = randomUUID();
  createdUserIds.push(id);
  return prisma.user.create({
    data: {
      id,
      email: `${id}@auth-concurrency.test`,
      passwordHash: 'not-used-by-this-suite',
      firstName: 'Concurrency',
      lastName: 'Test',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    },
    select: { id: true },
  });
}

async function waitForBlockedQuery(fragment: string, count = 1) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const result = await observer.query(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity
       WHERE application_name = $1
         AND wait_event_type = 'Lock'
         AND query ILIKE $2`,
      [APP_NAME, `%${fragment}%`],
    );
    if (result.rows[0]?.count >= count) return;
    await delay(20);
  }
  throw new Error(`Timed out waiting for ${count} blocked PostgreSQL query(ies) containing ${fragment}.`);
}

describe('PostgreSQL auth concurrency', () => {
  beforeAll(async () => {
    await prisma.$connect();
    const markers = await prisma.$queryRaw<Array<{ marker: string }>>`
      SELECT "marker" FROM "CommerceScaleAuthConcurrencyTest"
    `;
    if (markers.length !== 1 || markers[0]?.marker !== TEST_DATABASE_MARKER) {
      throw new Error('Refusing to run auth concurrency tests outside the dedicated disposable database.');
    }

    testingModule = await Test.createTestingModule({
      providers: [
        SessionService,
        { provide: PrismaService, useValue: prisma },
        { provide: TokenService, useValue: tokenProvider },
      ],
    }).compile();
    sessions = testingModule.get(SessionService);
  });

  afterEach(async () => {
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
      createdUserIds.length = 0;
    }
  });

  afterAll(async () => {
    await testingModule?.close();
    await observer.end();
    await prisma.$disconnect();
  });

  it('serializes two refreshes and rejects reuse without creating a duplicate successor', async () => {
    const user = await createUser();
    const original = await sessions.create(user.id, {});
    const blocker = await observer.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT "id" FROM "User" WHERE "id" = $1 FOR UPDATE`, [user.id]);

    let rotations: PromiseSettledResult<Awaited<ReturnType<SessionService['rotate']>>>[];
    try {
      const pending = Promise.allSettled([
        sessions.rotate(original.refreshToken),
        sessions.rotate(original.refreshToken),
      ]);
      await waitForBlockedQuery('SELECT%User%FOR UPDATE', 2);
      await blocker.query('COMMIT');
      rotations = await pending;
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }

    expect(rotations.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(rotations.filter(({ status }) => status === 'rejected')).toHaveLength(1);

    const family = await prisma.refreshToken.findMany({
      where: { sessionId: original.sessionId },
      select: { id: true, consumedAt: true, revokedAt: true, replacedByTokenId: true },
    });
    expect(family).toHaveLength(2);
    const consumed = family.filter((token) => token.consumedAt !== null);
    expect(consumed).toHaveLength(1);
    expect(consumed[0].replacedByTokenId).toBe(family.find((token) => token.id !== consumed[0].id)?.id);
    expect(family.every((token) => token.revokedAt !== null)).toBe(true);

    const session = await prisma.session.findUnique({
      where: { id: original.sessionId },
      select: { revokedAt: true },
    });
    expect(session?.revokedAt).not.toBeNull();
  });

  it('revokes every session-family token when an already rotated token is replayed', async () => {
    const user = await createUser();
    const original = await sessions.create(user.id, {});
    const firstRotation = await sessions.rotate(original.refreshToken);

    await expect(sessions.rotate(original.refreshToken)).rejects.toBeInstanceOf(UnauthorizedException);

    const session = await prisma.session.findUnique({
      where: { id: original.sessionId },
      select: { revokedAt: true },
    });
    const family = await prisma.refreshToken.findMany({
      where: { sessionId: original.sessionId },
      select: { tokenHash: true, revokedAt: true },
    });
    expect(session?.revokedAt).not.toBeNull();
    expect(family).toHaveLength(2);
    expect(family.every((token) => token.revokedAt !== null)).toBe(true);
    expect(family.some((token) => token.tokenHash === tokenProvider.hashOpaqueToken(firstRotation.refreshToken))).toBe(true);
  });

  it('orders logout-all before a concurrent session creation using the user-row lock', async () => {
    const user = await createUser();
    const existing = await sessions.create(user.id, {});
    const blocker = await observer.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT "id" FROM "Session" WHERE "id" = $1 FOR UPDATE`, [existing.sessionId]);

    let revoke: Promise<void>;
    let creation: ReturnType<SessionService['create']>;
    try {
      revoke = sessions.revokeAll(user.id);
      await waitForBlockedQuery('UPDATE%Session');

      let creationSettled = false;
      creation = sessions.create(user.id, { userAgent: 'concurrent-login-test' });
      void creation.then(
        () => { creationSettled = true; },
        () => { creationSettled = true; },
      );
      await waitForBlockedQuery('SELECT%User%FOR UPDATE');
      expect(creationSettled).toBe(false);

      await blocker.query('COMMIT');
      await revoke;
      const newSession = await creation;

      const [oldRow, newRow] = await Promise.all([
        prisma.session.findUnique({ where: { id: existing.sessionId }, select: { revokedAt: true } }),
        prisma.session.findUnique({ where: { id: newSession.sessionId }, select: { revokedAt: true } }),
      ]);
      expect(oldRow?.revokedAt).not.toBeNull();
      expect(newRow?.revokedAt).toBeNull();
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
  });

  it('when rotation acquires the user lock first, logout-all revokes its committed successor', async () => {
    const user = await createUser();
    const original = await sessions.create(user.id, {});
    const blocker = await observer.connect();
    await blocker.query('BEGIN');
    await blocker.query(
      `SELECT "id" FROM "RefreshToken" WHERE "tokenHash" = $1 FOR UPDATE`,
      [tokenProvider.hashOpaqueToken(original.refreshToken)],
    );

    let rotation: ReturnType<SessionService['rotate']>;
    let revoke: Promise<void>;
    try {
      rotation = sessions.rotate(original.refreshToken);
      await waitForBlockedQuery('UPDATE%RefreshToken');

      revoke = sessions.revokeAll(user.id);
      await waitForBlockedQuery('SELECT%User%FOR UPDATE');

      await blocker.query('COMMIT');
      const rotated = await rotation;
      await revoke;

      const revokedSessions = await prisma.session.findMany({
        where: { userId: user.id, revokedAt: { not: null } },
        select: { id: true, revokedAt: true },
      });
      const tokens = await prisma.refreshToken.findMany({
        where: { sessionId: { in: revokedSessions.map(({ id }) => id) } },
        select: { revokedAt: true },
      });

      expect(revokedSessions).toHaveLength(1);
      expect(tokens).toHaveLength(2);
      expect(tokens.every(({ revokedAt }) => revokedAt !== null)).toBe(true);
      await expect(sessions.rotate(rotated.refreshToken)).rejects.toBeInstanceOf(UnauthorizedException);
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
  });

  it('when logout-all acquires the user lock first, a waiting refresh creates no successor', async () => {
    const user = await createUser();
    const original = await sessions.create(user.id, {});
    const blocker = await observer.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT "id" FROM "User" WHERE "id" = $1 FOR UPDATE`, [user.id]);

    let revoke: Promise<void>;
    let rotation: ReturnType<SessionService['rotate']>;
    try {
      revoke = sessions.revokeAll(user.id);
      await waitForBlockedQuery('SELECT%User%FOR UPDATE');

      rotation = sessions.rotate(original.refreshToken);
      await waitForBlockedQuery('SELECT%User%FOR UPDATE', 2);

      await blocker.query('COMMIT');
      await revoke;
      await expect(rotation).rejects.toBeInstanceOf(UnauthorizedException);

      const session = await prisma.session.findUnique({
        where: { id: original.sessionId },
        select: { revokedAt: true },
      });
      const tokens = await prisma.refreshToken.findMany({
        where: { sessionId: original.sessionId },
        select: { revokedAt: true },
      });
      expect(session?.revokedAt).not.toBeNull();
      expect(tokens).toHaveLength(1);
      expect(tokens.every(({ revokedAt }) => revokedAt !== null)).toBe(true);
      await expect(sessions.rotate(original.refreshToken)).rejects.toBeInstanceOf(UnauthorizedException);
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
  });
});
