import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ArcjetNode, ArcjetNodeRequest } from '@arcjet/node';
import type { ArcjetRule } from 'arcjet';
import { ARCJET_CLIENT } from './arcjet.constants.js';

@Injectable()
export class ArcjetService {
  private readonly logger = new Logger(ArcjetService.name);

  constructor(
    @Inject(ARCJET_CLIENT)
    private readonly client: ArcjetNode<{}> | null,
  ) {}

  async evaluate(
    request: ArcjetNodeRequest,
    policies?: ArcjetRule[],
  ) {
    if (!this.client) return undefined;

    try {
      const client = policies?.length
        ? this.client.withRule(policies)
        : this.client;
      return await client.protect(request);
    } catch {
      // Keep request details and SDK errors out of logs; they may contain sensitive data.
      this.logger.warn('Arcjet evaluation failed; allowing the request.');
      return undefined;
    }
  }
}

