import { Controller, Get } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PLAN_IDS } from '@upi/shared';
import { toPublicPlan } from './plan.mapper';
import { PLANS } from './plans';

/** Public, no auth: the marketing site's pricing section reads the plans from here so plans.ts stays the only source. */
@Controller('plans')
export class PlansController {
  @Get()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  list() {
    return { data: PLAN_IDS.map((id) => toPublicPlan(PLANS[id])) };
  }
}
