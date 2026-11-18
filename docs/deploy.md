# Deploying SmartUPI on managed services

This guide runs SmartUPI on a managed platform (Render, Railway, Fly.io, or any host that builds a Dockerfile) with
managed Postgres and Redis. Domains below are placeholders: `pay.example.com` (web) and `api.example.com` (API).

For a single server instead, use `docker-compose.prod.yml` and `deploy/Caddyfile` (see the comments in that file).

## What you run

| Part     | What it is                                        | Build                                                  | Public port |
| -------- | ------------------------------------------------- | ------------------------------------------------------ | ----------- |
| Postgres | Managed Postgres 16                               | –                                                      | no          |
| Redis    | Managed Redis 7                                   | –                                                      | no          |
| migrate  | One-off job: `pnpm exec prisma migrate deploy`    | `apps/api/Dockerfile`, target `runtime`                | no          |
| api      | NestJS HTTP server (`node dist/main.js`)          | `apps/api/Dockerfile`, target `api`                    | 4000        |
| worker   | Background worker: webhooks and all jobs          | `apps/api/Dockerfile`, target `worker`                 | no          |
| web      | Next.js server: dashboard, admin, `/pay`, `/docs` | `apps/web/Dockerfile`, build arg `NEXT_PUBLIC_API_URL` | 3000        |

All Docker builds use the **repo root** as the build context.

- The worker is required. Without it orders never expire, provider payments are not polled, refunds are not
  reconciled and webhooks are not sent.
- You may run more than one api or worker. Jobs take a Postgres lock, so each job runs once per tick.

## 1. Databases

Postgres:

- Version 16. Use the **direct** connection string, not a transaction-mode pooler (PgBouncer). The job locks are
  session-level advisory locks and migrations need a session too.
- Add `connection_limit` to the URL, e.g. `...?schema=public&connection_limit=10`. Keep
  `(api count + worker count + 1) × connection_limit` under the plan's connection cap.
- If the password has `@`, `/` or `:`, URL-encode it.
- Turn on daily backups with point-in-time restore. This database holds payment records.

Redis:

- Version 7, private network only, TLS (`rediss://`) if the provider offers it.
- Set the eviction policy to **`noeviction`**. BullMQ (the webhook queue) breaks if Redis drops keys.
- Persistence is nice to have, not required. The outbox table in Postgres is the source of truth.

## 2. Secrets and settings

Make the secrets once and keep them in the platform's secret store. Never commit them.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Use the output as `CREDENTIALS_ENCRYPTION_KEY`. **Back it up.** If it is lost, every saved provider credential and
webhook secret becomes unreadable. Use the same value for api, worker and migrate.

Shared by api, worker and migrate:

| Name                         | Value                                                                   |
| ---------------------------- | ----------------------------------------------------------------------- |
| `NODE_ENV`                   | `production`                                                            |
| `DATABASE_URL`               | Direct Postgres URL with `connection_limit`                             |
| `REDIS_URL`                  | `redis://…` or `rediss://…`                                             |
| `CREDENTIALS_ENCRYPTION_KEY` | 32 bytes, base64                                                        |
| `PUBLIC_WEB_URL`             | `https://pay.example.com`                                               |
| `PUBLIC_API_URL`             | `https://api.example.com` (merchants paste callback URLs built from it) |
| `SENTRY_DSN`                 | Optional                                                                |
| `LOG_LEVEL`                  | Optional, default `info`                                                |

api only:

| Name                                                              | Value                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| `PORT`                                                            | `4000` (or the port the platform gives you)                   |
| `TRUST_PROXY`                                                     | Number of proxies in front of the API. Usually `1`. See below |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` | Your email provider. `SMTP_SECURE=true` for port 465          |
| `EMAIL_FROM`                                                      | e.g. `SmartUPI <no-reply@example.com>`                        |
| `ORDER_EXPIRY_MINUTES`                                            | Optional, default 15                                          |

web:

| Name                  | Value                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `NODE_ENV`            | `production`                                                                              |
| `NEXT_PUBLIC_API_URL` | `https://api.example.com`. Set it as a **build arg and** a runtime variable               |
| `API_INTERNAL_URL`    | The API's private network address if the platform has one, else `https://api.example.com` |
| `PUBLIC_WEB_URL`      | `https://pay.example.com`                                                                 |
| `SENTRY_DSN`          | Optional                                                                                  |

Never set `WEBHOOK_ALLOW_INSECURE` or any `*_API_BASE_URL` in production. Both are ignored there, but keep them out.

The api and worker check their settings at start. A missing one stops the process with its **name** in the log.

### TRUST_PROXY

The API reads the visitor IP from `X-Forwarded-For`, and the login and per-IP limits use it.

- Set it to the number of proxies between the internet and the API. On most managed platforms that is `1`.
- If you add a CDN (e.g. Cloudflare) in front of the platform, add 1.
- Wrong value = all visitors share one rate limit (too low) or visitors can fake their IP (too high).
- Check after deploy: log in from two networks (e.g. Wi-Fi and phone data), then open the sessions list on the
  Account page. The two IPs must differ and match your real IPs.

## 3. Deploy order

1. Create Postgres and Redis. Copy their private URLs.
2. Create the **migrate** job (or the platform's "release" / "pre-deploy" command on the api service) with the
   command `pnpm exec prisma migrate deploy`. Run it. It must finish with `All migrations have been successfully applied`
   or `No pending migrations to apply`.
3. Create the **api** service. Health check path: `/v1/health`. Readiness path: `/v1/health/ready`.
4. Create the **worker** as a background worker (no port). Give it at least 60 s to stop, so webhook sends finish.
5. Create the **web** service with the `NEXT_PUBLIC_API_URL` build arg. Health check path: `/`.
6. Point the domains: `pay.example.com` to web, `api.example.com` to api. Turn on the platform's HTTPS.

On every later release, run migrate first, then roll out api, worker and web. Read new migrations before a release:
one that drops or renames something can break the old code still running during the rollout.

`NEXT_PUBLIC_API_URL` is baked into the web build. If the API domain changes, rebuild web.

## 4. First run checks

1. `https://api.example.com/v1/health` returns `200`.
2. `https://api.example.com/v1/health/ready` returns `200` with `"worker": "up"`. `stale` or `unknown` means the
   worker is not running or cannot reach Redis.
3. Open `https://pay.example.com/signup`, sign up, and check that the verification email arrives.
4. Make the first platform admin. Run this once in the api service's shell (or as a one-off job):

   ```bash
   pnpm make-admin you@example.com
   ```

   Then turn on 2FA in the dashboard (Account page). `/admin` needs it.

5. Create a `test_` API key and an order with it. Open its `payment_url` and check the `/pay` page loads.
6. Add a webhook endpoint (https only) and use "Send test". Check the delivery log shows `200`.
7. For each payment gateway, paste the callback URL shown in the dashboard into the provider's dashboard.

## 5. Running it

- **Logs**: JSON lines with a `request_id`. Search for `ACTION NEEDED`: these are payments that could not be applied
  automatically and need a person.
- **Errors**: set `SENTRY_DSN` on api, worker and web.
- **Alerts**: alert when `/v1/health/ready` fails or shows `"worker": "stale"` for more than 5 minutes.
- **Backups**: test a restore at least once before going live.
- **Key rotation**: there is no tool to rotate `CREDENTIALS_ENCRYPTION_KEY` yet. Do not change it.
- **Scaling**: add api instances for traffic. One worker is enough to start; add more for webhook volume
  (`WEBHOOK_WORKER_CONCURRENCY`).
