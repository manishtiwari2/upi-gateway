import { Controller, HttpCode, Param, Post, Req, UnauthorizedException, type RawBodyRequest } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { CallbacksService } from './callbacks.service';

/** Providers expect a 2xx within a few seconds; confirmation continues in the background after this. */
const RESPONSE_BUDGET_MS = 2_500;

/**
 * Public provider callbacks: POST /v1/callbacks/:provider/:token, where the
 * token comes from the callback URL shown in the merchant's payment account.
 */
@Controller('callbacks')
export class CallbacksController {
  constructor(private readonly callbacks: CallbacksService) {}

  @Post(':provider/:token')
  @HttpCode(200)
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async receive(
    @Param('provider') provider: string,
    @Param('token') token: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      headers[name.toLowerCase()] = Array.isArray(value) ? value[0] : value;
    }

    const work = this.callbacks.handle(provider, token, req.rawBody ?? Buffer.alloc(0), headers);
    work.catch(() => undefined); // handle() already logs; this only prevents an unhandled rejection
    const outcome = await Promise.race([
      work,
      new Promise<'accepted'>((resolve) => setTimeout(() => resolve('accepted'), RESPONSE_BUDGET_MS).unref()),
    ]);

    // Same body whether or not the order exists; only a failed origin check differs.
    if (outcome === 'unauthorized') throw new UnauthorizedException();
    return { received: true };
  }
}
