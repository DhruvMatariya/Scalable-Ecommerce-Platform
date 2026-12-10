import arcjet, { detectBot, slidingWindow } from '@arcjet/node';

export function createArcjetClient(key: string) {
  return arcjet({
    key,
    rules: [
      slidingWindow({
        mode: 'DRY_RUN',
        max: 10,
        interval: 60,
      }),
      detectBot({
        mode: 'DRY_RUN',
        // Keep common, useful automated clients out of a future deny list.
        // DRY_RUN currently records matches without blocking anyone.
        allow: [
          'CATEGORY:SEARCH_ENGINE',
          'CATEGORY:MONITOR',
          'CATEGORY:PREVIEW',
        ],
      }),
    ],
  });
}

