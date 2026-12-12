import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { VendorMembershipRole } from '../../generated/prisma/client.js';
import { PrismaService } from '../../lib/database/prisma.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { AddVendorMemberDto } from './dto/add-vendor-member.dto.js';
import type { ChangeVendorMemberRoleDto } from './dto/change-vendor-member-role.dto.js';
import type { ListVendorMembershipsDto } from './dto/list-vendor-memberships.dto.js';
import type { ReactivateVendorMemberDto } from './dto/reactivate-vendor-member.dto.js';
import type { TransferVendorOwnershipDto } from './dto/transfer-vendor-ownership.dto.js';
import { VendorAuthorizationService } from './vendor-authorization.service.js';

const memberSelect = {
  id: true,
  userId: true,
  role: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, email: true, firstName: true, lastName: true } },
} as const;

const mutationSelect = {
  id: true,
  vendorId: true,
  userId: true,
  role: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, email: true, firstName: true, lastName: true } },
} as const;

@Injectable()
export class VendorMembershipsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: VendorAuthorizationService,
  ) {}

  async list(vendorId: string, user: AuthenticatedUser, { limit, cursor }: ListVendorMembershipsDto) {
    const access = await this.authorization.requireReadAccess(this.prisma, vendorId, user);

    if (cursor) {
      const cursorRow = await this.prisma.vendorMembership.findFirst({
        where: { id: cursor, vendorId },
        select: { id: true },
      });
      if (!cursorRow) throw new BadRequestException('Invalid membership cursor.');
    }

    const rows = await this.prisma.vendorMembership.findMany({
      where: { vendorId },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: memberSelect,
    });
    const hasMore = rows.length > limit;
    const items = (hasMore ? rows.slice(0, limit) : rows).map((row) => ({
      id: row.id,
      userId: row.userId,
      role: row.role,
      status: row.status,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      user: {
        id: row.user.id,
        firstName: row.user.firstName,
        lastName: row.user.lastName,
        ...(access.canSeeMemberEmails || row.userId === user.id ? { email: row.user.email } : {}),
      },
    }));

    return { items, nextCursor: hasMore ? items.at(-1)?.id ?? null : null };
  }

  async listMine(user: AuthenticatedUser, { limit, cursor }: ListVendorMembershipsDto) {
    if (cursor) {
      const cursorRow = await this.prisma.vendorMembership.findFirst({
        where: { id: cursor, userId: user.id, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!cursorRow) throw new BadRequestException('Invalid membership cursor.');
    }

    const rows = await this.prisma.vendorMembership.findMany({
      where: { userId: user.id, status: 'ACTIVE' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        role: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        vendor: { select: { id: true, businessName: true, displayName: true, status: true } },
      },
    });
    const hasMore = rows.length > limit;
    const items = (hasMore ? rows.slice(0, limit) : rows).map((row) => ({
      id: row.id,
      role: row.role,
      status: row.status,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      vendor: {
        id: row.vendor.id,
        name: row.vendor.displayName ?? row.vendor.businessName,
        status: row.vendor.status,
      },
    }));

    return { items, nextCursor: hasMore ? items.at(-1)?.id ?? null : null };
  }

  async add(vendorId: string, actor: AuthenticatedUser, input: AddVendorMemberDto) {
    try {
      return await this.withMutationRetry(() => this.prisma.$transaction(async (tx) => {
        const actorRole = await this.authorization.requireMutationVendor(tx, vendorId, actor);
        if (actorRole === 'STAFF' || (actorRole === 'MANAGER' && input.role !== 'STAFF')) {
          throw new ForbiddenException('This Vendor role cannot add the requested membership role.');
        }

        const targetUser = await tx.user.findUnique({
          where: { id: input.userId },
          select: { id: true, status: true, emailVerifiedAt: true },
        });
        if (!targetUser || targetUser.status !== 'ACTIVE' || !targetUser.emailVerifiedAt) {
          throw new NotFoundException('Eligible user not found.');
        }

        const membership = await tx.vendorMembership.create({
          data: {
            vendorId,
            userId: targetUser.id,
            createdByUserId: actor.id,
            role: input.role,
            status: 'ACTIVE',
          },
          select: mutationSelect,
        });
        return this.toMutationSummary(membership);
      }));
    } catch (error) {
      this.rethrowMappedDatabaseError(error, 'Membership already exists for this user and Vendor.');
    }
  }

  async reactivate(
    vendorId: string,
    membershipId: string,
    actor: AuthenticatedUser,
    input: ReactivateVendorMemberDto,
  ) {
    return this.withMutationRetry(() => this.prisma.$transaction(async (tx) => {
      const actorRole = await this.authorization.requireMutationVendor(tx, vendorId, actor);
      const target = await tx.vendorMembership.findFirst({
        where: { id: membershipId, vendorId },
        select: {
          ...mutationSelect,
          user: { select: { id: true, email: true, firstName: true, lastName: true, status: true, emailVerifiedAt: true } },
        },
      });
      if (!target) throw new NotFoundException('Vendor membership not found.');
      if (target.status === 'ACTIVE') throw new ConflictException('Membership is already active.');
      if (actorRole === 'STAFF') throw new ForbiddenException('STAFF cannot reactivate memberships.');
      if (actorRole === 'MANAGER' && target.role !== 'STAFF') {
        throw new ForbiddenException('MANAGER can reactivate STAFF memberships only.');
      }
      if (target.role === 'OWNER' && target.status === 'REMOVED' && input.confirmOwnerRestore !== true) {
        throw new ConflictException('Explicit OWNER restoration confirmation is required.');
      }
      if (target.user.status !== 'ACTIVE' || !target.user.emailVerifiedAt) {
        throw new NotFoundException('Eligible user not found.');
      }

      const updated = await tx.vendorMembership.update({
        where: { id: target.id },
        data: { status: 'ACTIVE' },
        select: mutationSelect,
      });
      return this.toMutationSummary(updated);
    }));
  }

  async changeRole(
    vendorId: string,
    membershipId: string,
    actor: AuthenticatedUser,
    input: ChangeVendorMemberRoleDto,
  ) {
    return this.withMutationRetry(() => this.prisma.$transaction(async (tx) => {
      const actorRole = await this.authorization.requireMutationVendor(tx, vendorId, actor);
      if (actorRole !== 'OWNER') throw new ForbiddenException('Only an OWNER can change membership roles.');

      const target = await this.findTarget(tx, vendorId, membershipId);
      if (target.userId === actor.id) throw new ForbiddenException('Members cannot change their own role.');
      if (target.status !== 'ACTIVE') throw new ConflictException('Only active memberships can change role.');
      if (target.role === input.role) throw new ConflictException('Membership already has the requested role.');

      const updated = await tx.vendorMembership.update({
        where: { id: target.id },
        data: { role: input.role },
        select: mutationSelect,
      });
      return this.toMutationSummary(updated);
    }));
  }

  async suspend(vendorId: string, membershipId: string, actor: AuthenticatedUser) {
    return this.withMutationRetry(() => this.prisma.$transaction(async (tx) => {
      const actorRole = await this.authorization.requireMutationVendor(tx, vendorId, actor);
      const target = await this.findTarget(tx, vendorId, membershipId);
      if (target.userId === actor.id) throw new ForbiddenException('Members cannot suspend themselves.');
      if (target.status !== 'ACTIVE') throw new ConflictException('Only active memberships can be suspended.');
      if (actorRole === 'MANAGER' && target.role !== 'STAFF') {
        throw new ForbiddenException('MANAGER can suspend STAFF memberships only.');
      }
      if (actorRole === 'STAFF') throw new ForbiddenException('STAFF cannot suspend memberships.');

      const updated = await tx.vendorMembership.update({
        where: { id: target.id },
        data: { status: 'SUSPENDED' },
        select: mutationSelect,
      });
      return this.toMutationSummary(updated);
    }));
  }

  async remove(vendorId: string, membershipId: string, actor: AuthenticatedUser) {
    return this.withMutationRetry(() => this.prisma.$transaction(async (tx) => {
      const actorRole = await this.authorization.requireMutationVendor(tx, vendorId, actor);
      const target = await this.findTarget(tx, vendorId, membershipId);
      if (target.status === 'REMOVED') throw new ConflictException('Membership is already removed.');
      const selfRemoval = target.userId === actor.id;
      if (actorRole === 'MANAGER' && !selfRemoval && target.role !== 'STAFF') {
        throw new ForbiddenException('MANAGER can remove other STAFF memberships only.');
      }
      if (actorRole === 'STAFF' && !selfRemoval) {
        throw new ForbiddenException('STAFF can remove only their own membership.');
      }

      const updated = await tx.vendorMembership.update({
        where: { id: target.id },
        data: { status: 'REMOVED' },
        select: mutationSelect,
      });
      return this.toMutationSummary(updated);
    }));
  }

  async transferOwnership(
    vendorId: string,
    previousOwnerMembershipId: string,
    actor: AuthenticatedUser,
    input: TransferVendorOwnershipDto,
  ) {
    return this.withMutationRetry(() => this.prisma.$transaction(async (tx) => {
      const actorRole = await this.authorization.requireMutationVendor(tx, vendorId, actor);
      if (actorRole !== 'OWNER') throw new ForbiddenException('Only an OWNER can transfer ownership.');

      const previousOwner = await this.findTarget(tx, vendorId, previousOwnerMembershipId);
      if (previousOwner.userId !== actor.id) {
        throw new ForbiddenException('An OWNER can transfer only their own membership.');
      }
      if (previousOwner.role !== 'OWNER' || previousOwner.status !== 'ACTIVE') {
        throw new ConflictException('The transferring membership must be an active OWNER.');
      }
      if (input.successorMembershipId === previousOwnerMembershipId) {
        throw new ConflictException('Ownership cannot be transferred to the same membership.');
      }

      const successor = await this.findTarget(tx, vendorId, input.successorMembershipId);
      if (successor.status !== 'ACTIVE') {
        throw new ConflictException('The successor membership must be active.');
      }
      const successorUser = await tx.user.findUnique({
        where: { id: successor.userId },
        select: { status: true, emailVerifiedAt: true },
      });
      if (!successorUser || successorUser.status !== 'ACTIVE' || !successorUser.emailVerifiedAt) {
        throw new ConflictException('The successor must belong to an eligible user.');
      }

      const promoted = await tx.vendorMembership.update({
        where: { id: successor.id },
        data: { role: 'OWNER' },
        select: mutationSelect,
      });
      const demoted = await tx.vendorMembership.update({
        where: { id: previousOwner.id },
        data: { role: input.previousOwnerRole },
        select: mutationSelect,
      });
      return {
        previousOwner: this.toMutationSummary(demoted),
        successor: this.toMutationSummary(promoted),
      };
    }));
  }

  private async findTarget(
    tx: Prisma.TransactionClient,
    vendorId: string,
    membershipId: string,
  ) {
    const target = await tx.vendorMembership.findFirst({
      where: { id: membershipId, vendorId },
      select: { id: true, userId: true, role: true, status: true },
    });
    if (!target) throw new NotFoundException('Vendor membership not found.');
    return target;
  }

  private async withMutationRetry<T>(operation: () => Promise<T>): Promise<T> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await operation();
      } catch (error) {
        if (isRetryableTransactionError(error) && attempt < maxAttempts) continue;
        if (isRetryableTransactionError(error)) {
          throw new ConflictException('Membership changed concurrently. Retry the request.');
        }
        if (isOwnerInvariantFailure(error)) {
          throw new ConflictException('The change must leave at least one active Vendor OWNER.');
        }
        throw error;
      }
    }
    throw new ConflictException('Membership changed concurrently. Retry the request.');
  }

  private rethrowMappedDatabaseError(error: unknown, duplicateMessage: string): never {
    if (error instanceof ConflictException || error instanceof ForbiddenException || error instanceof NotFoundException) {
      throw error;
    }
    if (databaseErrorCode(error) === 'P2002') {
      throw new ConflictException(duplicateMessage);
    }
    if (isOwnerInvariantFailure(error)) {
      throw new ConflictException('The change must leave at least one active Vendor OWNER.');
    }
    throw error;
  }

  private toMutationSummary(row: {
    id: string;
    vendorId: string;
    userId: string;
    role: VendorMembershipRole;
    status: string;
    createdAt: Date;
    updatedAt: Date;
    user: { id: string; email: string; firstName: string; lastName: string };
  }) {
    return {
      id: row.id,
      vendorId: row.vendorId,
      userId: row.userId,
      role: row.role,
      status: row.status,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      user: row.user,
    };
  }
}

function databaseErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const value = error as { code?: unknown; meta?: { code?: unknown }; cause?: { code?: unknown } };
  if (typeof value.meta?.code === 'string' && /^\d{5}$/.test(value.meta.code)) return value.meta.code;
  if (typeof value.code === 'string') return value.code;
  if (typeof value.meta?.code === 'string') return value.meta.code;
  if (typeof value.cause?.code === 'string') return value.cause.code;
  return undefined;
}

function isRetryableTransactionError(error: unknown): boolean {
  return databaseErrorCode(error) === 'P2034'
    || databaseErrorCode(error) === '40001'
    || databaseErrorCode(error) === '40P01';
}

function isOwnerInvariantFailure(error: unknown): boolean {
  const code = databaseErrorCode(error);
  if (code === '23514') return true;
  if (!error || typeof error !== 'object') return false;
  const value = error as { message?: unknown; meta?: { database_error?: unknown; message?: unknown } };
  const detail = [value.message, value.meta?.database_error, value.meta?.message]
    .filter((entry): entry is string => typeof entry === 'string')
    .join(' ');
  return detail.includes('A Vendor must retain at least one active OWNER');
}
