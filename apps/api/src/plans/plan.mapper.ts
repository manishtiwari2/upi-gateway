import type { PublicPlan } from '@upi/shared';
import type { Plan } from './plans';

/** Public view of a plan: the name and limits only, in the API's snake_case. */
export function toPublicPlan(plan: Plan): PublicPlan {
  return {
    id: plan.id,
    name: plan.name,
    limits: {
      live_orders_per_month: plan.limits.liveOrdersPerMonth,
      webhook_endpoints: plan.limits.webhookEndpoints,
      team_members: plan.limits.teamMembers,
      payment_accounts: plan.limits.paymentAccounts,
    },
  };
}
