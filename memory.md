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
