import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../lib/database/prisma.service.js';
import { TokenService } from './token.service.js';

const INVALID_VERIFICATION = 'Verification token is invalid or expired';

@Injectable()
export class EmailVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async createToken(): Promise<{ token: string; tokenHash: string; expiresAt: Date }> {
    const token = this.tokens.createOpaqueToken();
    const expiresAt = new Date(
      Date.now() + this.tokens.emailVerificationTtlMinutes * 60_000,
    );
    return { token, tokenHash: this.tokens.hashOpaqueToken(token), expiresAt };
  }

  async verify(token: string): Promise<void> {
    const now = new Date();
    const tokenHash = this.tokens.hashOpaqueToken(token);

    await this.prisma.$transaction(async (tx) => {
      const record = await tx.emailVerificationToken.findUnique({
        where: { tokenHash },
        select: { id: true, userId: true, expiresAt: true, consumedAt: true },
      });

      if (!record || record.consumedAt || record.expiresAt <= now) {
        throw new BadRequestException(INVALID_VERIFICATION);
      }

      const consumed = await tx.emailVerificationToken.updateMany({
        where: {
          id: record.id,
          consumedAt: null,
          expiresAt: { gt: now },
        },
        data: { consumedAt: now },
      });

      if (consumed.count !== 1) {
        throw new BadRequestException(INVALID_VERIFICATION);
      }

      const activated = await tx.user.updateMany({
        where: { id: record.userId, status: 'PENDING_VERIFICATION' },
        data: { status: 'ACTIVE', emailVerifiedAt: now },
      });

      if (activated.count !== 1) {
        throw new BadRequestException(INVALID_VERIFICATION);
      }
    });
  }
}
