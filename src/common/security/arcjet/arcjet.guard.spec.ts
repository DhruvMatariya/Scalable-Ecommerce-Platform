import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ArcjetGuard } from './arcjet.guard.js';
import { ARCJET_RULES } from './arcjet.constants.js';

function createContext(request: object) {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => 'handler',
    getClass: () => 'controller',
  } as never;
}

const noRouteRules = { getAllAndOverride: () => undefined };

describe('ArcjetGuard', () => {
  it('allows the request for DRY_RUN decisions', async () => {
    const request = { method: 'GET', url: '/api/v1/health', headers: {} };
    const evaluate = vi.fn().mockResolvedValue({ isDenied: () => false });
    const guard = new ArcjetGuard({ evaluate } as never, noRouteRules as never);

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true);
    expect(evaluate).toHaveBeenCalledWith(request, undefined);
  });

  it('allows requests when Arcjet is unavailable', async () => {
    const guard = new ArcjetGuard(
      { evaluate: vi.fn().mockResolvedValue(undefined) } as never,
      noRouteRules as never,
    );

    await expect(guard.canActivate(createContext({}))).resolves.toBe(true);
  });

  it('maps rate limit decisions to 429 and other denials to 403 for future LIVE policies', async () => {
    const limited = new ArcjetGuard({
      evaluate: vi.fn().mockResolvedValue({
        isDenied: () => true,
        reason: { isRateLimit: () => true },
      }),
    } as never, noRouteRules as never);
    const denied = new ArcjetGuard({
      evaluate: vi.fn().mockResolvedValue({
        isDenied: () => true,
        reason: { isRateLimit: () => false },
      }),
    } as never, noRouteRules as never);

    await expect(limited.canActivate(createContext({}))).rejects.toMatchObject({ status: 429 });
    await expect(denied.canActivate(createContext({}))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('passes route-specific policies from ArcjetRules to the service', async () => {
    const policy = {};
    const evaluate = vi.fn().mockResolvedValue({ isDenied: () => false });
    const reflector = {
      getAllAndOverride: vi.fn((key: string) => key === ARCJET_RULES ? [policy] : undefined),
    };
    const guard = new ArcjetGuard({ evaluate } as never, reflector as never);

    await expect(guard.canActivate(createContext({ method: 'POST', url: '/login' }))).resolves.toBe(true);
    expect(evaluate).toHaveBeenCalledWith(
      { method: 'POST', url: '/login' },
      [policy],
    );
  });
});
