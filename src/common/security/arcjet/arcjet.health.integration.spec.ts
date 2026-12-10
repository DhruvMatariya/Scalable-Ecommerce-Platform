import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HealthModule } from '../../../modules/health/health.module.js';
import { ARCJET_CLIENT } from './arcjet.constants.js';
import { ArcjetModule } from './arcjet.module.js';

describe('Arcjet and health endpoint integration', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app?.close();
  });

  it('keeps the health endpoint available under the existing API prefix', async () => {
    const protect = vi.fn().mockResolvedValue({ isDenied: () => false });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ArcjetModule,
        HealthModule,
      ],
    })
      .overrideProvider(ARCJET_CLIENT)
      .useValue({ protect })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();

    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);

    expect(response.body).toMatchObject({ status: 'ok', service: 'CommerceScale' });
    expect(protect).toHaveBeenCalledOnce();
  });
});
