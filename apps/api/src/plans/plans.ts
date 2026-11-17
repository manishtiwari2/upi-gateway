import { PLAN_IDS, type PlanId } from '@upi/shared';

export interface PlanLimits {
  /** Live orders created per calendar month (India time). Sandbox orders are not counted. */
  liveOrdersPerMonth: number;
  /** Webhook endpoints in total, live and sandbox together. */
  webhookEndpoints: number;
  /** People with access to the merchant, plus invites that are still open. */
  teamMembers: number;
  /** Payment accounts that are active. */
  paymentAccounts: number;
  /** Merchant API requests per minute, per API key (live and sandbox keys each have their own count). */
  apiRequestsPerMinute: number;
}

export interface Plan {
  id: PlanId;
  name: string;
  limits: PlanLimits;
}

/**
 * The plans. This file is the only place that holds the numbers.
 *
 * No money is collected yet: an admin sets a merchant's plan. To bill later, add a payment step that writes
 * `Subscription.plan` (and the period) when a charge succeeds, and keep every limit check as it is: the checks
 * read the plan, not how it was paid for. See docs/dashboard.md.
 */
export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: 'free',
    name: 'Free',
    limits: {
      liveOrdersPerMonth: 200,
      webhookEndpoints: 2,
      teamMembers: 2,
      paymentAccounts: 2,
      apiRequestsPerMinute: 60,
    },
  },
  starter: {
    id: 'starter',
    name: 'Starter',
    limits: {
      liveOrdersPerMonth: 2_000,
      webhookEndpoints: 5,
      teamMembers: 5,
      paymentAccounts: 5,
      apiRequestsPerMinute: 300,
    },
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    limits: {
      liveOrdersPerMonth: 20_000,
      webhookEndpoints: 10,
      teamMembers: 15,
      paymentAccounts: 10,
      apiRequestsPerMinute: 1_200,
    },
  },
};

export const DEFAULT_PLAN: PlanId = 'free';

/** A stored plan name we do not know (a typo, a retired plan) is treated as the free plan, never as unlimited. */
export function planFromName(name: string | null | undefined): Plan {
  return (PLAN_IDS as readonly string[]).includes(name ?? '') ? PLANS[name as PlanId] : PLANS[DEFAULT_PLAN];
}
