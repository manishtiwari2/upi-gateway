import { BadRequestException, ConflictException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { Environment, Prisma } from '@prisma/client';
import { sha256Hex } from '../common/crypto';
import { isUniqueViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';

const KEY_RE = /^[\x21-\x7e]{1,255}$/; // printable ASCII, no spaces

export type IdempotencyStart =
  | { kind: 'new'; recordId: string }
  | { kind: 'replay'; statusCode: number; body: unknown };

/** JSON with sorted object keys, so the same body hashes the same in any key order. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Idempotency-Key support for POST requests. Only successful responses are
 * stored; on failure the key is released so the client can retry.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  async begin(merchantId: string, environment: Environment, key: string, body: unknown): Promise<IdempotencyStart> {
    if (!KEY_RE.test(key)) {
      throw new BadRequestException('Idempotency-Key must be 1-255 printable characters.');
    }
    const scopedKey = `${environment}:${key}`;
    const requestHash = sha256Hex(stableStringify(body));

    try {
      const record = await this.prisma.idempotencyKey.create({
        data: { merchantId, key: scopedKey, requestHash },
      });
      return { kind: 'new', recordId: record.id };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    const existing = await this.prisma.idempotencyKey.findUnique({
      where: { merchantId_key: { merchantId, key: scopedKey } },
    });
    if (!existing) {
      // Released between our insert and read; ask the client to retry.
      throw new ConflictException('A request with this Idempotency-Key just finished. Retry the request.');
    }
    if (existing.requestHash !== requestHash) {
      throw new UnprocessableEntityException('This Idempotency-Key was already used with a different request body.');
    }
    if (existing.responseCode == null) {
      throw new ConflictException('A request with this Idempotency-Key is still in progress.');
    }
    return { kind: 'replay', statusCode: existing.responseCode, body: existing.responseBody };
  }

  async complete(recordId: string, statusCode: number, body: unknown): Promise<void> {
    await this.prisma.idempotencyKey.update({
      where: { id: recordId },
      data: { responseCode: statusCode, responseBody: body as Prisma.InputJsonValue },
    });
  }

  async release(recordId: string): Promise<void> {
    await this.prisma.idempotencyKey.deleteMany({ where: { id: recordId } });
  }
}
