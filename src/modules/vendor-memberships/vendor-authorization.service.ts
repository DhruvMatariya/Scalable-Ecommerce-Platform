import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../lib/database/prisma.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';

export type VendorMembershipRole = 'OWNER' | 'MANAGER' | 'STAFF';

export type MembershipDatabase = Prisma.TransactionClient | PrismaService;

@Injectable()
export class VendorAuthorizationService {
  async acquireMutationGuard(
    tx: Prisma.TransactionClient,
    vendorId: string,
  ): Promise<'ACTIVE' | 'SUSPENDED' | 'CLOSED'> {
    const vendors = await tx.$queryRaw<Array<{ id: string; status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED' }>>`
      UPDATE "Vendor"
      SET "membershipInvariantVersion" = "membershipInvariantVersion" + 1
      WHERE "id" = ${vendorId}::uuid
      RETURNING "id", "status"
    `;
    if (!vendors[0]) throw new NotFoundException('Vendor not found.');
    return vendors[0].status;
  }

  async requireReadAccess(
    db: MembershipDatabase,
    vendorId: string,
    user: AuthenticatedUser,
  ): Promise<{ canSeeMemberEmails: boolean }> {
    const vendor = await db.vendor.findUnique({
      where: { id: vendorId },
      select: { id: true },
    });
    if (!vendor) throw new NotFoundException('Vendor not found.');

    if (user.roles.includes('ADMIN')) return { canSeeMemberEmails: true };

    const membership = await db.vendorMembership.findUnique({
      where: { vendorId_userId: { vendorId, userId: user.id } },
      select: { status: true, role: true },
    });
    if (!membership || membership.status !== 'ACTIVE') {
      throw new ForbiddenException('Active Vendor membership is required.');
    }

    return { canSeeMemberEmails: membership.role !== 'STAFF' };
  }

  async requireMutationVendor(
    tx: Prisma.TransactionClient,
    vendorId: string,
    user: AuthenticatedUser,
  ): Promise<VendorMembershipRole> {
    const status = await this.acquireMutationGuard(tx, vendorId);
    if (status !== 'ACTIVE') {
      throw new ConflictException('Vendor membership changes are unavailable.');
    }

    if (user.roles.includes('ADMIN')) {
      throw new ForbiddenException('Global administrators have read-only membership access.');
    }

    const actor = await tx.vendorMembership.findUnique({
      where: { vendorId_userId: { vendorId, userId: user.id } },
      select: { role: true, status: true },
    });
    if (!actor || actor.status !== 'ACTIVE') {
      throw new ForbiddenException('Active Vendor membership is required.');
    }
    return actor.role;
  }
}

