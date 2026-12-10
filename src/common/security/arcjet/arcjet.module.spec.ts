import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { createArcjetClientFromConfig } from './arcjet.module.js';
import { createArcjetClient } from './arcjet.client.js';

vi.mock('./arcjet.client.js', () => ({
  createArcjetClient: vi.fn(() => ({ protect: vi.fn() })),
}));

describe('Arcjet configuration', () => {
  it('disables Arcjet and warns when ARCJET_KEY is missing', () => {
    const config = { get: vi.fn(() => undefined) } as unknown as ConfigService;
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(createArcjetClientFromConfig(config)).toBeNull();
    expect(createArcjetClient).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('ARCJET_KEY is not configured; Arcjet is disabled.');
    warn.mockRestore();
  });

  it('initializes Arcjet with the configured key', () => {
    const config = {
      get: vi.fn(() => '  test-key  '),
    } as unknown as ConfigService;

    expect(createArcjetClientFromConfig(config)).toBeDefined();
    expect(createArcjetClient).toHaveBeenCalledWith('test-key');
  });
});

