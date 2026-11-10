import { Global, Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decryptJson, encryptJson, parseEncryptionKey } from './encryption';

/**
 * Encrypts and decrypts provider credentials. The key is validated when the
 * app starts, so a missing or malformed key stops the API instead of failing
 * on the first merchant request.
 */
@Injectable()
export class CredentialsCipher {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    this.key = parseEncryptionKey(config.get<string>('CREDENTIALS_ENCRYPTION_KEY'));
  }

  encrypt(value: unknown): string {
    return encryptJson(value, this.key);
  }

  decrypt<T>(payload: string): T {
    return decryptJson<T>(payload, this.key);
  }
}

@Global()
@Module({ providers: [CredentialsCipher], exports: [CredentialsCipher] })
export class CommonModule {}
