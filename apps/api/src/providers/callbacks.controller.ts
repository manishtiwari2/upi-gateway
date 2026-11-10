import {
  Controller,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CallbacksService, type CallbackOutcome } from './callbacks.service';

/** Providers expect a 2xx within a few seconds; confirmation continues in the background after this. */
const RESPONSE_BUDGET_MS = 2_500;

/**
 * Public provider callbacks: POST /v1/callbacks/:provider/:token, where the
 * token comes from the callback URL shown in the merchant's payment account.
 *
 * Server-to-server webhooks get `{ received: true }`. Where the callback is the
 * customer's own browser (Paytm posts a form), the browser is sent back to our
 * pay page with a 303 redirect.
 */
@Controller('callbacks')
export class CallbacksController {
  private readonly webUrl: string;

  constructor(
    private readonly callbacks: CallbacksService,
    config: ConfigService,
  ) {
    this.webUrl = String(config.get('PUBLIC_WEB_URL') ?? 'http://localhost:3000').replace(/\/$/, '');
  }

  @Post(':provider/:token')
  @HttpCode(200)
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async receive(
    @Param('provider') provider: string,
    @Param('token') token: string,
    @Req() req: RawBodyRequest<Request>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      headers[name.toLowerCase()] = Array.isArray(value) ? value[0] : value;
    }

    const work = this.callbacks.handle(provider, token, req.rawBody ?? Buffer.alloc(0), headers);
    work.catch(() => undefined); // handle() already logs; this only prevents an unhandled rejection
    const accepted: CallbackOutcome = { result: 'accepted', redirectOrderNo: null };
    const outcome = await Promise.race([
      work,
      new Promise<CallbackOutcome>((resolve) => setTimeout(() => resolve(accepted), RESPONSE_BUDGET_MS).unref()),
    ]);

    // Same body whether or not the order exists; only a failed origin check differs.
    if (outcome.result === 'unauthorized') throw new UnauthorizedException();
    if (outcome.redirectOrderNo) {
      res
        .status(303)
        .setHeader('Location', `${this.webUrl}/pay/${encodeURIComponent(outcome.redirectOrderNo)}?returned=1`);
      return undefined;
    }
    return { received: true };
  }
}
