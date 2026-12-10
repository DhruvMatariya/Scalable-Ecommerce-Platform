import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../../lib/database/prisma.service.js';
import { TokenService } from './token.service.js';

const INVALID_REFRESH = 'Refresh token is invalid or expired';

export interface SessionRequestMetadata {
  userAgent?: string;
  ipAddress?: string;
}

export interface RotatedTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresIn: number;
  refreshTokenExpiresAt: Date;
}

class RefreshTokenReuseError extends Error {
  constructor(readonly sessionId: string) {
    super('Refresh token reuse detected');
  }
}

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async create(userId: string, metadata: SessionRequestMetadata): Promise<{
    sessionId: string;
    refreshToken: string;
    refreshTokenExpiresAt: Date;
  }> {
    const now = new Date();
    const refreshTokenExpiresAt = new Date(
      now.getTime() + this.tokens.refreshTokenTtlDays * 86_400_000,
    );
    const refreshToken = this.tokens.createOpaqueToken();

    const sessionId = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`;

      const session = await tx.session.create({
        data: {
          userId,
          userAgent: metadata.userAgent?.slice(0, 512),
          ipAddress: metadata.ipAddress?.slice(0, 64),
          expiresAt: refreshTokenExpiresAt,
          tokens: {
            create: {
              tokenHash: this.tokens.hashOpaqueToken(refreshToken),
              expiresAt: refreshTokenExpiresAt,
            },
          },
        },
        select: { id: true },
      });

      return session.id;
    });

    return { sessionId, refreshToken, refreshTokenExpiresAt };
  }

  async rotate(presentedToken: string): Promise<RotatedTokens> {
    const tokenHash = this.tokens.hashOpaqueToken(presentedToken);

    try {
      const rotated = await this.prisma.$transaction(async (tx) => {
        const initial = await tx.refreshToken.findUnique({
          where: { tokenHash },
          select: {
            id: true,
            sessionId: true,
            expiresAt: true,
            consumedAt: true,
            revokedAt: true,
            session: {
              select: {
                id: true,
                userId: true,
                expiresAt: true,
                revokedAt: true,
                user: { select: { status: true } },
              },
            },
          },
        });

        if (!initial) throw new UnauthorizedException(INVALID_REFRESH);

        // logoutAll takes the same lock before revoking sessions and tokens.
        // Re-read after acquiring it so the decision observes the winning order.
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${initial.session.userId}::uuid FOR UPDATE`;

        const current = await tx.refreshToken.findUnique({
          where: { tokenHash },
          select: {
            id: true,
            sessionId: true,
            expiresAt: true,
            consumedAt: true,
            revokedAt: true,
            session: {
              select: {
                id: true,
                userId: true,
                expiresAt: true,
                revokedAt: true,
                user: { select: { status: true } },
              },
            },
          },
        });

        if (!current) throw new UnauthorizedException(INVALID_REFRESH);
        const now = new Date();
        if (current.consumedAt) throw new RefreshTokenReuseError(current.sessionId);

        if (
          current.revokedAt ||
          current.expiresAt <= now ||
          current.session.revokedAt ||
          current.session.expiresAt <= now ||
          current.session.user.status !== 'ACTIVE'
        ) {
          throw new UnauthorizedException(INVALID_REFRESH);
        }

        const nextRefreshToken = this.tokens.createOpaqueToken();
        const nextToken = await tx.refreshToken.create({
          data: {
            sessionId: current.sessionId,
            tokenHash: this.tokens.hashOpaqueToken(nextRefreshToken),
            expiresAt: current.session.expiresAt,
          },
          select: { id: true },
        });

        // Conditional consumption is the concurrency gate. PostgreSQL rechecks
        // this predicate after any competing transaction releases the row lock.
        const consumed = await tx.refreshToken.updateMany({
          where: {
            id: current.id,
            consumedAt: null,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: {
            consumedAt: now,
            replacedByTokenId: nextToken.id,
          },
        });

        if (consumed.count !== 1) {
          const latest = await tx.refreshToken.findUnique({
            where: { id: current.id },
            select: { consumedAt: true },
          });
          if (latest?.consumedAt) throw new RefreshTokenReuseError(current.sessionId);
          throw new UnauthorizedException(INVALID_REFRESH);
        }

        const activeSession = await tx.session.updateMany({
          where: { id: current.sessionId, revokedAt: null, expiresAt: { gt: now } },
          data: { lastUsedAt: now },
        });
        if (activeSession.count !== 1) {
          throw new UnauthorizedException(INVALID_REFRESH);
        }

        return {
          sessionId: current.sessionId,
          userId: current.session.userId,
          refreshToken: nextRefreshToken,
          refreshTokenExpiresAt: current.session.expiresAt,
        };
      });

      return {
        accessToken: await this.tokens.issueAccessToken(rotated.userId, rotated.sessionId),
        refreshToken: rotated.refreshToken,
        accessTokenExpiresIn: this.tokens.accessTokenTtlSeconds,
        refreshTokenExpiresAt: rotated.refreshTokenExpiresAt,
      };
    } catch (error) {
      if (error instanceof RefreshTokenReuseError) {
        await this.revokeSessionAndTokens(error.sessionId);
        throw new UnauthorizedException(INVALID_REFRESH);
      }
      throw error;
    }
  }

  async revokeCurrent(userId: string, sessionId: string): Promise<void> {
    await this.revokeSessionAndTokens(sessionId, userId);
  }

  async revokeAll(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Session creation takes the same row lock. This creates a single ordering
      // point between logout-all and a concurrent login/session creation.
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`;

      const sessions = await tx.session.findMany({
        where: { userId, revokedAt: null },
        select: { id: true },
      });
      const ids = sessions.map(({ id }) => id);
      if (ids.length === 0) return;

      const now = new Date();
      await tx.refreshToken.updateMany({
        where: { sessionId: { in: ids }, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.session.updateMany({
        where: { id: { in: ids }, revokedAt: null },
        data: { revokedAt: now },
      });
    });
  }

  listActive(userId: string) {
    const now = new Date();
    return this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        userAgent: true,
        ipAddress: true,
        expiresAt: true,
        lastUsedAt: true,
        createdAt: true,
      },
    });
  }

  private async revokeSessionAndTokens(sessionId: string, userId?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await tx.refreshToken.updateMany({
        where: { sessionId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.session.updateMany({
        where: { id: sessionId, ...(userId ? { userId } : {}), revokedAt: null },
        data: { revokedAt: now },
      });
    });
  }
}
