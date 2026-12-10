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

---

# Memory — Authentication and Authorization

Last updated: 2026-12-10

## What was built

Added NestJS auth, users, and authorization modules. Auth supports pending customer registration with one-use email verification, Argon2id password hashing, Passport JWT access tokens, DB-backed refresh-token rotation and reuse revocation, session listing/logout, and `/auth/me`. Roles and permissions are loaded from PostgreSQL on each authenticated request. Added an additive `EmailVerificationToken` Prisma model and reviewed SQL migration at `prisma/migrations/20261210120000_add_email_verification_tokens/migration.sql`; it has not been applied.

## Decisions made

- No client-supplied role assignment; registrations receive the seeded CUSTOMER role.
- Refresh tokens are opaque, hashed at rest, rotated transactionally, and concurrent/reused token detection revokes the session family.
- In-memory verification delivery is only selected for `development` and `test`; production has a safe unconfigured adapter and registration returns unavailable until a delivery provider is selected. Verification links are returned only in development.
- API authentication is globally guarded, with explicit `@Public()` access for the health endpoint and sample root route. Arcjet remains in DRY_RUN.

## Problems solved

- The first sandboxed test run could not bind the local integration-test HTTP server (`listen EPERM`); rerunning `npm test` with loopback permission passed.

## Current state

Build, lint, Prisma validation, and all 46 tests pass. The integration tests use mocked persistence and do not require an account or configured database. The test suite does not run the existing production-DB-backed `test:e2e`; no database migration was applied and no actual `.env` was read, printed, or modified. Production requires a JWT secret of at least 32 bytes and an email provider implementation before registration is available.

## Next session starts with

Before deploying, review and apply the additive email-verification migration in the intended environment, run the Prisma seed if the CUSTOMER role is not present, configure JWT settings, and implement/configure a production verification-email provider. Keep test runs isolated from production data.

## Open questions

- Which production email provider should back `VerificationEmailDelivery`?

---

# Memory — PostgreSQL Auth Concurrency Corrections

Last updated: 2026-12-10

## What was built

Updated `SessionService.create` and `SessionService.revokeAll` to acquire a transaction-scoped `FOR UPDATE` lock on the existing user row before session creation or session enumeration/revocation. Changed session-family revocation to update refresh-token rows before session rows to match refresh rotation lock order. Added `test/auth-concurrency.postgres.test.ts`, `vitest.config.auth-postgres.ts`, and `scripts/test-auth-postgres.mjs`, plus the `test:auth-postgres` npm script. The runner requires an explicit disposable connection URL, refuses a non-empty unmarked DB, applies checked-in SQL migrations only to that DB, and verifies a test marker before running.

## Decisions made

- Concurrent login and logout-all are linearized by a per-user database row lock. If logout-all owns the lock first, a waiting login is ordered after logout-all and its new session remains active. If login owns it first, logout-all will see and revoke that session.
- Refresh-token and session revocation mutations now use consistent token-then-session row ordering.
- Real PostgreSQL tests use actual Prisma Client 7.10.1 backed by PrismaPg; mocked tests remain supplemental only.

## Problems solved

- The first PostgreSQL runner version assumed the provider resource name matched `current_database()`. Prisma Postgres reported the physical database name as `postgres`; the test now validates a dedicated marker and refuses a non-empty unmarked database instead.
- Existing in-memory Prisma transaction mocks needed `$queryRaw` support after session creation began taking the row lock.

## Current state

The dedicated Prisma Postgres test resource `commercescale-auth-concurrency-test-20261210` was created and its checked-in migrations were applied there only. Three real PostgreSQL tests pass: two simultaneous refreshes with both conditional updates forced to contend, no duplicate successor after the losing transaction, replay revocation of the session family, and logout-all serialized against session creation. `npm test` passes 46/46, `npm run build`, `npm run lint`, and `git diff --check` pass. A separate `npx tsc --noEmit` still reports pre-existing test-only strict-null/mock typing errors in `auth.routes.integration.spec.ts` and `email-verification.service.spec.ts`; it reports no errors in the new PostgreSQL test. No production or existing development database was used, and the temporary test connection file was removed.

## Next session starts with

Use `AUTH_CONCURRENCY_TEST_DATABASE_URL=<disposable direct PostgreSQL URL> npm run test:auth-postgres` to rerun the real-database suite. The managed test resource remains available for reruns. Review/clean up that provider resource when it is no longer needed.

## Open questions

- The project’s standalone `tsc --noEmit` remains blocked by the noted existing test typing errors; decide whether to address those in a separate test-maintenance task.

---

# Memory — Refresh Rotation and Logout-All Coordination

Last updated: 2026-12-10

## What was built

`SessionService.rotate` now reads the refresh token to locate its owner, acquires the same transaction-scoped `User FOR UPDATE` lock as `revokeAll`, re-reads the token/session state after the lock, and evaluates expiry after locking. It retains conditional token consumption and successor insertion in the same transaction. The PostgreSQL concurrency test now covers both transaction orders: rotation first then logout-all, and logout-all first then a waiting rotation.

## Decisions made

- Both operations serialize on the owning user row before mutation. Within that serialization boundary, token changes precede session changes, so lock acquisition follows user → refresh token → session consistently.
- If refresh commits first, logout-all sees and revokes the successor before it completes. If logout-all commits first, rotation re-reads revoked state and fails without creating a successor.
- This serializes a user’s refresh rotations across that user’s sessions; API shapes remain unchanged.

## Problems solved

- Confirmed on real PostgreSQL that the successor-token snapshot race no longer leaves an active/unrevoked token after logout-all completes.

## Current state

The PostgreSQL suite passed 5/5 against the existing marked disposable Prisma Postgres database. It checked both lock orderings, all tokens in revoked sessions, and rejected refresh attempts after revocation. The full suite passed 46/46; build and lint passed. No schema migration was applied in Phase 2. The temporary direct connection string was deleted after tests; the disposable DB resource remains. No `.env` credentials were used or printed.

## Next session starts with

If further PostgreSQL verification is needed, obtain a fresh direct connection string for the existing disposable test database and run `AUTH_CONCURRENCY_TEST_DATABASE_URL=<disposable direct PostgreSQL URL> npm run test:auth-postgres`. Do not use the local development or production database.

## Open questions

- The existing standalone TypeScript check still has test-only typing errors noted in the preceding memory entry.
