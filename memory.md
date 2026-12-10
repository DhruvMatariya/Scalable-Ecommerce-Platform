# Memory — Prisma Postgres Integration

Last updated: 2026-12-09

## What was built

Added Prisma ORM 7.10.1, `@prisma/adapter-pg`, `pg`, and NestJS ConfigModule. Added `prisma/schema.prisma`, root `prisma.config.ts`, and a global `PrismaModule`/`PrismaService` under `src/lib/database/`; registered configuration and Prisma in `AppModule`. The schema is intentionally empty of business models.

Created managed Prisma Postgres database `commercescale` in `ap-southeast-1` (Singapore). Stored pooled `DATABASE_URL` and direct `DIRECT_URL` in ignored `.env`; file permissions are 0600. Never copy or print these credentials.

## Decisions made

- Runtime Prisma Client uses the pooled TCP URL through `PrismaPg`; Prisma CLI uses the direct URL through `prisma.config.ts`.
- Kept the existing modular monolith and Health module intact. No migrations or business modules were added.
- `.env` remains gitignored and generated Prisma Client is gitignored.

## Problems solved

- Prisma MCP database creation and SQL query required owner approvals; both were approved.
- Sandbox networking blocked the local read-only query; the approved escalated read-only query succeeded.

## Current state

`npm run build` succeeds. Prisma Client connected locally over the pooled URL and returned `SELECT 1` = 1. Prisma MCP also returned 1 for the approved read-only SQL query. No migration ran.

## Next session starts with

Continue from the configured Prisma module. Add domain models and migrations only when explicitly requested.

## Open questions

None.

---

# Memory — Arcjet Security Integration

Last updated: 2026-12-10

## What was built

Integrated the official `@arcjet/node` SDK through a global Nest module at `src/common/security/arcjet/`. The client has a sliding window limit of 10 requests per 60 seconds and bot detection, with both rules fixed in `DRY_RUN`. Added a global guard, injectable service, `@ArcjetRules(...)` metadata decorator for future per-route rules, and `.env.example` includes `ARCJET_KEY=`. Registered `ArcjetModule` in `AppModule` without changing the API prefix, health module, Prisma schema, or migrations.

## Decisions made

- The single Arcjet client is constructed once through Nest dependency injection and shared globally.
- Missing `ARCJET_KEY` logs a generic warning and disables Arcjet; evaluation errors log a generic warning and fail open to preserve request availability.
- Future route rules can be attached with `@ArcjetRules(...)`; the global guard layers them onto the baseline client.
- Bot detection allows search engine, monitor, and preview categories in its allow list. Rules are still dry run, so no traffic is blocked.

## Problems solved

- SDK typing requires the no-extra-properties Arcjet client generic to be `{}` so `protect(request)` is accepted.
- Nest 12 does not export `TooManyRequestsException`; the guard returns a 429 using `HttpException` and `HttpStatus.TOO_MANY_REQUESTS` for future live policies.
- The health integration test needs local socket access. A full suite passed once with access; a final rerun after the bot allowlist adjustment was declined. The post-adjustment build and all 13 tests excluding the socket-backed health integration passed.

## Current state

`npm run build` succeeds. The full test suite passed 14/14 before the last bot allowlist-only change; after it, 13/13 non-socket tests passed. The health integration test had passed against `/api/v1/health` in the earlier full run. No actual `.env` credential was read or changed. The working tree also contains existing Prisma-related changes (`prisma.config.ts`, `prisma/seed.ts`, and unrelated `package.json` entries) that were not part of this integration.

## Next session starts with

If additional verification is needed, rerun `npm test` with permission for the local socket-backed health test. Configure a real `ARCJET_KEY` in the ignored `.env` only when one is available; do not switch either Arcjet rule to live mode until its decisions have been reviewed.

## Open questions

None.
