import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../lib/database/prisma.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';

export interface UserCredentials {
  id: string;
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
  emailVerifiedAt: Date | null;
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  findCredentialsByEmail(email: string): Promise<UserCredentials | null> {
    return this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        firstName: true,
        lastName: true,
        status: true,
        emailVerifiedAt: true,
      },
    });
  }

  async createPendingCustomer(input: {
    email: string;
    passwordHash: string;
    firstName: string;
    lastName: string;
    verificationTokenHash: string;
    verificationExpiresAt: Date;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const customerRole = await tx.role.findUnique({
        where: { name: 'CUSTOMER' },
        select: { id: true },
      });

      if (!customerRole) return null;

      return tx.user.create({
        data: {
          email: input.email,
          passwordHash: input.passwordHash,
          firstName: input.firstName,
          lastName: input.lastName,
          roles: {
            create: { role: { connect: { id: customerRole.id } } },
          },
          emailVerificationTokens: {
            create: {
              tokenHash: input.verificationTokenHash,
              expiresAt: input.verificationExpiresAt,
            },
          },
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          status: true,
        },
      });
    });
  }

  async findAuthenticatedUser(
    userId: string,
    sessionId: string,
    now = new Date(),
  ): Promise<AuthenticatedUser | null> {
    const session = await this.prisma.session.findFirst({
      where: {
        id: sessionId,
        userId,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      select: {
        id: true,
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            status: true,
            emailVerifiedAt: true,
            roles: {
              select: {
                role: {
                  select: {
                    name: true,
                    permissions: {
                      select: { permission: { select: { code: true } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (
      !session ||
      session.user.status !== 'ACTIVE' ||
      !session.user.emailVerifiedAt
    ) return null;

    const roles = session.user.roles.map(({ role }) => role.name);
    const permissions = [
      ...new Set(
        session.user.roles.flatMap(({ role }) =>
          role.permissions.map(({ permission }) => permission.code),
        ),
      ),
    ];

    return {
      id: session.user.id,
      sessionId: session.id,
      email: session.user.email,
      firstName: session.user.firstName,
      lastName: session.user.lastName,
      roles,
      permissions,
    };
  }
}
