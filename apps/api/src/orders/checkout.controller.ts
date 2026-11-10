import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { simulatePaymentSchema, submitUtrSchema, type SimulatePaymentInput, type SubmitUtrInput } from '@upi/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CheckoutService } from './checkout.service';

const perMinute = (limit: number) => ({ default: { limit, ttl: 60_000 } });

/** Public endpoints behind the /pay/:orderNo page. No authentication. */
@Controller('checkout')
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  /** The page polls this every few seconds while the order is pending. */
  @Get(':orderNo')
  @Throttle(perMinute(60))
  view(@Param('orderNo') orderNo: string) {
    return this.checkout.view(orderNo);
  }

  /** Gateway orders: returns the provider's hosted checkout (reusing a valid session). */
  @Post(':orderNo/start')
  @HttpCode(200)
  @Throttle(perMinute(10))
  start(@Param('orderNo') orderNo: string) {
    return this.checkout.start(orderNo);
  }

  @Post(':orderNo/utr')
  @HttpCode(200)
  @Throttle(perMinute(10))
  submitUtr(@Param('orderNo') orderNo: string, @Body(new ZodValidationPipe(submitUtrSchema)) body: SubmitUtrInput) {
    return this.checkout.submitUtr(orderNo, body.utr);
  }

  @Post(':orderNo/simulate')
  @HttpCode(200)
  @Throttle(perMinute(20))
  simulate(
    @Param('orderNo') orderNo: string,
    @Body(new ZodValidationPipe(simulatePaymentSchema)) body: SimulatePaymentInput,
  ) {
    return this.checkout.simulate(orderNo, body);
  }
}
