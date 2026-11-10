---
name: new-migration
description: Create and verify a Prisma database migration for this repo. Use whenever apps/api/prisma/schema.prisma changes, or the user asks to add/change a table, column, index or enum.
---

# New Prisma migration

Applied migrations in `apps/api/prisma/migrations/` are immutable (a hook blocks edits). Always add a new one.

## Steps

1. Check Docker: `docker info`. If it fails, ask the user to start Docker Desktop and stop here.
2. Make sure the local DB is up: `docker compose up -d` (from the repo root; Postgres is on port 5433).
3. Edit `apps/api/prisma/schema.prisma`.
   - Money columns: `BigInt` paise. New enums: UPPER_SNAKE values.
   - Adding a required column to a table with rows needs a `@default(...)` or a two-step migration.
   - Add indexes for any new query filter you introduce.
4. Stop the API dev server if it is running (on Windows it locks the Prisma engine DLL).
5. From `apps/api`: `npx prisma migrate dev --name <short_snake_case_description>`
6. Review the generated `migration.sql`:
   - It only does what you intended (no unexpected `DROP`).
   - Destructive changes (drop column/table, type narrowing) need the user's explicit OK before going further.
   - Line endings are LF: `file apps/api/prisma/migrations/<new>/migration.sql` must not say "CRLF".
7. Rebuild what depends on it: `npx pnpm@10.34.9 --filter @upi/shared build` (if shared types changed), then
   `npx pnpm@10.34.9 typecheck`.
8. Add or update integration tests that use the new column/table, then run `npx pnpm@10.34.9 test`.
9. Check that no drift remains (CI runs the same check):
   `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "<scratch db url>" --exit-code`
   Exit 0 means the migrations match the schema.

## Done when

The migration folder, schema and tests are committed together, typecheck and tests pass, and no destructive change
went in without the user's approval.
