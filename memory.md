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

---

# Memory — Vendor PostgreSQL Preflight Correction

Last updated: 2026-12-11

## What was built

Updated `scripts/test-vendor-postgres.mjs` to treat only the exact provider-managed schema `ppg` owned by `postgres` as approved. Schema ownership is read from PostgreSQL catalogs; any other unexpected non-system schema, including ppg-like prefixes or `ppg` with a different or unverifiable owner, remains rejected. The preflight still checks public application objects and harness-prefixed schemas. Added `scripts/vendor-postgres-preflight.mjs` for shared policy and role-diagnostic helpers, plus `scripts/vendor-postgres-preflight.spec.ts` with three focused tests.

## Decisions made

- `session_user` (login role) and `current_user` (effective role) are inspected and reported separately, along with the URL username for diagnostics. Equality is not treated as proof of database resource identity.
- The pinned URL fingerprint gate remains unchanged, and independent Prisma Console resource verification remains part of the intended target verification process. Resource identity is not inferred from host, username, or database path.
- The public-object and harness-schema safety checks remain unchanged.

## Problems solved

- The prior broad schema check classified the provider-managed `ppg` schema as an application schema and the URL-username versus `current_user` comparison incorrectly produced `URL_USER_MISMATCH` for valid role differences.

## Current state

`npm run lint`, Node syntax checks for the runner and helper, `git diff --check`, and the focused preflight suite pass (3/3). No database connection or migration was executed, and the 18 PostgreSQL tests were not run. No credentials, URLs, hostnames, or connection strings were stored in this entry.

## Next session starts with

Review the complete pending changes and, only when explicitly requested, proceed with the separately controlled Vendor PostgreSQL test run after confirming the approved disposable target through its independent verification steps.

## Open questions

None.

---

# Memory — Vendor Cleanup TOAST Dependency Fix

Last updated: 2026-12-11

## What was built

Corrected `assertNoExternalDependencies` in `scripts/test-vendor-postgres.mjs` to identify an internal TOAST dependency only when PostgreSQL catalogs verify its `pg_class` object, internal dependency type, `pg_toast` namespace, parent relation, and parent relation schema OID. All other external dependencies remain blocking. Owner and exact run-marker checks remain in the cleanup path, and all explicit table/function/type/schema drops continue to use `RESTRICT`. Added a cleanup-only command path pinned to the one recorded temporary schema, with the existing reviewed URL fingerprint gate, and focused tests in `scripts/vendor-postgres-preflight.spec.ts`.

## Decisions made

- Do not alter owner, run-marker, object, or dependency safeguards beyond excluding verified internally owned TOAST dependencies.
- Cleanup-only mode does not run migrations or integrity tests and can address only the recorded temporary schema.
- No operation targets `ppg` or `public`; no `CASCADE` is used.

## Current state

Focused tests pass (6/6), lint, Node syntax checks, and `git diff --check` pass. Cleanup was not completed: the sandboxed runner attempt failed before connecting due DNS resolution, and the escalated attempt was not executed because automatic approval review hit a usage limit. No database modifications have been made by these attempts. Development migrations and the 18 integrity tests were not run. Do not report the temporary schema as removed; confirm its status and `ppg` after database access is available.

## Next session starts with

After the approval/network limit is resolved, rerun the explicitly authorized `npm run test:vendor-postgres -- --cleanup-only` path. It validates the pinned target, exact schema name, current-role owner, marker, and dependencies, then uses the existing RESTRICT-only drops. Verify the temporary schema is absent and `ppg` remains intact.

## Open questions

- Cleanup verification remains pending because the required database connection was blocked before execution.

---

# Memory — Vendor/Store Development Migration Preflight

Last updated: 2026-12-11

## What was built

Updated `IMPLEMENTATION_STATUS.md`, `ENGINEERING_JOURNAL.md`, `ARCHITECTURE.md`, and `DECISIONS.md` with the verified development migration preflight and deployment outcome. No migration SQL or Prisma schema was modified. The user reported that the disposable Vendor PostgreSQL cleanup subsequently succeeded with the RESTRICT-only completion message.

## Decisions made

