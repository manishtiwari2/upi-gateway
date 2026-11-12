# Dashboard, accounts and plans (Phase 5)

The web app (`apps/web`) is where merchants and platform admins work. This page covers how login works, what each page
does, who may do what, and the plan limits.

## How login works

- **Sessions, not JWTs.** Login returns a random 32-byte token. Only its SHA-256 is stored (`Session` table). A session
  lasts 7 days in total and ends after 12 hours without use. `lastSeenAt` is written at most once a minute. Logging out,
  "log out other devices", changing the password and resetting it all revoke sessions. The API accepts
  `Authorization: Bearer <session token>`.
- **The browser never sees the token.** The Next.js server sets it in an httpOnly, `SameSite=Lax` cookie (`Secure` and
  `__Host-` prefixed when `PUBLIC_WEB_URL` is https). Server components and server actions call the API with it.
  Every mutation is a server action that checks that `Origin` matches the host. `middleware.ts` sends signed-out visitors
  to `/login` and gives each page a nonce-based Content-Security-Policy.
- **Active merchant.** One user can belong to several merchants. `Session.activeMerchantId` decides which one a session acts
  for; `POST /v1/auth/switch-merchant` changes it (only to one the user belongs to).
- **Email.** Verification, password reset and team invites use one-time links: 32 random bytes, only the SHA-256 stored,
  single use (consumed by one conditional update, so a parallel second use fails). They expire after 24 hours (verify),
  30 minutes (reset) and 7 days (invite). Asking for a reset always gets the same answer, whether or not the address has
  an account. In development, tests and CI, mail goes to Mailpit (http://localhost:8025).
- **Two-factor authentication (TOTP).** Setup shows a QR code, then a code from the app confirms it and 10 recovery codes
  are shown once (stored hashed, each works once). Logging in with 2FA gives a 5-minute challenge, then a session after a
  valid code. A TOTP code cannot be used twice. 5 wrong codes per 15 minutes per user lock further tries. Turning 2FA off
  needs the password and a current code. Platform admins must have 2FA on and be in a session opened with a code.
- **Verified email.** A merchant needs at least one owner with a verified email before it can get live API keys or be
  approved.

## Running behind a proxy (required in production)

Dashboard pages call the API from the Next.js server, so without help every login, sign-up, password reset and 2FA
call reaches the API from that one server's address, and the API's per-address limit on those routes (10 a minute)
becomes one shared limit for all users. To avoid that:

1. Put both the web app and the API behind a reverse proxy you control, and have it **overwrite** `X-Forwarded-For`
   with the real visitor address (never append to a value sent by the visitor).
2. Set `TRUST_PROXY` on the API to the number of proxies in front of it (usually `1`). The web server passes the
   visitor's `X-Forwarded-For` on to the API, and the API then limits by the real visitor address and records it in
   "where you are logged in".
3. Never set `TRUST_PROXY` if the API or the web app can be reached directly from the internet without that proxy:
   anyone could then send a fake `X-Forwarded-For` and get a fresh limit on every request.

Known limits of this setup: password guesses are limited per address, not per account (only 2FA codes are limited
per account), and a stolen owner session can refund gateway orders without a second check. Both are accepted for now.

## First admin

Admins are made by hand: `npx pnpm@10.34.9 --filter @upi/api make-admin you@example.com` (add `--remove` to undo). They
then turn on 2FA on the Account page; `/admin` opens after that.

## Pages

| Page                                                                      | Who                                     | What it does                                                                                          |
| ------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `/login`, `/signup`, `/2fa`                                               | everyone                                | Log in, create an account, enter a 2FA code                                                           |
| `/verify-email`, `/forgot-password`, `/reset-password`, `/invite/[token]` | everyone                                | Pages behind the links in emails. Verifying asks for a click, so mail scanners cannot use the link up |
| `/dashboard`                                                              | all roles                               | Today's and this month's paid totals, pending orders, UTRs waiting for review, failed webhook events  |
| `/dashboard/orders`, `/orders/[orderNo]`                                  | all roles                               | Search and filter, timeline, approve or reject a UTR, refund                                          |
| `/dashboard/payment-accounts`                                             | owner, developer (view); owner (change) | Manual UPI and gateway accounts, replace credentials, default, active, daily limit, callback URL      |
| `/dashboard/api-keys`                                                     | owner, developer                        | Create (secret shown once), list, revoke                                                              |
| `/dashboard/webhooks`, `/webhooks/events`                                 | owner, developer                        | Endpoints, rotate secret, send test, event log, delivery attempts, resend                             |
| `/dashboard/settings`                                                     | owner, developer                        | Rotation mode and redirect domains; only an owner can rename the business                             |
| `/dashboard/team`                                                         | owner                                   | Invite by email and role, change roles, remove members, withdraw invites                              |
| `/dashboard/plan`                                                         | all roles                               | Usage against the limits of the plan                                                                  |
| `/dashboard/account`                                                      | all roles                               | Profile, password, sessions, 2FA, leave the business                                                  |
| `/admin`, `/admin/merchants/[id]`, `/admin/audit-logs`                    | platform admin + 2FA                    | Review and approve or suspend merchants (reason required), change plan, read the audit log            |

## Roles

| Action                                           | Owner | Developer | Support |
| ------------------------------------------------ | ----- | --------- | ------- |
| Overview, orders (list and detail), plan         | yes   | yes       | yes     |
| Approve or reject a UTR                          | yes   | no        | yes     |
| Refund a gateway order                           | yes   | no        | no      |
| Payment accounts: view                           | yes   | yes       | no      |
| Payment accounts: add, edit, replace credentials | yes   | no        | no      |
| API keys                                         | yes   | yes       | no      |
| Webhook endpoints, events, resend                | yes   | yes       | no      |
| Settings (rotation, redirect domains)            | yes   | yes       | no      |
| Business name                                    | yes   | no        | no      |
| Team: members, invites, roles, remove            | yes   | no        | no      |
| Leave the business (not as the last owner)       | yes   | yes       | yes     |
| Own account: profile, password, sessions, 2FA    | yes   | yes       | yes     |

The pages hide what a role cannot use, and the API refuses the same requests, so a hidden link is never the only
protection. The last owner of a merchant can never be removed, demoted or leave.

## Plans and limits

No money is collected yet. An admin sets a merchant's plan (`PATCH /v1/admin/merchants/:id/plan`, audited). Every new
merchant starts on `free`. The numbers live in one file, `apps/api/src/plans/plans.ts`.

| Plan    | Live orders / month (India time) | Webhook endpoints (total) | Team members + open invites | Active payment accounts |
| ------- | -------------------------------- | ------------------------- | --------------------------- | ----------------------- |
| free    | 200                              | 2                         | 2                           | 2                       |
| starter | 2,000                            | 5                         | 5                           | 5                       |
| pro     | 20,000                           | 10                        | 15                          | 10                      |

Sandbox orders are never counted. Each limit is checked in the same database transaction that creates the thing, after
taking the merchant row lock, so two requests at the limit cannot both get in. A refused request gets `422` with
`code: "plan_limit_reached"`. The older cap of 5 webhook endpoints per environment still applies on top.

### How paid billing would plug in later

Keep every limit check as it is: they read `Subscription.plan` and do not care how it was paid for. Add a billing step
(a checkout and a payment provider's webhook) whose only job is to write `Subscription.plan`, `periodStart` and
`periodEnd` when a charge succeeds, and to move the merchant back to `free` when it lapses. Show the price and the
upgrade button on `/dashboard/plan`, where the text "Contact support" is now.

## Checking it yourself

`npx pnpm@10.34.9 test` covers the API (sessions, email, 2FA, teams, plans, admin) against a real Postgres and a real
Mailpit. `npx pnpm@10.34.9 test:e2e` runs the browser scenarios: signup and verify, show-once API key, UTR approval,
2FA login, an invited support teammate, an admin approval, and a 375 px layout check.
