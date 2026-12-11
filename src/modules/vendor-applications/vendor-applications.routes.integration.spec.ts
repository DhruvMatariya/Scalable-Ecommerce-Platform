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
import { VendorApplicationsModule } from './vendor-applications.module.js';

const ownerId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const applicationId = '33333333-3333-4333-8333-333333333333';
const timestamp = new Date('2026-12-11T00:00:00.000Z');

const application = {
  id: applicationId, status: 'SUBMITTED', submittedAt: timestamp,
  businessName: 'Example Shop', displayName: 'Example', businessType: 'Retail',
  registrationNumber: null, contactEmail: 'owner@example.com', contactPhone: '+1 555 0100',
  websiteUrl: null, addressLine1: '1 Main Street', addressLine2: null,
  city: 'Example City', region: 'Example Region', postalCode: '12345', countryCode: 'US',
};

const prisma = {
  session: {
    findFirst: vi.fn(async ({ where }: any) => {
      if (where.id === 'unverified-session') {
        return { id: where.id, user: userRecord(ownerId, null) };
      }
      if (where.id === 'other-session' && where.userId === otherId) {
        return { id: where.id, user: userRecord(otherId, timestamp) };
      }
      if (where.id !== 'active-session' || where.userId !== ownerId) return null;
      return { id: where.id, user: userRecord(ownerId, timestamp) };
    }),
  },
  vendorApplication: {
    create: vi.fn().mockResolvedValue(application),
    findMany: vi.fn().mockResolvedValue([application]),
    findFirst: vi.fn(async ({ where }: any) =>
      where.id === applicationId && where.applicantUserId === ownerId ? application : null),
  },
};

@Global()
@Module({ providers: [{ provide: PrismaService, useValue: prisma }], exports: [PrismaService] })
class MockPrismaModule {}

describe('Vendor application routes with real JWT/session guards', () => {
  let app: Awaited<ReturnType<typeof createTestApp>>;
  let ownerToken: string;
  let unverifiedToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    const tokens = app.get(TokenService, { strict: false });
    ownerToken = await tokens.issueAccessToken(ownerId, 'active-session');
    unverifiedToken = await tokens.issueAccessToken(ownerId, 'unverified-session');
  });

  afterAll(async () => app.close());

  it('requires a valid active session and verified email', async () => {
    await request(app.getHttpServer()).get('/api/v1/vendor-applications').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/vendor-applications')
      .set('Authorization', `Bearer ${unverifiedToken}`)
      .expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/vendor-applications')
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
  });

  it('rejects client control of applicant, status, and decision fields', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/vendor-applications')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ...validBody(), applicantUserId: otherId, status: 'APPROVED', decisionByUserId: otherId })
      .expect(400);
    expect(prisma.vendorApplication.create).not.toHaveBeenCalled();
  });

  it('creates an application for the authenticated user and returns the submitted snapshot', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/vendor-applications')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send(validBody())
      .expect(201);

    expect(prisma.vendorApplication.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        applicantUserId: ownerId,
        status: 'SUBMITTED',
        businessName: 'Example Shop',
        countryCode: 'US',
      }),
      select: expect.objectContaining({ id: true, submittedAt: true, businessName: true }),
    }));
    expect(response.body).toMatchObject({ id: applicationId, status: 'SUBMITTED' });
    expect(response.body).not.toHaveProperty('applicantUserId');
  });

  it('rejects invalid UUIDs, invalid DTO values, and undeclared properties', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/vendor-applications/not-a-uuid')
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/vendor-applications')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ ...validBody(), contactEmail: 'invalid', countryCode: 'usa', unknownField: 'x' })
      .expect(400);
  });

  it('does not reveal another applicant’s application', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/vendor-applications/${applicationId}`)
      .set('Authorization', `Bearer ${await app.get(TokenService, { strict: false }).issueAccessToken(otherId, 'other-session')}`)
      .expect(404);
  });
});

function userRecord(id: string, emailVerifiedAt: Date | null) {
  return {
    id, email: 'applicant@example.com', firstName: 'Applicant', lastName: 'One',
    status: 'ACTIVE', emailVerifiedAt, roles: [],
  };
}

function validBody() {
  return {
    businessName: ' Example Shop ', displayName: ' Example ', businessType: 'Retail',
    contactEmail: 'owner@example.com', contactPhone: '+1 555 0100',
    addressLine1: '1 Main Street', city: 'Example City', region: 'Example Region',
    postalCode: '12345', countryCode: 'us',
  };
}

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
      VendorApplicationsModule,
    ],
  })
    .overrideProvider(ARCJET_CLIENT)
    .useValue(null)
    .compile();

  const app = module.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  return app;
}
