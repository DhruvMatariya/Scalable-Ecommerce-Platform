import { Global, Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ARCJET_CLIENT } from '../../common/security/arcjet/arcjet.constants.js';
import { ArcjetModule } from '../../common/security/arcjet/arcjet.module.js';
import { PrismaService } from '../../lib/database/prisma.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { TokenService } from '../auth/services/token.service.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { VendorMembershipsModule } from './vendor-memberships.module.js';

const vendorId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const staffId = '33333333-3333-4333-8333-333333333333';
const adminId = '44444444-4444-4444-8444-444444444444';
const outsiderId = '55555555-5555-4555-8555-555555555555';
const sellerOutsiderId = 'abababab-abab-4bab-8bab-111111111111';
const managerId = 'abababab-abab-4bab-8bab-abababababab';
const otherVendorId = '12121212-1212-4121-8121-121212121212';
const otherVendorOwnerId = '13131313-1313-4131-8131-131313131313';
const ownerMembershipId = '66666666-6666-4666-8666-666666666666';
const staffMembershipId = '77777777-7777-4777-8777-777777777777';
const newUserId = '88888888-8888-4888-8888-888888888888';
const removedMembershipId = '99999999-9999-4999-8999-999999999999';
const managerMembershipId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
const timestamp = new Date('2026-12-11T00:00:00.000Z');

const identities: Record<string, { id: string; role: string }> = {
  'owner-session': { id: ownerId, role: 'CUSTOMER' },
  'staff-session': { id: staffId, role: 'SELLER' },
  'admin-session': { id: adminId, role: 'ADMIN' },
  'outsider-session': { id: outsiderId, role: 'CUSTOMER' },
  'seller-outsider-session': { id: sellerOutsiderId, role: 'SELLER' },
  'manager-session': { id: managerId, role: 'SELLER' },
};

const members = [
  { id: ownerMembershipId, vendorId, userId: ownerId, role: 'OWNER', status: 'ACTIVE', createdAt: timestamp, updatedAt: timestamp,
    user: { id: ownerId, email: 'owner@example.test', firstName: 'Owner', lastName: 'One', status: 'ACTIVE', emailVerifiedAt: timestamp } },
  { id: staffMembershipId, vendorId, userId: staffId, role: 'STAFF', status: 'ACTIVE', createdAt: timestamp, updatedAt: timestamp,
    user: { id: staffId, email: 'staff@example.test', firstName: 'Staff', lastName: 'Two', status: 'ACTIVE', emailVerifiedAt: timestamp } },
  { id: removedMembershipId, vendorId, userId: outsiderId, role: 'STAFF', status: 'REMOVED', createdAt: timestamp, updatedAt: timestamp,
    user: { id: outsiderId, email: 'former@example.test', firstName: 'Former', lastName: 'Member', status: 'ACTIVE', emailVerifiedAt: timestamp } },
  { id: managerMembershipId, vendorId, userId: managerId, role: 'MANAGER', status: 'ACTIVE', createdAt: timestamp, updatedAt: timestamp,
    user: { id: managerId, email: 'manager@example.test', firstName: 'Manager', lastName: 'Three', status: 'ACTIVE', emailVerifiedAt: timestamp } },
  { id: '14141414-1414-4141-8141-141414141414', vendorId: otherVendorId, userId: sellerOutsiderId, role: 'OWNER', status: 'ACTIVE', createdAt: timestamp, updatedAt: timestamp,
    user: { id: sellerOutsiderId, email: 'other-vendor-owner@example.test', firstName: 'Other', lastName: 'Vendor', status: 'ACTIVE', emailVerifiedAt: timestamp } },
  { id: '15151515-1515-4151-8151-151515151515', vendorId: otherVendorId, userId: otherVendorOwnerId, role: 'STAFF', status: 'ACTIVE', createdAt: timestamp, updatedAt: timestamp,
    user: { id: otherVendorOwnerId, email: 'private-other-vendor@example.test', firstName: 'Private', lastName: 'Member', status: 'ACTIVE', emailVerifiedAt: timestamp } },
];

