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

