# Implementation Status

This status reflects the repository after the 2026-12-11 development migration deployment. The Vendor/Store migrations are generated, reviewed, and applied to the verified development resource.

## Summary

| Area | Status | Notes |
|---|---|---|
| NestJS application foundation | Implemented; historically built | Modular monolith, global prefix and validation pipe |
| Prisma/PostgreSQL infrastructure | Implemented; development connection and migration state verified | Prisma CLI uses `DIRECT_URL` |
| Authentication | Implemented; historically tested | Registration, email verification, login, JWT, refresh rotation, sessions, logout |
| Authorization | Implemented; historically tested | Database-derived user-level roles and permissions; no resource ownership |
| Arcjet | Partially implemented; historical tests recorded | Integrated but disabled when unconfigured and policies remain `DRY_RUN` |
| Vendor & Store database schema | Implemented and deployed to development | Schema and custom constraints unchanged by runtime implementation |
| Vendor & Store PostgreSQL test harness | Implemented; 18 integrity tests passed | Disposable target used a generated schema and RESTRICT-only cleanup |
| Vendor application self-service | Implemented and tested | Submission and applicant-scoped cursor history/detail |
| Admin Vendor Application review | Implemented and tested | ADMIN plus `seller:approve` protected list/detail, approval, and rejection |
| Vendor membership management | Implemented; production PostgreSQL service suite passed | Vendor-scoped reads and mutations, soft removal, and atomic ownership transfer |
| Store runtime behavior | Not implemented | Schema supports one Store per Vendor; no Store APIs |
| Catalog, Order, Payment | Not implemented | Future marketplace domains |
| Production email | Not implemented | Provider integration intentionally postponed |
| Microservices | Planned only | Current code is a modular monolith |

## Completed modules

- **Auth:** Auth routes and services, DTO validation, email verification, Argon2id password hashing, JWT access tokens, database sessions, refresh-token rotation, replay revocation, session listing, logout, and logout-all.
- **Users:** Customer creation and current authenticated user lookup, including current roles and permissions.
- **Authorization:** Global role and permission guards with `@Roles` and `@Permissions` metadata.
- **Health:** Public health endpoint.
- **Arcjet:** Global client/service/guard integration and route policy metadata, currently `DRY_RUN`.
- **Prisma:** Global injected Prisma service using PostgreSQL adapter.
- **Vendor applications:** Authenticated submission, cursor-paginated applicant history, and applicant-scoped detail reads. Submission uses the partial unique index as the concurrency authority and exposes only the submitted business snapshot.
- **Admin Vendor Applications:** `seller:approve` and ADMIN guarded review queue/details, conditional rejection, and atomic approval that creates a Vendor and initial ACTIVE OWNER membership.
- **Vendor & Store persistence:** Four models and five enums, with immutable typed application snapshots, separate optional requested/current display names, a restrictive optional membership creator, and a per-Vendor invariant version. Database protections are deployed in reviewed additive migrations.
- **Vendor memberships:** Cursor-paginated member and current-user reads; existing-user add; role change; suspend/reactivate; soft removal; and atomic ownership transfer. Mutations authorize against current Vendor membership state inside a transaction after updating the Vendor invariant guard.

Project handoff notes include prior verification history. Current Vendor Application implementation checks are recorded below and in the Engineering Journal.

## Partial implementation and pending features

### Authentication and email

- Email delivery has a development/test implementation and an unconfigured production implementation. There is no provider adapter. Production registration is unavailable until an email provider is selected and configured.
- The registration endpoint only creates a pending CUSTOMER. It does not create or approve seller applications.
- Access-token/session behavior is implemented, but it depends on PostgreSQL lookup on authenticated requests.

### Authorization and security

- `SELLER`, seller permissions, and `seller:approve` exist in the RBAC seed. Admin review checks `seller:approve`; there is still no workflow to grant Seller access or enforce seller permissions against Vendor/Store resources. The schema does not assign roles.
- Vendor-scoped authorization uses current `VendorMembership` status and role; global SELLER is not proof of Vendor access. Global ADMIN has read-only oversight and cannot mutate memberships.
- Vendor application self-service does not implement withdrawal or snapshot editing. Admin approval creates a Vendor and initial membership only; it does not grant `SELLER`. Future resource access must use VendorMembership.
- Admin review does not implement withdrawal, email notification, Vendor profile editing, membership management, or Store creation. Approval copies the optional requested display name exactly, including null, and preserves the application snapshot.
- Arcjet does not currently enforce rate limits or bot rules because policies are `DRY_RUN`. Evaluation errors fail open; absent configuration disables Arcjet.
- Trusted ingress/client IP behavior and production live-policy tuning are not verified in this repository review.