const prisma = {
  session: {
    findFirst: vi.fn(async ({ where }: any) => {
      const identity = identities[where.id];
      if (!identity || identity.id !== where.userId) return null;
      return {
        id: where.id,
        user: {
          id: identity.id, email: `${identity.role.toLowerCase()}@example.test`, firstName: 'Test', lastName: 'User',
          status: 'ACTIVE', emailVerifiedAt: timestamp,
          roles: [{ role: { name: identity.role, permissions: [] } }],
        },
      };
    }),
  },
  vendor: {
    findUnique: vi.fn(async ({ where }: any) => [vendorId, otherVendorId].includes(where.id) ? { id: where.id } : null),
  },
  user: {
    findUnique: vi.fn(async ({ where }: any) => {
      const member = members.find((row) => row.userId === where.id);
      return where.id === newUserId || where.id === otherVendorOwnerId || member
        ? { id: where.id, status: 'ACTIVE', emailVerifiedAt: timestamp }
        : null;
    }),
  },
  vendorMembership: {
    findUnique: vi.fn(async ({ where }: any) => {
      const key = where.vendorId_userId;
      const member = members.find((row) => row.vendorId === key.vendorId && row.userId === key.userId);
      return member ? { status: member.status, role: member.role } : null;
    }),
    findFirst: vi.fn(async ({ where }: any) => members.find((row) =>
      row.id === where.id && row.vendorId === where.vendorId
      && (!where.userId || row.userId === where.userId) && (!where.status || row.status === where.status),
    ) ?? null),
    create: vi.fn(async ({ data }: any) => ({
      ...data,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      createdAt: timestamp,
      updatedAt: timestamp,
      user: { id: newUserId, email: 'new@example.test', firstName: 'New', lastName: 'Member' },
    })),
    update: vi.fn(async ({ where, data }: any) => {
      const member = members.find((row) => row.id === where.id)!;
      Object.assign(member, data);
      return { ...member };
    }),
    findMany: vi.fn(async ({ where }: any) => members.filter((row) =>
      (where.vendorId ? row.vendorId === where.vendorId : true)
      && (where.userId ? row.userId === where.userId : true)
      && (where.status ? row.status === where.status : true),
    ).map((row) => ({
      ...row,
      vendor: { id: vendorId, businessName: 'Example Business', displayName: null, status: 'ACTIVE' },
    }))),
  },
  $queryRaw: vi.fn(async () => [{ id: vendorId, status: 'ACTIVE' }]),
  $transaction: vi.fn((callback: (transaction: any) => unknown) => callback(prisma)),
};

@Global()
@Module({ providers: [{ provide: PrismaService, useValue: prisma }], exports: [PrismaService] })
class MockPrismaModule {}

