import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { ArcjetNode } from '@arcjet/node';
import { ArcjetService } from './arcjet.service.js';

describe('ArcjetService', () => {
  it('evaluates the incoming request with Arcjet', async () => {
    const decision = { isDenied: () => false };
    const protect = vi.fn().mockResolvedValue(decision);
    const client = { protect } as unknown as ArcjetNode<Record<string, never>>;
    const service = new ArcjetService(client);
    const request = { method: 'GET', url: '/api/v1/health', headers: {} };

    await expect(service.evaluate(request)).resolves.toBe(decision);
    expect(protect).toHaveBeenCalledWith(request);
  });

  it('adds route-specific rules to the shared client when supplied', async () => {
    const decision = { isDenied: () => false };
    const protect = vi.fn().mockResolvedValue(decision);
    const routeClient = { protect };
    const withRule = vi.fn(() => routeClient);
    const service = new ArcjetService({ withRule } as unknown as ArcjetNode<Record<string, never>>);
    const policy = {} as never;
    const request = { method: 'POST', url: '/api/v1/auth/login', headers: {} };

    await expect(service.evaluate(request, [policy])).resolves.toBe(decision);
    expect(withRule).toHaveBeenCalledWith([policy]);
    expect(protect).toHaveBeenCalledWith(request);
  });

  it('passes through when Arcjet is not configured', async () => {
    const service = new ArcjetService(null);

    await expect(service.evaluate({ method: 'GET', url: '/', headers: {} })).resolves.toBeUndefined();
  });

  it('fails open without logging request details when evaluation throws', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = new ArcjetService({
      protect: vi.fn().mockRejectedValue(new Error('sensitive detail')),
    } as unknown as ArcjetNode<Record<string, never>>);

    await expect(service.evaluate({ method: 'POST', url: '/private', headers: {} })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('Arcjet evaluation failed; allowing the request.');
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('sensitive detail'));
    warn.mockRestore();
  });
});