### Vendor Membership APIs

- Only ACTIVE, email-verified Users can be added or reactivated. Invitations and global SELLER role assignment are not implemented.
- OWNER manages all membership roles and states. MANAGER can manage STAFF only. STAFF can list names/roles and remove their own membership. All members are forbidden from changing their own role or suspending themselves.
- ADMIN can list membership data, including membership-related emails, but cannot mutate. Member list email visibility is restricted for STAFF to their own address.
- Vendor SUSPENDED/CLOSED status allows reads but blocks mutations. `/me/vendor-memberships` returns active memberships only.
- A removed OWNER requires explicit `confirmOwnerRestore: true` for reactivation. Ownership transfer requires an active OWNER caller, another active eligible membership in the same Vendor, and an explicit former-owner role of MANAGER or STAFF.
- Creator attribution is immutable and preserved on reactivation. The model has no actor-attributed history for later role/status changes; there is no event log.
- Service mutations use the versioned Vendor guard before actor/target reads. The PostgreSQL deferred trigger remains authoritative. Retryable serialization/deadlock failures receive up to three transaction attempts; invariant/duplicate conflicts map to 409.

## Known technical debt and security follow-up

- Create scoped membership/ownership checks for any Vendor or Store route; global SELLER role checks are insufficient for resource authorization.
- Define auditable onboarding decisions, role grants/revocations, and lifecycle transitions before implementing Vendor approval.
- Select and implement production email delivery, including operational failure handling.
- Review Arcjet fail-open behavior and `DRY_RUN` policies against production availability and abuse-control requirements before changing enforcement.
- Review Argon2id parameters for production capacity and current security requirements.
- Review configuration validation and operational startup behavior for required database/JWT settings before deployment.
- Address the historically recorded standalone TypeScript test typing errors in `auth.routes.integration.spec.ts` and `email-verification.service.spec.ts` when test-maintenance work is scheduled.
- `Address.isDefault` has no schema-level constraint ensuring at most one default address per user.
- The new PostgreSQL CHECK constraints and triggers are custom migration SQL and are not represented in Prisma schema. Future migration diffs and reviews must preserve them.
- The migration makes application submissions immutable, requires approval and Vendor creation in one transaction, protects business-domain records from hard delete/truncate, and enforces the active-owner invariant. The disposable Vendor PostgreSQL suite has passed; preserve these SQL-only invariants in future migrations.
- The active-owner validator updates `membershipInvariantVersion` before checking membership state to serialize concurrent ownership changes. The disposable Vendor PostgreSQL suite exercises this invariant; preserve those tests when changing the membership flow.
- Future membership writes must use a consistent Vendor guard-before-membership lock order, sort multiple Vendor IDs, and retry deadlock/serialization failures. Review endpoints must check ADMIN in the Nest application layer; the database only records reviewer User ID and prohibits self-review.
- README remains largely starter documentation, and migration wording does not identify an environment.

These items are follow-up areas inferred from the implementation; this document does not claim a complete external security review.

## Tests and verification

### Admin Vendor Application review implementation verification — 2026-12-11

- Read-only Prisma Console query confirmed `seller:approve` exists and is assigned to `ADMIN` in the CommerceScale development resource; the seed file was not treated as proof of runtime state.
- Focused admin service and route tests: **17/17 passed**.
- `npm test`: **81/81 passed** across 21 files.
- `npm run build`, `npm run lint`, `npx prisma validate`, and `git diff --check`: passed.
- Route tests use real JWT/session and RBAC guards with mocked Prisma persistence. No application data was changed. No migrations were run.

### Test inventory