- Prisma Console metadata identified the intended target as the ready `commercescale` database in the `commercescale` project, distinct from disposable test resources. `prisma.config.ts` selects `DIRECT_URL` for CLI operations; the disposable harness uses `.env.test.local`.
- Console ledger and catalog inspection found only the initial auth migration applied and the Vendor/Store tables absent; the two requested migrations are unapplied.
- The migrations were reviewed as additive: new tables/constraints/triggers followed by fields and guard trigger changes on those new tables. No destructive table or data operations were found.
- No retained automated backups were listed. PITR was available for 12 hours but its newest point lagged current time by about 10 minutes.

## Current state

`npx prisma migrate status` loaded the configured Prisma file but failed with a schema-engine error. No `migrate deploy` was run, so no development schema change occurred. Prisma Client generation, build, lint, unit tests, and post-deploy object verification were not run. `git diff --check` passed for documentation updates. The user explicitly said not to access the disposable test database; metadata/SQL reads were scoped to the development resource.

## Next session starts with

Resolve why local Prisma CLI migration status fails, verify it against the CommerceScale development resource, and obtain an adequate current recovery point. Only then resume the explicitly requested migration deployment.

## Open questions

- The local CLI migration status and direct-connection reachability remain unverified due the schema-engine failure.

---

# Memory — Prisma CLI Schema-Engine Diagnosis

Last updated: 2026-12-11

## What was built

No code or database changes. Performed read-only diagnostics for `prisma migrate status` and compared local migrations with the CommerceScale development resource ledger.

## Decisions made

- `prisma.config.ts` resolves `DIRECT_URL`; presence and equality with the `.env` value were verified without displaying it. Its hash differs from the pinned disposable Vendor-test URL.
- The local CLI schema-engine binary is x86_64, matches the x86_64 Node/host architecture, reports the same engine hash as Prisma CLI 7.10.1, and requires macOS 10.15 or later. Host macOS is 12.7.6. Generated Prisma Client metadata and `@prisma/client` are 7.10.1.
- The CLI must run in a network-enabled environment for database status checks; no Prisma upgrade or binary replacement is indicated.

## Problems solved

- The sandboxed CLI's generic empty `Schema engine error:` was traced to DNS isolation: the non-network DNS/TLS probe returned `ENOTFOUND`. The same read-only `migrate status` succeeded with network permission; schema-engine logs show successful database version and migration-ledger queries.

## Current state

Local migrations vs development ledger: `20261210053834_init_user_auth` is applied; `20261210120000_add_email_verification_tokens`, `20261211120000_add_vendor_store_domain`, and `20261211130000_harden_vendor_store_integrity` are pending. The network-enabled Prisma status command exits 1 because the database is behind, not because schema-engine execution failed. No migration was applied, no files were modified, and no database writes were performed.

## Next session starts with

Resume only the explicitly authorized deployment workflow after the recovery position is acceptable; run Prisma CLI in the approved network-enabled environment. Do not treat the status exit code 1 for pending migrations as a schema-engine failure.

## Open questions

None for the schema-engine diagnosis; deployment/recovery readiness remains a separate pending task.

---

# Memory — Vendor/Store Development Migration Deployment

Last updated: 2026-12-11

## What was built

Applied the pending migrations to the independently verified CommerceScale development resource using configured Prisma CLI `DIRECT_URL`: `20261210120000_add_email_verification_tokens`, `20261211120000_add_vendor_store_domain`, and `20261211130000_harden_vendor_store_integrity`. Updated `IMPLEMENTATION_STATUS.md`, `ENGINEERING_JOURNAL.md`, `ARCHITECTURE.md`, and `DECISIONS.md` with the verified outcome. No migration SQL or Prisma schema was modified.

## Decisions made

- Console metadata verified the ready `commercescale` database in project `commercescale`, distinct from disposable test databases. `DIRECT_URL` is selected in `prisma.config.ts`; its local value was not displayed and its fingerprint differed from the pinned disposable Vendor-test URL.
- Before deployment the ledger had only the initial Auth migration. All three pending repository migrations matched that state.
- No retained automated backups were listed. PITR was available for 12 hours with a current recovery point; Prisma Console can restore a point into a separate new database.
- The original empty schema-engine error occurred only under sandbox network isolation. The network-enabled CLI connected and completed status/deploy. Prisma binaries were already compatible; no upgrade was needed.

## Problems solved

- Applied all three pending migrations in order. Final `prisma migrate status` exited 0 and reported the database up to date.
- The first `npm test` attempt had five loopback `EPERM` failures; rerunning with loopback permission passed all 52 tests.

## Current state

