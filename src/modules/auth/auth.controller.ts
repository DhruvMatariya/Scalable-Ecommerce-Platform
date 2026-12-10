import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { ArcjetRules } from '../../common/security/arcjet/arcjet-rules.decorator.js';
import { slidingWindow } from '@arcjet/node';
import { Permissions } from '../authorization/decorators/permissions.decorator.js';
import { Roles } from '../authorization/decorators/roles.decorator.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { Public } from './decorators/public.decorator.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshTokenDto } from './dto/refresh-token.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { AuthService } from './auth.service.js';
import type { AuthenticatedUser } from './auth.types.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  @ArcjetRules(slidingWindow({ mode: 'DRY_RUN', max: 5, interval: 600 }))
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ArcjetRules(slidingWindow({ mode: 'DRY_RUN', max: 10, interval: 600 }))
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto.token);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ArcjetRules(slidingWindow({ mode: 'DRY_RUN', max: 5, interval: 60 }))
  login(@Body() dto: LoginDto, @Req() request: Request) {
    return this.auth.login(dto, {
      userAgent: request.get('user-agent') ?? undefined,
      ipAddress: request.socket.remoteAddress ?? undefined,
    });
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ArcjetRules(slidingWindow({ mode: 'DRY_RUN', max: 10, interval: 60 }))
  refresh(@Body() dto: RefreshTokenDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.auth.logout(user.id, user.sessionId);
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logoutAll(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.auth.logoutAll(user.id);
  }

  @Get('sessions')
  @Roles('CUSTOMER', 'SELLER', 'ADMIN')
  @Permissions('profile:read')
  sessions(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.listSessions(user.id);
  }

  @Get('me')
  @Roles('CUSTOMER', 'SELLER', 'ADMIN')
  @Permissions('profile:read')
  me(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }
}