- Unit specs for AuthService, password/token/session/email verification services, JWT strategy, UsersService, RBAC guards, health, app sample, and Arcjet components.
- Mocked HTTP auth route integration tests using the real Passport/JWT path with mocked persistence.
- Arcjet and health HTTP integration test.
- `test/auth-concurrency.postgres.test.ts` for PostgreSQL refresh/session/logout-all concurrency.
- `scripts/test-vendor-postgres.mjs`, a separate PostgreSQL harness for Vendor/Store migrations, constraints, history protections, owner concurrency, and deadlock/retry behavior. It is not part of the regular Vitest suite; the recorded 18 integrity tests passed against the disposable test resource.
- `test/app.e2e-spec.ts`, a starter root-route e2e test; it is not an auth or marketplace e2e suite.

### Vendor Application self-service implementation verification — 2026-12-11

- Focused Vendor Application service and route tests: **12/12 passed**.
- `npm test`: **64/64 tests passed** across 19 files.
- `npm run build`, `npm run lint`, `npx prisma validate`, and `git diff --check`: passed.
- Route integration tests use mocked Prisma persistence. No database was accessed or changed; no migration or PostgreSQL harness was run for this API implementation.

### Historical results (not rerun)

`memory.md` records a 46/46 ordinary test pass, a 5/5 PostgreSQL auth-concurrency pass, and successful build and lint at the latest handoff. It also records that the default e2e suite was not run and a standalone `tsc --noEmit` had test-only strict-null/mock typing errors in two auth specs. A separate earlier Arcjet note says a full 14-test run passed before a bot allowlist adjustment; after that adjustment, 13 non-socket tests passed, and a final full rerun was declined. These records refer to different checkpoints and should not be presented as a single fresh run.

### Prior Phase 2.1A verification

- `./node_modules/.bin/prisma -v` — Prisma CLI and Client both reported **7.10.1**.
- `./node_modules/.bin/prisma validate` — passed with the partial-index preview feature and pending schema.
- `./node_modules/.bin/prisma generate` — passed; generated Prisma Client 7.10.1.
- `npm run build` — passed; its `prebuild` also generated Prisma Client.
- No tests, lint, standalone typecheck, migration application, or database command was run for the original Phase 2.1A task.

### Current hardening revision verification

- `./node_modules/.bin/prisma format` — passed.
- `./node_modules/.bin/prisma validate` — passed.
- `./node_modules/.bin/prisma generate` — passed; generated Prisma Client 7.10.1.
- `npm run build` — passed; `prebuild` also generated Prisma Client 7.10.1.
- `git diff --check` — passed.
- No PostgreSQL concurrency tests or database commands were run. The versioned guard behavior is implemented but not proven against PostgreSQL.

### Vendor & Store integration harness preparation

- Added `npm run test:vendor-postgres`, backed by `scripts/test-vendor-postgres.mjs` and the already-installed `pg` package.
- The runner reads the direct test URL only from `.env.test.local`. Before opening a pool it compares the URL's SHA-256 fingerprint with a reviewed constant in the runner. It does not use `.env`, a process-provided `DATABASE_URL`, or a fallback connection.
- After that check, the runner refuses a non-empty `public` schema or a leftover `commercescale_vendor_test_` schema. It creates a random temporary schema, marks it, applies the four checked-in migrations only within that schema, and drops only that generated schema during normal/error cleanup. No rows are deleted from protected Vendor tables.
- The tests use independent PostgreSQL clients for concurrent transactions. Barriers release transactions only after each has staged the intended changes; lock-state checks poll `pg_stat_activity` to establish actual blocking before continuing. The suite asserts expected SQLSTATEs and includes a full ordered retry after an induced deadlock.
- Coverage is implemented for application lifecycle/metadata and immutability, one pending application per applicant, approval/Vendor atomicity, source immutability and uniqueness, initial and multiple active OWNER memberships, last-owner changes, READ COMMITTED and REPEATABLE READ races, concurrent ownership transfers, Vendor status checks, Store slug constraints/uniqueness, membership/Store identity immutability, DELETE/TRUNCATE protection, and deadlock/retry handling.
- `.env.test.local` is Git-ignored and has restrictive permissions; its value is not documented. The disposable Vendor harness was executed separately and passed all 18 integrity tests; cleanup later succeeded using RESTRICT-only drops.

### Harness safety revision