describe('Vendor membership routes with real JWT/session guards', () => {
  let app: Awaited<ReturnType<typeof createTestApp>>;
  let tokens: Record<string, string>;

  beforeAll(async () => {
    app = await createTestApp();
    const tokenService = app.get(TokenService, { strict: false });
    tokens = Object.fromEntries(await Promise.all(Object.keys(identities).map(async (sessionId) => [
      sessionId,
      await tokenService.issueAccessToken(identities[sessionId].id, sessionId),
    ])));
  });

  afterAll(async () => app.close());

  it('requires authentication and denies a global user without Vendor membership', async () => {
    await request(app.getHttpServer()).get(`/api/v1/vendors/${vendorId}/members`).expect(401);
    await request(app.getHttpServer()).get(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['outsider-session']}`).expect(403);
  });

  it('does not grant a SELLER access through membership in another Vendor', async () => {
    prisma.vendorMembership.create.mockClear();

    const readResponse = await request(app.getHttpServer()).get(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['seller-outsider-session']}`).expect(403);
    expect(JSON.stringify(readResponse.body)).not.toContain('private-other-vendor@example.test');
    expect(JSON.stringify(readResponse.body)).not.toContain('Private');

    await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['seller-outsider-session']}`)
      .send({ userId: newUserId, role: 'STAFF' })
      .expect(403);
    expect(prisma.vendorMembership.create).not.toHaveBeenCalled();
  });

  it('allows an active STAFF member to read names and roles but hides other member emails', async () => {
    const response = await request(app.getHttpServer()).get(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['staff-session']}`).expect(200);
    expect(response.body.items).toHaveLength(4);
    const owner = response.body.items.find((item: any) => item.id === ownerMembershipId);
    const staff = response.body.items.find((item: any) => item.id === staffMembershipId);
    expect(owner.user).not.toHaveProperty('email');
    expect(staff.user).toHaveProperty('email', 'staff@example.test');
    expect(response.body.items[0]).not.toHaveProperty('passwordHash');
    expect(response.body.items[0]).not.toHaveProperty('sessions');
  });

  it('allows OWNER and ADMIN reads with selected membership details only', async () => {
    const ownerResponse = await request(app.getHttpServer()).get(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`).expect(200);
    expect(ownerResponse.body.items.find((item: any) => item.id === staffMembershipId).user.email).toBe('staff@example.test');

    const adminResponse = await request(app.getHttpServer()).get(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['admin-session']}`).expect(200);
    expect(adminResponse.body.items.find((item: any) => item.id === staffMembershipId).user.email).toBe('staff@example.test');
  });

  it('returns only the authenticated user’s active memberships', async () => {
    const response = await request(app.getHttpServer()).get('/api/v1/me/vendor-memberships')
      .set('Authorization', `Bearer ${tokens['staff-session']}`).expect(200);
    expect(response.body.items).toEqual([expect.objectContaining({
      id: staffMembershipId,
      role: 'STAFF',
      vendor: { id: vendorId, name: 'Example Business', status: 'ACTIVE' },
    })]);
    expect(prisma.vendorMembership.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { userId: staffId, status: 'ACTIVE' },
    }));
  });

  it('validates Vendor UUIDs and pagination input', async () => {
    await request(app.getHttpServer()).get('/api/v1/vendors/not-a-uuid/members')
      .set('Authorization', `Bearer ${tokens['owner-session']}`).expect(400);
    await request(app.getHttpServer()).get(`/api/v1/vendors/${vendorId}/members?limit=51`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`).expect(400);
  });

  it('adds an existing eligible user as ACTIVE with server-derived attribution', async () => {
    const response = await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`)
      .send({ userId: newUserId, role: 'STAFF' })
      .expect(201);
    expect(prisma.vendorMembership.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: { vendorId, userId: newUserId, createdByUserId: ownerId, role: 'STAFF', status: 'ACTIVE' },
    }));
    expect(response.body).toMatchObject({ userId: newUserId, role: 'STAFF', status: 'ACTIVE' });
  });

  it('rejects client supplied membership identity and invalid add roles', async () => {
    await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`)
      .send({ userId: newUserId, role: 'STAFF', createdByUserId: outsiderId, status: 'REMOVED' })
      .expect(400);
    await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`)
      .send({ userId: newUserId, role: 'INVALID' })
      .expect(400);
  });

  it('requires explicit confirmation to restore a removed OWNER', async () => {
    members.find((row) => row.id === removedMembershipId)!.role = 'OWNER';
    await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members/${removedMembershipId}/reactivate`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`).expect(409);
    await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members/${removedMembershipId}/reactivate`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`)
      .send({ confirmOwnerRestore: true })
      .expect(200);
    expect(prisma.vendorMembership.update).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: removedMembershipId },
      data: { status: 'ACTIVE' },
    }));
    members.find((row) => row.id === removedMembershipId)!.role = 'STAFF';
  });

  it('denies MANAGER restoration of a removed OWNER despite explicit confirmation', async () => {
    const removedOwner = members.find((row) => row.id === removedMembershipId)!;
    removedOwner.role = 'OWNER';
    removedOwner.status = 'REMOVED';
    const before = { role: removedOwner.role, status: removedOwner.status };
    prisma.vendorMembership.update.mockClear();

    await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members/${removedMembershipId}/reactivate`)
      .set('Authorization', `Bearer ${tokens['manager-session']}`)
      .send({ confirmOwnerRestore: true })
      .expect(403);

    expect(removedOwner).toMatchObject(before);
    expect(prisma.vendorMembership.update).not.toHaveBeenCalled();
    removedOwner.role = 'STAFF';
  });

  it('allows ADMIN read access but blocks membership mutations', async () => {
    await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members`)
      .set('Authorization', `Bearer ${tokens['admin-session']}`)
      .send({ userId: newUserId, role: 'STAFF' })
      .expect(403);
  });

  it('allows OWNER role changes and prevents MANAGER changes to an OWNER', async () => {
    await request(app.getHttpServer()).patch(`/api/v1/vendors/${vendorId}/members/${staffMembershipId}/role`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`)
      .send({ role: 'MANAGER' })
      .expect(200);
    expect(members.find((row) => row.id === staffMembershipId)?.role).toBe('MANAGER');
    members.find((row) => row.id === staffMembershipId)!.role = 'STAFF';

    await request(app.getHttpServer()).post(`/api/v1/vendors/${vendorId}/members/${ownerMembershipId}/suspend`)
      .set('Authorization', `Bearer ${tokens['manager-session']}`)
      .expect(403);
  });

  it('allows STAFF self-removal using a soft status transition', async () => {
    await request(app.getHttpServer()).delete(`/api/v1/vendors/${vendorId}/members/${staffMembershipId}`)
      .set('Authorization', `Bearer ${tokens['staff-session']}`)
      .expect(200);
    expect(members.find((row) => row.id === staffMembershipId)?.status).toBe('REMOVED');
  });

  it('exposes ownership transfer with an explicit successor and demotion role', async () => {
    members.find((row) => row.id === staffMembershipId)!.status = 'ACTIVE';
    members.find((row) => row.id === staffMembershipId)!.role = 'STAFF';
    const response = await request(app.getHttpServer())
      .post(`/api/v1/vendors/${vendorId}/members/${ownerMembershipId}/transfer-ownership`)
      .set('Authorization', `Bearer ${tokens['owner-session']}`)
      .send({ successorMembershipId: staffMembershipId, previousOwnerRole: 'MANAGER' })
      .expect(200);
    expect(response.body).toMatchObject({
      previousOwner: { id: ownerMembershipId, role: 'MANAGER' },
      successor: { id: staffMembershipId, role: 'OWNER' },
    });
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
          NODE_ENV: 'test',
        })],
      }),
      MockPrismaModule,
      ArcjetModule,
      AuthModule,
      AuthorizationModule,
      VendorMembershipsModule,
    ],
  }).overrideProvider(ARCJET_CLIENT).useValue(null).compile();

  const testApp = module.createNestApplication();
  testApp.setGlobalPrefix('api/v1');
  testApp.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await testApp.init();
  return testApp;
}
