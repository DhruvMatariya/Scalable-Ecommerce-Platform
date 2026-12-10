import { beforeEach, describe, expect, it, vi } from 'vitest';

const { arcjetMock, slidingWindowMock, detectBotMock } = vi.hoisted(() => ({
  arcjetMock: vi.fn(() => ({ protect: vi.fn() })),
  slidingWindowMock: vi.fn((options) => ({ type: 'slidingWindow', options })),
  detectBotMock: vi.fn((options) => ({ type: 'detectBot', options })),
}));

vi.mock('@arcjet/node', () => ({
  default: arcjetMock,
  slidingWindow: slidingWindowMock,
  detectBot: detectBotMock,
}));

import { createArcjetClient } from './arcjet.client.js';

describe('createArcjetClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates one client with a dry-run 10 per 60 second limit and bot detection', () => {
    const client = createArcjetClient('test-key');

    expect(client).toBeDefined();
    expect(arcjetMock).toHaveBeenCalledWith({
      key: 'test-key',
      rules: [
        { type: 'slidingWindow', options: { mode: 'DRY_RUN', max: 10, interval: 60 } },
        {
          type: 'detectBot',
          options: {
            mode: 'DRY_RUN',
            allow: ['CATEGORY:SEARCH_ENGINE', 'CATEGORY:MONITOR', 'CATEGORY:PREVIEW'],
          },
        },
      ],
    });
  });
});