- Added bounded signal handling, transaction rollback and client-release cleanup, run-specific PostgreSQL `application_name` values, filtered lock observation, cancellable bounded barriers/polling, and query/lock timeouts.
- Cleanup now requires the exact generated schema, matching owner and committed marker, checks for external dependencies, and drops objects with `RESTRICT` only. Schema setup and each migration are transactional; cleanup uses a fresh pool connection when possible.
- Deadlock coverage accepts either PostgreSQL victim and retries the complete failed transfer once in canonical Vendor ID order. The retry classifier remains limited to `40001` and `40P01`; `23514` is explicitly excluded.
- Runtime checks require restrictive `.env.test.local` permissions and retain the pinned URL fingerprint. No credential values are logged.
- **Verification status:** The disposable Vendor PostgreSQL harness passed all 18 integrity tests. Its temporary schema was subsequently cleaned using RESTRICT-only drops. The harness does not run as part of Vitest.
- **Follow-up:** Every transaction cleanup now destroys its client if `ROLLBACK` fails, including setup/migration admin connections; cleanup diagnostics are recorded without replacing the original failure. READ COMMITTED owner removal and independent ownership transfers require an observed wait on the Vendor guard holder before proceeding. The transfer assertions check both source and target membership states; the recorded 18-test pass covers this suite.
- If the provider rotates the direct connection URL, the target fingerprint will no longer match and the runner will stop before connecting; review the target and fingerprint change together.

## Migrations and database status

Checked-in migrations:

1. `20261210053834_init_user_auth` — initial user, RBAC, address, session, and refresh-token schema.
2. `20261210120000_add_email_verification_tokens` — email-verification token table and relation.
3. `20261211120000_add_vendor_store_domain` — creates VendorApplication, Vendor, VendorMembership, Store, five enums, indexes, and restrictive foreign keys; adds SQL CHECK constraints and trigger-based history, approved-source, and active-owner protections.
4. `20261211130000_harden_vendor_store_integrity` — adds optional requested/current display names, restrictive membership creator and index, and guard version; adds timestamp checks and replaces/extends custom triggers for immutable identities and versioned active-owner validation.

The first two historical migrations were applied to the marked disposable PostgreSQL concurrency-test database. A separate disposable Prisma Postgres database named `commercescale_integrity_test` is reserved for isolated Vendor tests. The development deployment outcome is recorded below.

The seed script is designed to create CUSTOMER, SELLER, and ADMIN roles and permission mappings idempotently. Its current execution state in any database is not verified.

### 2026-12-11 development deployment

- Prisma Console metadata independently identifies the intended development resource as the ready `commercescale` database in the `commercescale` project, distinct from `commercescale_integrity_test` and the other disposable test resource.
- `prisma.config.ts` selects `DIRECT_URL` for Prisma CLI operations. The disposable Vendor harness uses `.env.test.local` separately.
- Before deployment, the Console ledger contained only `20261210053834_init_user_auth`; the requested three migrations were pending and the Vendor/Store relations were absent from `public`.
- The checked-in Vendor migrations were reviewed as additive: the first creates Vendor/Store objects and the second adds fields and guards to those new tables. Neither migration contains destructive table or data operations.
- Prisma Console reported no retained automated backups; PITR was available for 12 hours with a current recovery point. Prisma Console supports restoring a PITR point into a separate new database.
- The first local CLI status attempt failed because sandbox DNS/network access was restricted. The network-enabled run connected successfully; `migrate deploy` applied the three pending migrations in order. A subsequent `migrate status` exited 0 and reported the database up to date.
- Post-deployment catalog checks confirmed all four Vendor/Store tables, validated CHECK/foreign-key constraints, and enabled custom triggers from both Vendor migrations. The ledger records all four project migrations as finished with no rollback timestamps.
- `prisma validate`, `prisma generate` (Client 7.10.1), `npm run build`, `npm run lint`, and `npm test` passed. The first test attempt hit loopback `EPERM`; the permitted rerun passed 52/52 tests.
- The disposable integrity-test database was not targeted during deployment.

## Phase 2: Vendor & Store roadmap

1. Apply the reviewed migrations to development — complete 2026-12-11.
2. Application submission and admin review — implemented; approval transitions state and creates Vendor plus initial OWNER membership atomically.
3. Vendor Membership APIs and resource-scoped membership authorization — implemented; Store lifecycle operations remain pending.
4. The pinned disposable PostgreSQL harness has separate Vendor/Store integrity and production membership service modes.
5. Store lifecycle, slug normalization endpoints, and per-Vendor Store authorization remain future work.