`prisma validate`, `prisma generate` (7.10.1), build, lint, and unit tests (52/52) passed. Post-deployment read-only checks confirmed VendorApplication, Vendor, VendorMembership, and Store; validated constraints from both Vendor migrations; all custom triggers were present and enabled; and all four migration-ledger rows had finished timestamps and no rollback timestamps. Disposable DB was not targeted. `git diff --check` passed. No migration SQL or Prisma schema change was made.

## Next session starts with

Proceed with the next Vendor/Store runtime implementation phase; the database persistence layer is now deployed in development.

## Open questions

None for this deployment.

---

# Memory — Vendor Application Self-Service API

Last updated: 2026-12-11

## What was built

Added `src/modules/vendor-applications/` with submit, applicant-scoped list, and applicant-scoped detail endpoints, then registered the module in `AppModule`. Added DTO, service, and route integration tests. Updated `IMPLEMENTATION_STATUS.md`, `ARCHITECTURE.md`, and `ENGINEERING_JOURNAL.md`.

## Decisions made

- `businessType` stays free form and `displayName` is optional.
- Submission takes applicant identity only from the authenticated user, sets status to `SUBMITTED`, and relies on database defaults for timestamps.
- Applicant reads and pagination cursors are scoped to the current user. Only the pending-application unique constraint maps to HTTP 409.
- No Vendor, membership, Seller role, snapshot update, admin review, or migration behavior was added.

## Problems solved

- DTO lengths match Prisma column limits; text is trimmed, contact values preserve case/content, and country codes are uppercased.
- Route integration tests use the real JWT/session guards with mocked Prisma state. The first sandboxed route test hit loopback `EPERM`; rerunning with local socket permission passed.

## Current state

Focused tests passed 12/12; the final `npm test` rerun passed 64/64 across 19 files after the last route assertion. `npm run build`, final `npm run lint`, `npx prisma validate`, and `git diff --check` passed. Build regenerated Prisma Client 7.10.1. No database was accessed or changed. Vendor PostgreSQL status documentation now reflects the recorded 18/18 pass and successful RESTRICT-only cleanup.

## Next session starts with

Review the new Vendor Application API diff and proceed to separately scoped Admin Review design only when requested. Keep Vendor creation, membership, and Store APIs out of this self-service module.

## Open questions

No open implementation blockers for the approved self-service scope.

---

# Memory — Admin Vendor Application Review

Last updated: 2026-12-11

## What was built

Added `src/modules/admin/vendor-applications/` with status-filtered cursor listing, safe application details, approve and reject actions. Registered the module in `AppModule`. Updated `ARCHITECTURE.md`, `IMPLEMENTATION_STATUS.md`, `DECISIONS.md`, and `ENGINEERING_JOURNAL.md`.

## Decisions made

- Routes require both `ADMIN` and `seller:approve`. A read-only query verified the permission exists and is assigned to ADMIN in the CommerceScale development resource.
- ADR-017 resolution: copy `VendorApplication.displayName` directly to `Vendor.displayName`, preserving null and never falling back to `businessName`; the application snapshot stays unchanged.
- Approval conditionally claims only a `SUBMITTED` application and performs its metadata update, Vendor creation, and applicant ACTIVE OWNER membership creation in one default-isolation Prisma transaction. Membership creator is recorded as the reviewer. No Store or SELLER role is created.
- Rejection uses a conditional update, records reviewer/time/non-empty reason, and preserves history.

## Problems solved

- Used the existing permission guard in addition to ADMIN role authorization. List/detail projections select only applicant fields needed for review and no authentication/session data.
- Mock transaction tests cover concurrent claims and rollback if Vendor or membership creation fails.

## Current state

Focused admin tests passed 17/17; `npm test` passed 81/81 across 21 files. Build, lint, Prisma validation, and `git diff --check` passed. The only database operation was a read-only permission lookup; no migration or data write occurred.

## Next session starts with

Review the Admin review diff. Vendor membership management, Store APIs, notifications, and application withdrawal remain out of scope.

## Open questions

None for the approved Admin review scope.

---

# Memory — Real PostgreSQL Admin Approval Verification

Last updated: 2026-12-11

## What was built

Extended `scripts/test-vendor-postgres.mjs` with a focused Admin approval mode and added `npm run test:vendor-admin-postgres`. It loads the production `AdminVendorApplicationsService` through a Nest testing module, injects a real Prisma Client/PrismaPg adapter, and runs all cases in the existing pinned disposable harness's marked temporary schema. Updated `IMPLEMENTATION_STATUS.md`, `ENGINEERING_JOURNAL.md`, and `ARCHITECTURE.md` with verified coverage and limits.

