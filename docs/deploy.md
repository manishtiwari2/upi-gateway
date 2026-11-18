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

