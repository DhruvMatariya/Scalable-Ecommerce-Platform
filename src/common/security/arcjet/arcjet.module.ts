import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import type { ArcjetNode } from '@arcjet/node';
import { ARCJET_CLIENT } from './arcjet.constants.js';
import { createArcjetClient } from './arcjet.client.js';
import { ArcjetGuard } from './arcjet.guard.js';
import { ArcjetService } from './arcjet.service.js';

const logger = new Logger('ArcjetModule');

export function createArcjetClientFromConfig(
  config: ConfigService,
): ArcjetNode<{}> | null {
  const key = config.get<string>('ARCJET_KEY')?.trim();
  if (!key) {
    logger.warn('ARCJET_KEY is not configured; Arcjet is disabled.');
    return null;
  }

  return createArcjetClient(key);
}

@Global()
@Module({
  providers: [
    {
      provide: ARCJET_CLIENT,
      inject: [ConfigService],
      useFactory: createArcjetClientFromConfig,
    },
    ArcjetService,
    ArcjetGuard,
    { provide: APP_GUARD, useExisting: ArcjetGuard },
  ],
  exports: [ArcjetService],
})
export class ArcjetModule {}

