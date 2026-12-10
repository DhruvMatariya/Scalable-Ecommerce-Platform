import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { UsersModule } from '../users/users.module.js';
import { EMAIL_DELIVERY } from './auth.constants.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { jwtSecret, positiveInteger } from './auth.config.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { JwtStrategy } from './strategies/jwt.strategy.js';
import { EmailVerificationService } from './services/email-verification.service.js';
import {
  DevelopmentEmailDelivery,
  UnconfiguredEmailDelivery,
} from './services/email-delivery.service.js';
import { PasswordService } from './services/password.service.js';
import { SessionService } from './services/session.service.js';
import { TokenService } from './services/token.service.js';

@Module({
  imports: [
    ConfigModule,
    UsersModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: jwtSecret(config),
        signOptions: {
          expiresIn: positiveInteger(config, 'JWT_ACCESS_TTL_SECONDS', 900),
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    TokenService,
    SessionService,
    EmailVerificationService,
    JwtStrategy,
    JwtAuthGuard,
    DevelopmentEmailDelivery,
    UnconfiguredEmailDelivery,
    {
      provide: EMAIL_DELIVERY,
      inject: [ConfigService, DevelopmentEmailDelivery, UnconfiguredEmailDelivery],
      useFactory: (
        config: ConfigService,
        development: DevelopmentEmailDelivery,
        unconfigured: UnconfiguredEmailDelivery,
      ) => ['development', 'test'].includes(config.get<string>('NODE_ENV') ?? '')
        ? development
        : unconfigured,
    },
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
  ],
  exports: [AuthService],
})
export class AuthModule {}
