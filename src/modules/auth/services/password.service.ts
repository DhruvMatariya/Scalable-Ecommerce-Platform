import { Injectable, OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { argon2id, hash, verify, type HashOptions } from 'argon2';

const ARGON2_OPTIONS: HashOptions = {
  type: argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

@Injectable()
export class PasswordService implements OnModuleInit {
  private dummyHashPromise?: Promise<string>;

  async onModuleInit(): Promise<void> {
    await this.getDummyHash();
  }

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  async verify(password: string, storedHash: string | null | undefined): Promise<boolean> {
    const encoded = storedHash ?? await this.getDummyHash();
    const matches = await verify(encoded, password).catch(() => false);
    return Boolean(storedHash) && matches;
  }

  private getDummyHash(): Promise<string> {
    this.dummyHashPromise ??= hash(
      randomBytes(32).toString('base64url'),
      ARGON2_OPTIONS,
    );
    return this.dummyHashPromise;
  }
}