Database schema deployment, application self-service, admin review, and Vendor membership management are implemented; Store runtime behavior remains pending.

### Admin Vendor Approval real PostgreSQL verification — 2026-12-11

- Added `npm run test:vendor-admin-postgres`, which uses the existing pinned disposable PostgreSQL harness, applies the checked-in migrations to its generated marked schema, and runs only the Admin approval/rejection cases. The harness fingerprint and target checks remain in force; no development or production database was used, and no schema or migration file changed.
- Tests load the production `AdminVendorApplicationsService` in a Nest testing module and inject a real Prisma Client backed by PrismaPg. Prisma sessions are pinned to the exact temporary schema and checked before use. Fixtures include an active verified applicant and a reviewer with ADMIN plus `seller:approve`.
- Focused results: **7/7 PostgreSQL cases passed**. They cover successful approval and decision metadata, exact display-name copy for non-null and null values, unchanged application snapshot, atomic rollback on Vendor and OWNER membership insert failures, two independent concurrent approvals with one success and one 409 conflict, approval after rejection, and rejection without Vendor/membership creation.
- The concurrency case observed both transactions in PostgreSQL lock waits, including the queued blocker chain. Exactly one Vendor and one ACTIVE OWNER membership committed. Deferred migration triggers accepted the atomic commit.
- The temporary marked schema was removed by the harness using verified RESTRICT-only drops. No CASCADE was used; `ppg` and `public` were not modified.
- Verification after implementation: `npm run build`, `npm run lint`, `npx prisma validate`, `npm test` (**81/81 across 21 files**), Node syntax check for the harness, and `git diff --check` all passed. The prior 18-case Vendor/Store integrity suite was not rerun; its earlier result remains historical and separate from these seven approval tests.
- The regular Vitest service and route tests continue to use mocked Prisma persistence; this new harness suite exercises the actual production service transaction against PostgreSQL. It does not boot the HTTP server or independently retest the global authorization guards.

### Vendor Membership API implementation — 2026-12-12

- Added `VendorMembershipsModule` with member listing, current-user active memberships, existing-user addition, role changes, suspension, reactivation, soft removal, and atomic ownership transfer. Reads and mutations use `VendorAuthorizationService`; all target membership queries include the route Vendor ID.
- Mutations update `Vendor.membershipInvariantVersion` first in a Prisma transaction, then read actor and target state. The deferred database trigger remains the final active-OWNER check. Whole transactions retry up to three attempts only for serialization/deadlock errors.
- Focused Vitest suite passed **28/28** across service and real-guard route integration specs. Persistence is mocked in these tests; the global JWT/session, role, permission, and ValidationPipe behavior is exercised at the HTTP boundary.
- `npm run test:vendor-memberships-postgres` passed **18/18** cases against the fingerprint-pinned disposable target. It loaded the production service into a Nest testing module and used actual Prisma/PostgreSQL. Cases include final-owner self-removal, concurrent OWNER removal/demotion/suspension, role transfer and rollback, membership/creator preservation on reactivation, duplicate add, cross-Vendor isolation, user eligibility, Vendor lifecycle, concurrent add/reactivation, manager revocation ordering, and concurrent transfers.
- Concurrency cases used separate Prisma pools and explicit barriers, and observed the guard lock wait in `pg_stat_activity`. The final run cleaned its temporary schema with RESTRICT-only drops. No development or production database was accessed; no Prisma schema or migration SQL changed.
- Final verification passed: `npm test` (**109/109 across 24 files**), `npm run build`, `npm run lint`, `npx prisma validate`, harness syntax check, and `git diff --check`. A read-only harness preflight confirmed zero leftover schemas and a free advisory lock.
- There is no actor-attributed membership event log and no invitation system. Store APIs remain out of scope.

## Later roadmap

- **Catalog and inventory:** planned marketplace capabilities; no corresponding modules/models exist.
- **Order and fulfillment:** planned; define seller/store order partitions and lifecycle before implementation.
- **Payment:** planned; define provider-independent payment state, idempotent event handling, and reconciliation before implementation.
- **Microservices evolution:** later phase only. The current modular monolith should establish domain ownership first; extraction would require explicit service/data boundaries and operational design.

No future-domain schema, API, or microservice implementation is represented as complete here.
