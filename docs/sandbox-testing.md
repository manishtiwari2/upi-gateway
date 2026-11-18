# Testing payment gateways in their sandboxes

Run this once per gateway before launch, and again after changing provider code. The provider code has only run
against mocks so far (see "Not verified against real provider accounts" in
[phase-3-providers.md](phase-3-providers.md)).

## Two kinds of "sandbox"

| What                       | How                                                          | Money                 |
| -------------------------- | ------------------------------------------------------------ | --------------------- |
| Our sandbox (`test_` keys) | Orders start with `TST`; the pay page has **Mark as paid**   | None, no provider     |
| Provider test mode         | A gateway payment account with **Test mode** on, `live_` key | Provider's test money |

Gateway accounts are live accounts. So to reach a provider's sandbox you need an approved merchant, a `live_` API
key, and a gateway account created with `test_mode: true`. The account then calls the provider's sandbox or staging
hosts. Test mode cannot be switched while the account has open orders.

## Setup

1. Run the full stack (api, worker, web) on a public https URL. Providers must reach `PUBLIC_API_URL`. A staging
   deploy from [deploy.md](deploy.md) works; a tunnel to localhost also works.
2. Sign up, verify the email, and approve the merchant from `/admin` (needs an admin with 2FA).
3. Create a `live_` API key and a webhook endpoint. Keep the webhook delivery log open.
4. Add the gateway account with the provider's **test** credentials and `test_mode: true`.
5. Paste the account's callback URL into the provider's test dashboard (PhonePe, Razorpay). Paytm and Cashfree get it
   with each order.

## Checks for every gateway

For each, create an order with the `live_` key and pay it with the provider's test UPI or test card.

1. **Paid**: the order becomes `PAID`, one `order.paid` webhook is delivered, and the amount matches to the paisa.
2. **Customer closes the tab after paying**: the order still becomes `PAID` through the status poller (worker).
3. **Failed or cancelled payment**: the order stays `PENDING`, then becomes `EXPIRED`.
4. **Refund** (full, then partial on a new order): reaches `PROCESSED`, with one webhook each.
5. **Late payment**: pay just after the order expires. It becomes `PAID` with an `order.late_payment` audit row.
6. **Logs**: no `ACTION NEEDED` lines, and no credentials or full provider payloads.

## Open questions to answer per gateway

- **Razorpay**: does hosted checkout work without `prefill`? Is the `rzp_test_` / `rzp_live_` key check right?
  Is auto-capture on?
- **Cashfree**: is `customer_phone` required? Is a 15 minute `order_expiry_time` accepted? Is `is_captured` always
  sent? Is the merchant domain whitelisted for the SDK?
- **Paytm**: is the callback `TXNDATE` in IST? Which refund result codes appear?
- **PhonePe**: what does the refund API answer for a duplicate `merchantRefundId`?

Write each answer into [phase-3-providers.md](phase-3-providers.md) and remove it from the "Not verified" list.
