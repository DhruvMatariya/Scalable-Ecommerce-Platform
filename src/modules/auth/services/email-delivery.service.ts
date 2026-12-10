import { Injectable } from '@nestjs/common';

export abstract class VerificationEmailDelivery {
  abstract readonly configured: boolean;
  abstract sendVerificationLink(email: string, link: string): Promise<void>;

  getDevelopmentLink(_email: string): string | undefined {
    return undefined;
  }
}

@Injectable()
export class DevelopmentEmailDelivery extends VerificationEmailDelivery {
  readonly configured = true;
  private readonly links = new Map<string, string>();

  async sendVerificationLink(email: string, link: string): Promise<void> {
    this.links.set(email, link);
  }

  override getDevelopmentLink(email: string): string | undefined {
    return this.links.get(email);
  }
}

@Injectable()
export class UnconfiguredEmailDelivery extends VerificationEmailDelivery {
  readonly configured = false;

  async sendVerificationLink(): Promise<void> {
    throw new Error('Email delivery provider is not configured.');
  }
}