## Decisions made

- Kept the existing target fingerprint, independent test-resource verification, actual checked-in migration SQL, schema marker/owner/dependency checks, and RESTRICT-only cleanup. Prisma connections set and verify the exact temporary schema search path.
- No Prisma schema or migration SQL changes were made. No development or production database was used.
- The regular Vitest service/route suite remains mocked for persistence. The new PostgreSQL suite exercises the actual production service transaction; it does not boot the HTTP server or rerun global authorization guards.

## Problems solved

- Supplied legacy Nest constructor metadata in the tsx runner and asserted that Nest injected the isolated Prisma Client.
- Confirmed Prisma connections resolve the generated temporary schema. Fixed the concurrent test's blocker-chain observer to recognize both a direct lock waiter and the waiter queued behind it.

## Current state

All 7 focused PostgreSQL cases passed: commit, exact nullable display-name copy with immutable application snapshot, Vendor and membership failure rollback, concurrent approval with one winner/one 409, approval-after-rejection conflict, and rejection without Vendor creation. The concurrency test saw exactly one Vendor and one ACTIVE OWNER membership. Cleanup completed with RESTRICT-only drops; a read-only preflight then showed zero harness schemas, `ppg` still owned by its provider role, and no public objects. Build, lint, Prisma validation, and the full Vitest suite (81/81 across 21 files) passed; harness syntax and diff checks passed. The previous 18-case Vendor/Store suite was not rerun.

## Next session starts with

Review the focused runner and docs diff. Do not begin Vendor Membership APIs until this PostgreSQL approval verification has been reviewed; no remaining test blocker is known.

## Open questions

None for this verification scope.

---

# Memory — Vendor Membership APIs (Phase 3)

Last updated: 2026-12-12

## What was built

Added `src/modules/vendor-memberships/` with the Vendor Membership controller, service, database-backed `VendorAuthorizationService`, DTOs, unit tests, and JWT/session-guard route tests. Registered `VendorMembershipsModule` in `src/app.module.ts`. Implemented paginated Vendor members and current-user membership reads, existing-user add, role changes, suspend/reactivate, soft removal, and atomic ownership transfer. Extended `scripts/test-vendor-postgres.mjs` with `--membership-only` and added `npm run test:vendor-memberships-postgres`. Updated `IMPLEMENTATION_STATUS.md`, `ARCHITECTURE.md`, `DECISIONS.md`, and `ENGINEERING_JOURNAL.md`.

## Decisions made

- Vendor authorization reads current membership state from PostgreSQL. Mutations update the Vendor `membershipInvariantVersion` guard before rechecking actor and target state in a transaction.
- OWNER/MANAGER/STAFF policy, self-removal, email privacy, ADMIN read-only access, active and verified user eligibility, Vendor lifecycle restrictions, and explicit confirmation to restore a removed OWNER follow the approved Phase 3 policy.
- Ownership transfer promotes an eligible active successor and demotes the caller atomically. Existing deferred PostgreSQL triggers remain the final active-OWNER protection; no schema or migration SQL changed.
- Retry complete transactions only for serialization/deadlock errors, bounded to three attempts. No invitations, event log, or global SELLER role grant was added.

## Problems solved

- The production PostgreSQL harness required short connection application names and broad guard-column matching to observe the Prisma guard update. Concurrent tests now use separate clients, barriers, and observed lock waits.
- An interrupted earlier harness run left a marked temporary schema. It was reconciled through the exact-schema verification and RESTRICT-only cleanup path; the final read-only preflight confirmed zero leftover harness schemas and a free advisory lock.

## Current state

Focused membership tests passed 28/28. The full Vitest suite passed 109/109 across 24 files. Build, lint, Prisma validation, harness syntax, and `git diff --check` passed. The actual production membership service passed 18/18 cases against the fingerprint-pinned disposable PostgreSQL resource, followed by verified RESTRICT-only cleanup. No development or production database was accessed. `VendorMembership.createdByUserId` records initial creator only; there is no actor-attributed event history. Store APIs and invitations remain out of scope.

## Next session starts with

Review the Vendor Membership API diff and the new membership PostgreSQL harness mode. The Phase 3 implementation and requested verification are complete; Store runtime APIs remain future work.

## Open questions

None for the approved Phase 3 membership scope.
