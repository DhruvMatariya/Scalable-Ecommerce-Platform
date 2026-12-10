import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PermissionsGuard } from './permissions.guard.js';
import { RolesGuard } from './roles.guard.js';

function contextFor(user?: { roles: string[]; permissions: string[] }) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => 'handler',
    getClass: () => 'controller',
  } as unknown as ExecutionContext;
}

describe('RBAC guards', () => {
  it('allows a user matching any one of multiple required roles', () => {
    const reflector = { getAllAndOverride: vi.fn(() => ['CUSTOMER', 'SELLER']) };
    const guard = new RolesGuard(reflector as never);

    expect(guard.canActivate(contextFor({ roles: ['SELLER'], permissions: [] }))).toBe(true);
  });

  it('rejects users without any required role', () => {
    const reflector = { getAllAndOverride: vi.fn(() => ['ADMIN']) };
    const guard = new RolesGuard(reflector as never);

    expect(() => guard.canActivate(contextFor({ roles: ['CUSTOMER'], permissions: ['role:manage'] })))
      .toThrow(ForbiddenException);
  });

  it('requires every permission explicitly, regardless of role name', () => {
    const reflector = { getAllAndOverride: vi.fn(() => ['role:manage', 'user:manage']) };
    const guard = new PermissionsGuard(reflector as never);

    expect(() => guard.canActivate(contextFor({ roles: ['ADMIN'], permissions: ['user:manage'] })))
      .toThrow(ForbiddenException);
    expect(guard.canActivate(contextFor({ roles: ['CUSTOMER', 'ADMIN'], permissions: ['role:manage', 'user:manage'] })))
      .toBe(true);
  });

  it('passes unannotated routes without a database lookup', () => {
    const reflector = { getAllAndOverride: vi.fn(() => undefined) };
    const guard = new PermissionsGuard(reflector as never);

    expect(guard.canActivate(contextFor())).toBe(true);
  });
});
