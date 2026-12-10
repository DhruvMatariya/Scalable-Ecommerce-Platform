import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  it('hashes using Argon2id and verifies without exposing plaintext', async () => {
    const module = await Test.createTestingModule({ providers: [PasswordService] }).compile();
    const passwords = module.get(PasswordService);
    await passwords.onModuleInit();

    const hash = await passwords.hash('StrongPassword123!');

    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(passwords.verify('StrongPassword123!', hash)).resolves.toBe(true);
    await expect(passwords.verify('WrongPassword123!', hash)).resolves.toBe(false);
    await expect(passwords.verify('anything', undefined)).resolves.toBe(false);
    expect(hash).not.toContain('StrongPassword123!');
    await module.close();
  });
});
