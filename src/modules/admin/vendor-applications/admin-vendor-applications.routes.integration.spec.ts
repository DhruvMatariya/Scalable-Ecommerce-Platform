import { Global, Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ARCJET_CLIENT } from '../../../common/security/arcjet/arcjet.constants.js';
import { ArcjetModule } from '../../../common/security/arcjet/arcjet.module.js';
import { PrismaService } from '../../../lib/database/prisma.service.js';
import { AuthModule } from '../../auth/auth.module.js';
import { TokenService } from '../../auth/services/token.service.js';
import { AuthorizationModule } from '../../authorization/authorization.module.js';
import { AdminVendorApplicationsService } from './admin-vendor-applications.service.js';
import { AdminVendorApplicationsModule } from './admin-vendor-applications.module.js';

const adminId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const sellerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const applicationId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const application = {
  id: applicationId,
  status: 'SUBMITTED',
  businessName: 'Example Shop',
  displayName: 'Example',
  applicant: {
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    email: 'owner@example.com',
    firstName: 'Owner',
    lastName: 'One',
    status: 'ACTIVE',
    emailVerifiedAt: new Date('2026-12-01T00:00:00.000Z'),
  },
};

const prisma = {
  session: {
    findFirst: vi.fn(async ({ where }: any) => {
      const identity = {
        'admin-session': { id: adminId, roles: ['ADMIN'], permissions: ['seller:approve'] },
        'admin-no-permission-session': { id: adminId, roles: ['ADMIN'], permissions: [] },
        'seller-session': { id: sellerId, roles: ['SELLER'], permissions: ['product:create'] },
      }[where.id as string];
      if (!identity || identity.id !== where.userId) return null;
      return {
        id: where.id,
        user: {
          id: identity.id,
          email: 'reviewer@example.com',
          firstName: 'Reviewer',
          lastName: 'One',
          status: 'ACTIVE',
          emailVerifiedAt: new Date('2026-12-01T00:00:00.000Z'),
          roles: identity.roles.map((name) => ({
            role: { name, permissions: identity.permissions.map((code) => ({ permission: { code } })) },
          })),
        },
      };
    }),
  },
};

@Global()
@Module({ providers: [{ provide: PrismaService, useValue: prisma }], exports: [PrismaService] })
class MockPrismaModule {}

const service = {
  list: vi.fn().mockResolvedValue({ items: [application], nextCursor: null }),
  findOne: vi.fn().mockResolvedValue(application),
  approve: vi.fn().mockResolvedValue({ application, vendorId: 'vendor-id', membership: { role: 'OWNER', status: 'ACTIVE' } }),
  reject: vi.fn().mockResolvedValue({ ...application, status: 'REJECTED', rejectionReason: 'Incomplete' }),
};

describe('Admin vendor application routes with real JWT and RBAC guards', () => {
  let app: Awaited<ReturnType<typeof createTestApp>>;
  let adminToken: string;
  let adminNoPermissionToken: string;
  let sellerToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    const tokens = app.get(TokenService, { strict: false });
    adminToken = await tokens.issueAccessToken(adminId, 'admin-session');
    adminNoPermissionToken = await tokens.issueAccessToken(adminId, 'admin-no-permission-session');
    sellerToken = await tokens.issueAccessToken(sellerId, 'seller-session');
  });

  afterAll(async () => app.close());

  it('requires authentication, ADMIN role, and seller:approve permission', async () => {
    await request(app.getHttpServer()).get('/api/v1/admin/vendor-applications').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/admin/vendor-applications')
      .set('Authorization', `Bearer ${sellerToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/v1/admin/vendor-applications')
      .set('Authorization', `Bearer ${adminNoPermissionToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/v1/admin/vendor-applications')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  it('filters the queue and returns review summaries without sensitive account fields', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/admin/vendor-applications?status=SUBMITTED&limit=10')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(service.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'SUBMITTED', limit: 10 }));
    expect(response.body.items[0].applicant).toMatchObject({ id: application.applicant.id, email: 'owner@example.com' });
    expect(response.body.items[0].applicant).not.toHaveProperty('passwordHash');
    expect(response.body.items[0].applicant).not.toHaveProperty('sessions');

    await request(app.getHttpServer())
      .get('/api/v1/admin/vendor-applications')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(service.list).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20 }));
  });

  it('returns review-relevant details without sensitive account fields', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/admin/vendor-applications/${applicationId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(service.findOne).toHaveBeenLastCalledWith(applicationId);
    expect(response.body).toMatchObject({ businessName: 'Example Shop', applicant: { email: 'owner@example.com' } });
    expect(response.body.applicant).not.toHaveProperty('passwordHash');
    expect(response.body.applicant).not.toHaveProperty('sessions');
  });

  it('validates status, pagination, and application UUIDs', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/vendor-applications?status=UNKNOWN')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/admin/vendor-applications?limit=51')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/admin/vendor-applications/not-a-uuid')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
  });

  it('uses the authenticated admin as reviewer for approval and rejection', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/admin/vendor-applications/${applicationId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(service.approve).toHaveBeenLastCalledWith(applicationId, adminId);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/vendor-applications/${applicationId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: '  Incomplete  ' })
      .expect(200);
    expect(service.reject).toHaveBeenLastCalledWith(applicationId, adminId, 'Incomplete');
  });

  it('rejects invalid rejection bodies and never accepts reviewer metadata from clients', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/admin/vendor-applications/${applicationId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: '  ' })
      .expect(400);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/vendor-applications/${applicationId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'No', decisionByUserId: sellerId })
      .expect(400);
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
      AdminVendorApplicationsModule,
    ],
  })
    .overrideProvider(ARCJET_CLIENT)
    .useValue(null)
    .overrideProvider(AdminVendorApplicationsService)
    .useValue(service)
    .compile();

  const app = module.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  return app;
}
