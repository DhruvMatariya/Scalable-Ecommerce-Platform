import {
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { EmailVerificationService } from './services/email-verification.service.js';
import {
  EMAIL_DELIVERY,
} from './auth.constants.js';
import { VerificationEmailDelivery } from './services/email-delivery.service.js';
import { PasswordService } from './services/password.service.js';
import { SessionRequestMetadata, SessionService } from './services/session.service.js';
import { TokenService } from './services/token.service.js';
import { UsersService } from '../users/users.service.js';

const INVALID_CREDENTIALS = 'Invalid email or password';

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly verification: EmailVerificationService,
    private readonly config: ConfigService,
    @Inject(EMAIL_DELIVERY)
    private readonly emailDelivery: VerificationEmailDelivery,
  ) {}

  async register(dto: RegisterDto) {
    if (!this.emailDelivery.configured) {
      throw new ServiceUnavailableException('Email delivery is not configured.');
    }

    const email = normalizeEmail(dto.email);
    const passwordHash = await this.passwords.hash(dto.password);
    const verification = await this.verification.createToken();
    let user: Awaited<ReturnType<UsersService['createPendingCustomer']>>;
    try {
      user = await this.users.createPendingCustomer({
        email,
        passwordHash,
        firstName: dto.firstName.trim(),
        lastName: dto.lastName.trim(),
        verificationTokenHash: verification.tokenHash,
        verificationExpiresAt: verification.expiresAt,
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException('An account with this email already exists.');
      }
      throw error;
    }

    if (!user) {
      throw new ServiceUnavailableException('Customer registration is not configured.');
    }

    const link = this.createVerificationLink(verification.token);
    try {
      await this.emailDelivery.sendVerificationLink(email, link);
    } catch {
      // Do not include provider errors, message content, or token values in logs or responses.
      throw new ServiceUnavailableException('Verification email could not be delivered.');
    }

    return {
      id: user.id,
      email: user.email,
      status: user.status,
      ...(this.config.get<string>('NODE_ENV') === 'development'
        ? { verificationLink: this.emailDelivery.getDevelopmentLink(email) }
        : {}),
    };
  }

  async verifyEmail(token: string): Promise<{ status: 'verified' }> {
    await this.verification.verify(token);
    return { status: 'verified' };
  }

  async login(dto: LoginDto, metadata: SessionRequestMetadata) {
    const user = await this.users.findCredentialsByEmail(normalizeEmail(dto.email));
    const passwordMatches = await this.passwords.verify(dto.password, user?.passwordHash);
    if (!user || !passwordMatches) throw new UnauthorizedException(INVALID_CREDENTIALS);

    if (user.status === 'PENDING_VERIFICATION' || !user.emailVerifiedAt) {
      throw new ForbiddenException('Email verification is required.');
    }
    if (user.status !== 'ACTIVE') throw new UnauthorizedException(INVALID_CREDENTIALS);

    const session = await this.sessions.create(user.id, metadata);
    const accessToken = await this.tokens.issueAccessToken(user.id, session.sessionId);

    return {
      accessToken,
      refreshToken: session.refreshToken,
      tokenType: 'Bearer',
      accessTokenExpiresIn: this.tokens.accessTokenTtlSeconds,
      refreshTokenExpiresAt: session.refreshTokenExpiresAt,
    };
  }

  refresh(refreshToken: string) {
    return this.sessions.rotate(refreshToken);
  }

  logout(userId: string, sessionId: string): Promise<void> {
    return this.sessions.revokeCurrent(userId, sessionId);
  }

  logoutAll(userId: string): Promise<void> {
    return this.sessions.revokeAll(userId);
  }

  listSessions(userId: string) {
    return this.sessions.listActive(userId);
  }

  private createVerificationLink(token: string): string {
    const appBaseUrl = this.config.get<string>('APP_PUBLIC_URL')?.trim() || 'http://localhost:3000';
    const link = new URL('/verify-email', appBaseUrl);
    link.searchParams.set('token', token);
    return link.toString();
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isUniqueConstraintError(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    value.code === 'P2002'
  );
}
