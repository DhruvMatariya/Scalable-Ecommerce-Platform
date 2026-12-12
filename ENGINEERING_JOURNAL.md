# Engineering Journal

## Vendor application self-service API — 2026-12-11

- **Implemented:** Added `VendorApplicationsModule` with authenticated submission, cursor-paginated applicant history, and applicant-scoped detail reads. Registered it in `AppModule`.
- **Security decisions:** Applicant identity comes only from `@CurrentUser().id`; status is set to `SUBMITTED`; unknown body properties remain rejected. Reads bind the applicant ID into database predicates, including cursor validation. Only the known pending-application unique index maps to 409. No Vendor or membership is created and no role is granted.
- **Validation:** DTO maxima follow the Prisma column lengths. Business type remains free form; display name is optional. Text values are trimmed without case-folding business/contact values; country code is trimmed and uppercased.
- **Tests:** Added focused service and route integration coverage using real JWT/session guards and mocked Prisma persistence. Focused tests passed 12/12; the full Vitest suite passed 64/64.
- **Verification:** Build, lint, Prisma validation, and `git diff --check` passed. No database was accessed or changed.
- **Scope:** No Prisma schema, migration, or database changes. Admin review, withdrawal, Vendor Membership, and Store APIs remain out of scope.

## Admin Vendor Application review — 2026-12-11

- **Implemented:** Added `AdminVendorApplicationsModule` under `src/modules/admin/vendor-applications/` with paginated/status-filtered queue, safe detail projection, atomic approval, and conditional rejection. Registered it in `AppModule`.
- **Authorization:** Routes require both `ADMIN` and `seller:approve`. A read-only query against the CommerceScale development resource confirmed that the permission exists and is assigned to ADMIN. Reviewer identity is always taken from `@CurrentUser()`.
- **Approval:** A conditional status update claims only `SUBMITTED` applications. One Prisma transaction updates decision fields, creates a Vendor copied from the application, and creates the applicant's ACTIVE OWNER membership with the reviewer recorded as creator. Deferred database constraints check the Vendor and active owner at commit. No Store or Seller role is created.
- **Display name resolution:** Per the user's approved resolution of ADR-017, Vendor `displayName` directly copies application `displayName`, including null, with no `businessName` fallback. Submitted application fields remain unchanged.
- **Rejection:** Conditional update records reviewer, decision time, and a trimmed required reason; decided applications return 409 and history remains.
- **Verification:** Focused admin tests passed 17/17; full `npm test` passed 81/81 across 21 files. Build, lint, Prisma validation, and `git diff --check` passed. No migrations were run and no database data was changed.

This journal summarizes implementation history from the repository and handoff notes. **Historical** means a result or event was recorded at an earlier checkpoint; each dated implementation section records its own verification scope.

## Project foundation — historical handoff

- **Implemented:** The repository began as a NestJS starter and now uses ESM TypeScript, Nest modules, Vitest, PostgreSQL, and Prisma infrastructure. Health and sample root endpoints remain.
- **Why:** Establish a deployable backend foundation before adding marketplace domains.
- **Concepts:** Nest modules and providers establish feature boundaries; constructor injection manages infrastructure; ESM relative imports use `.js` extensions in TypeScript source.
- **Problems encountered:** The starter README remains largely unchanged and does not describe the current architecture. No separate architecture or decision log previously existed.
- **Verification recorded:** Handoff notes record successful builds at earlier checkpoints.
- **Unresolved:** Replace starter-oriented setup and deployment material with project-specific operational documentation when maintainers choose to update README.

## NestJS module and dependency-injection structure — repository verified

- **Implemented:** `AppModule` imports global Config, Prisma, and Arcjet integration plus Auth, Authorization, and Health modules. Prisma and Arcjet are global modules; feature services use injection.
- **Why:** Keep one modular application while separating cross-cutting infrastructure from feature areas.
- **Concepts:** `APP_GUARD` registers authentication, authorization, and security guards; `@Public`, `@Roles`, and `@Permissions` attach metadata for those guards.
- **Problems encountered:** The inspected code does not define a Vendor/Store module or resource-ownership guard. Global guard ordering is not documented as a compatibility contract.
- **Verification recorded:** Source confirms module wiring; no runtime verification was run for this journal.
- **Unresolved:** Add and test explicit resource-scoped authorization when domain entities exist.

## Prisma and PostgreSQL integration — historical handoff and repository verified

- **Implemented:** `PrismaService` uses `PrismaPg` and the runtime connection setting. `prisma.config.ts` configures the Prisma CLI to use the direct connection setting. Two checked-in migrations define user/auth tables and email verification.
- **Why:** Provide relational persistence, transactions, uniqueness, and foreign-key constraints.
- **Concepts:** Runtime pooling and CLI direct connectivity have separate configuration paths; schema changes are represented by migration SQL.
- **Problems encountered:** The project notes distinguish disposable test-database migration application from development/production database state. This is essential because a checked-in migration does not prove deployment.
- **Verification recorded:** Handoff notes record Prisma validation and a successful connection check at earlier checkpoints. They also record application of migrations to the marked disposable concurrency-test database.
- **Unresolved:** The migration state of any development or production environment was not queried here. README wording about the email migration is environment-ambiguous.

## Authentication and email verification — historical handoff

- **Implemented:** Pending customer registration, one-use email verification, login, current-user/session endpoints, logout, and logout-all. Registration assigns `CUSTOMER`; it does not create a seller application.
- **Why:** Establish account lifecycle and authenticated user identity before commerce features.
- **Concepts:** Verification token hashes are stored rather than raw tokens; token consumption and account activation occur transactionally; response errors avoid revealing credentials or provider details.
- **Problems encountered:** Production email delivery is not configured, so production registration returns unavailable. A development/test delivery implementation stores links in process memory.
- **Verification recorded:** Unit and mocked HTTP integration tests are present. Project notes record the full suite passing historically.
- **Unresolved:** Choose and implement a production email provider and define operational delivery/retry behavior.

## Password security — repository verified; historically tested

- **Implemented:** Argon2id hashing with configured parameters and dummy-hash verification for unknown users.
- **Why:** Store non-recoverable password verifiers and reduce account-enumeration timing differences.
- **Concepts:** Password hashing is deliberately expensive; a missing account follows a hash-verification path too.
- **Problems encountered:** Production resource capacity and cost-factor review are operational tasks not documented as complete.
- **Verification recorded:** Password service specs exist; handoff notes report successful historical test runs.
- **Unresolved:** Reassess Argon2 parameters against production hardware and current security requirements before deployment.

## JWTs and database-backed sessions — historical handoff

- **Implemented:** Short-lived JWT access tokens carry `sub` and `sid`; sessions and refresh token state are persisted in PostgreSQL. The JWT strategy reloads current session, account state, roles, and permissions.
- **Why:** Support bearer auth while retaining immediate session revocation and current authorization data.
- **Concepts:** Access-token validation combines signature/expiry verification with a live session lookup; refresh tokens are opaque, random, and stored as hashes.
- **Problems encountered:** This design makes each authenticated request dependent on database availability and adds lookup load, trading statelessness for revocation and current authorization.
- **Verification recorded:** JWT strategy, token, and session specs exist; route integration tests use mocked persistence. Historical notes report those suites passing.
- **Unresolved:** Production load and database failure behavior have not been evidenced by this repository review.

## Refresh-token rotation — historical handoff

- **Implemented:** Conditional token consumption, successor creation, replacement linkage, and session-family revocation when a consumed token is reused.
- **Why:** Detect replay and avoid issuing multiple valid successors from the same refresh token.
- **Concepts:** Database conditional updates act as a concurrency gate; rotation and token state transitions belong in transactions.
- **Problems encountered:** Competing refreshes can race; the system needs an explicit serialization point and must re-read state after waiting.
- **Verification recorded:** Mocked service/integration tests cover normal rotation and replay; historical project notes report test passes.
- **Unresolved:** Preserve these invariants when changing transaction boundaries or adding distributed components.

## Concurrency hardening — historical handoff

- **Implemented:** Session creation, rotation, and logout-all lock the User row with `FOR UPDATE`. Rotation re-reads the token after acquiring the lock. A dedicated PostgreSQL test runner refuses an unmarked non-empty database and uses an explicit disposable test connection.
- **Why:** Ensure competing login, refresh, and logout-all operations have a deterministic order across application processes.
- **Concepts:** A database row lock provides cross-process coordination; lock order and post-lock reads matter under transaction isolation; concurrency guarantees should be exercised against PostgreSQL rather than mocks alone.
- **Problems encountered:** Handoff notes describe a snapshot/race issue in which logout-all could otherwise leave a successor token active. They also note that PostgreSQL's reported physical database name differed from the provider resource name, so the runner uses a marker instead.
- **Verification recorded:** Historical notes report 5/5 PostgreSQL tests passing against the marked disposable database, including both logout-all/rotation lock orderings, and 46/46 ordinary tests passing.
- **Unresolved:** The standalone `tsc --noEmit` was recorded with test-only type errors in auth route integration and email verification specs. No test was rerun for this journal.

## RBAC — historical handoff and repository verified

- **Implemented:** Explicit UserRole and RolePermission join tables; seeded CUSTOMER, SELLER, and ADMIN roles and permission codes; global guards evaluate role and permission metadata.
- **Why:** Keep authorization data relational and configurable without embedding role lists in JWT claims.
- **Concepts:** Role checks and permission checks are separate. Current permissions are user-level, and permission guards require all declared permissions.
- **Problems encountered:** Seeded seller permissions can look like implemented feature authorization, but they do not perform resource ownership checks. CUSTOMER registration is the only implemented self-service role assignment in the inspected flow.
- **Verification recorded:** Guard and user service specs exist; historical test notes report passing suite runs.
- **Unresolved:** Add approval-controlled seller capability and vendor membership/ownership policies with the Phase 2 model.

## Arcjet integration — historical handoff

- **Implemented:** Global Arcjet module, client, service, guard, and route-specific rules metadata. Baseline sliding-window and bot detection policies use `DRY_RUN`.
- **Why:** Integrate security evaluation early without applying unvalidated blocking rules.
- **Concepts:** A global guard can evaluate all requests; route metadata adds policies; current fail-open handling favors application availability.
- **Problems encountered:** The Arcjet health integration test requires a local HTTP socket. Handoff notes report an initial full run and a later run that excluded this socket-backed test after the bot allowlist adjustment.
- **Verification recorded:** Historical notes record 13 non-socket tests passing after the adjustment and the health integration passing before it. A full 14-test rerun after that adjustment was not recorded as completed.
- **Unresolved:** Validate trusted client IP handling and policies in an environment-specific rollout before enabling enforcement. No policy is currently live.

## Test strategy and known gaps — historical handoff

- **Implemented:** Vitest unit specs, mocked auth route integration tests, a starter e2e spec, Arcjet/health HTTP integration coverage, and a dedicated PostgreSQL concurrency suite.
- **Why:** Separate fast service/guard feedback from database-specific transaction guarantees.
- **Concepts:** Mocks cannot prove row-lock behavior; PostgreSQL concurrency tests complement rather than replace service tests.
- **Problems encountered:** The default e2e sample is not an auth or marketplace suite. Standalone TypeScript checking has recorded test typing errors. Database-backed tests must stay confined to an explicitly marked disposable database.
- **Verification recorded:** `memory.md` records 46/46 ordinary tests, 5/5 PostgreSQL concurrency tests, successful build and lint at the latest handoff, and says the default e2e suite was not run. These are historical notes, not current execution results.
- **Unresolved:** No Vendor/Store tests exist; production migration state is unknown; e2e is not evidence of auth flow or production readiness.

## Phase 2.1A Vendor & Store persistence — initial implementation

- **Implemented:** Added `VendorApplication`, `Vendor`, `VendorMembership`, and `Store`; five corresponding enums; three inverse relations on User; a partial unique index for one submitted application per applicant; unique constraints for application-to-Vendor, Vendor membership, one Store per Vendor, and Store slug; and lookup indexes. Business information is represented with typed columns on both the immutable application snapshot and mutable Vendor profile.
- **Why:** Establish the approved relational foundation for vendor onboarding while preserving application history and separating User, seller capability, Vendor, and Store.
- **Concepts:** PostgreSQL partial unique indexes can enforce conditional uniqueness; unique foreign keys encode one-to-one relationships; restrictive foreign keys protect audit relations; deferred constraint triggers can validate cross-row invariants at transaction commit.
- **Problems encountered:** The initial owner check used only a deferred `SELECT FOR UPDATE` on Vendor. The later migration audit identified that an unchanged-row lock does not force a REPEATABLE READ transaction to refresh its snapshot. The initial trigger should not be treated as isolation-independent.
- **Verification recorded now:** Installed Prisma CLI/Client verified as 7.10.1. Exact schema partial-index syntax passed `prisma validate`; Prisma Client generation and `npm run build` succeeded. The migration was generated offline from the committed pre-change schema with `prisma migrate diff`, then manually reviewed. At that preparation point, no tests or database commands had been run and the migration was unapplied.
- **Unresolved:** Custom PostgreSQL constraints/triggers were not executed against a server. Later hardening replaced the row-lock-only approach; see the following entry.

## Phase 2.1A hardening — current schema and migration revision

- **Implemented:** Added optional requested `VendorApplication.displayName`, optional mutable `Vendor.displayName`, `VendorMembership.createdByUserId` with restrictive User relation/index, and `Vendor.membershipInvariantVersion`. Added immutable application ID/creation time, immutable Vendor source application, immutable membership identity/creator, immutable Store Vendor, and timestamp ordering checks. Created a new additive migration after the original Vendor/Store migration; neither migration was applied by this task.
- **Why:** Preserve application and ownership provenance, distinguish applicant-requested display name from mutable Vendor profile, and make owner-count validation safe under snapshot isolation.
- **Concepts:** The deferred owner trigger now performs a real update to the per-Vendor version row before counting membership rows. At READ COMMITTED, a waiter updates the latest version and its following count query sees the prior commit. At REPEATABLE READ/SERIALIZABLE, a transaction whose snapshot predates a competing guard-row update should abort on the conflicting version-row update rather than pass on stale membership state. The database version field avoids modifying Vendor business timestamps.
- **Locking:** Future membership services should update/lock all affected Vendor version rows in ascending Vendor ID order before touching membership rows. The deferred trigger remains the database backstop. Transactions that mix Vendor-first and membership-first operations can deadlock; PostgreSQL aborts one transaction, and callers need to handle retries/serialization failures.
- **Display-name decision:** `VendorApplication.displayName` is an optional requested value; `Vendor.displayName` is a separate optional mutable profile value. No approval fallback/copy rule is encoded in the schema.
- **Authorization boundary:** The database stores `decisionByUserId` and prevents self-review, but verifying that a reviewer is ADMIN remains future Nest application-layer responsibility.
- **Verification recorded now:** Prisma 7.10.1 local checks will be listed after this revision's format, validation, generation, build, and diff-check commands. No PostgreSQL integration test or database access is permitted for this task, so concurrency behavior is reasoned but not proven.
- **Unresolved:** Add PostgreSQL integration tests for READ COMMITTED and REPEATABLE READ owner-removal races, first-owner creation, deadlock/retry behavior, identity immutability, display-name fields, decision-time checks, and all preserved custom triggers before deployment. Implementing approval and membership services remains a later phase.

## Vendor & Store PostgreSQL harness — original preparation record

- **Implemented:** Added `scripts/test-vendor-postgres.mjs` and the separate `npm run test:vendor-postgres` command. The runner reads the direct URL from ignored `.env.test.local`, verifies a pinned URL fingerprint before connecting, refuses unexpected objects in `public` or a leftover harness schema, creates a random isolated schema, applies all four repository migrations inside that schema, and removes that schema in `finally` cleanup. Test records live only in that temporary schema.
- **Why:** Prisma validation and mocked service tests cannot prove PostgreSQL CHECK, trigger, isolation, or lock behavior. A fixed target check prevents an accidental fallback to the development connection; an isolated schema makes cleanup deterministic despite the Vendor history triggers rejecting row deletion.
- **Concepts:** Independent `pg` connections model concurrent transactions. Promise barriers synchronize staged transactions; lock-state polling observes PostgreSQL's actual `pg_stat_activity` wait state instead of using sleeps as the ordering mechanism. Tests cover READ COMMITTED serialization, stale REPEATABLE READ writers, overlapping ownership transfers, lock-order deadlocks, and retryable SQLSTATEs.
- **Problems encountered:** Prisma Postgres may expose a provider-generic physical `current_database()` value, so a database-name check is not sufficient. The runner pins the exact approved connection URL by a non-reversible fingerprint and also checks the target schema state before setup. This makes URL rotation an explicit review step.
- **Verification recorded:** Inspected the runner inputs, existing PostgreSQL auth harness, migration structure, custom SQL triggers, `pg` availability, and `.env.test.local` ignore/permission metadata without opening a connection. The Vendor suite was not run; no SQL or migrations were executed during this task. The target URL remains in the ignored local file and is not documented here.
- **Unresolved:** The suite's SQL and concurrency assertions have not run against PostgreSQL. The versioned Vendor guard is not claimed as proven. Run the dedicated command only after reviewing this harness; investigate any lock-state privilege limitations, deadlock timing, and PostgreSQL trigger behavior from the real result.

### Harness safety hardening — implemented, not executed

- **Implemented:** Added bounded SIGINT/SIGTERM shutdown, transaction rollback and client release, a per-run ID in every connection `application_name`, run-scoped lock observation, bounded/cancellable barriers and polling, and explicit query/lock timeouts.
- **Cleanup:** Migration and schema setup transactions roll back on failure. Cleanup uses a fresh connection when available, verifies the exact run-generated schema name, current ownership, and committed marker, checks for external dependencies, and uses `RESTRICT` for all object/schema drops. It does not use `CASCADE`.
- **Concurrency:** Client acquisition is guarded against partial `Promise.all` success. The deadlock case accepts either victim, retries the complete failed transfer once using sorted Vendor guard ordering, checks the final owner counts, and asserts SQLSTATE `23514` is not retryable.
- **Secrets:** Runtime file-mode validation and the pre-existing pinned URL fingerprint remain in place; diagnostics suppress connection details.
- **Verification:** Only static syntax and diff checks are permitted for this revision. No PostgreSQL connection, SQL, migration, or integration test is run. These safeguards and database behavior remain unverified against a live PostgreSQL instance.
- **Follow-up hardening:** Rollback failures now destroy the affected pooled connection while retaining the original operation error; the READ COMMITTED and ownership-transfer cases wait for `pg_blocking_pids` to confirm contention by the named run connection holding the Vendor guard update. The transfer scenario uses separate active source owners and targets and checks final membership states. These changes are also unexecuted.

## Vendor/Store development migration deployment — 2026-12-11

- **Target verification:** Prisma Console metadata identifies the ready `commercescale` database in the `commercescale` project; the disposable integrity-test database is a separate resource. `prisma.config.ts` uses `DIRECT_URL`, while the disposable Vendor runner reads `.env.test.local`.
- **Migration state before deployment:** The Console ledger had only the initial auth migration; the three pending migrations were unapplied and the four Vendor/Store tables were absent from `public`.
- **Migration review:** The first migration creates the Vendor/Store tables, enums, constraints and triggers. The second adds fields and replaces guard triggers on those newly created tables. No destructive table/data operations were found.
- **Recovery position:** No retained automated backup was available. PITR covered 12 hours with a current recovery point. Prisma Console supports restoring a PITR point into a separate new database.
- **Engine issue:** The sandboxed CLI's schema-engine error was traced to sandbox DNS/network isolation. Network-enabled status/deploy commands ran successfully; no engine upgrade was needed.
- **Deployment:** `prisma migrate deploy` applied `20261210120000_add_email_verification_tokens`, `20261211120000_add_vendor_store_domain`, and `20261211130000_harden_vendor_store_integrity` in order. Final `prisma migrate status` exited 0 and reported the schema up to date.
- **Post-deployment verification:** The Console ledger has all four migrations finished and no rollback timestamps. Catalog queries found VendorApplication, Vendor, VendorMembership, and Store, validated CHECK/foreign-key constraints, and all custom triggers enabled.
- **Application checks:** Prisma validation and generation passed (Client 7.10.1), build and lint passed, and `npm test` passed 52/52 after rerunning with loopback permission. No disposable test resource was targeted by deployment.

## Admin Vendor Approval PostgreSQL verification — 2026-12-11

- **Implemented:** Added the focused `npm run test:vendor-admin-postgres` command to the existing disposable Vendor harness. It dynamically imports the production `AdminVendorApplicationsService`, creates a Nest testing module, injects a real generated Prisma Client/PrismaPg adapter, and pins Prisma connections to the exact marked temporary schema. The harness's reviewed URL fingerprint, target preflight, migration SQL, owner/marker/dependency checks, and RESTRICT-only cleanup remain active.
- **Coverage:** Seven real PostgreSQL cases pass: approval commit and decision metadata; `displayName` copy including null without fallback and unchanged application snapshot; transaction rollback after controlled Vendor insert failure; transaction rollback after controlled OWNER membership insert failure; two independent reviewers concurrently approving one application; approval after rejection; and rejection metadata/history without Vendor or membership creation. Review fixtures carry ADMIN and `seller:approve` in the database.
- **Concurrency observation:** Both approval transactions were observed waiting in PostgreSQL's lock graph (one queued behind the other, with the first waiting behind the test coordinator). Releasing the coordinator produced one committed approval and one 409 conflict, with exactly one Vendor and one ACTIVE OWNER membership. No application transaction changes or retry logic were needed.
- **Implementation detail:** `tsx` does not emit legacy decorator parameter metadata, so the harness supplies the service constructor token metadata at runtime and asserts Nest injected the exact isolated Prisma client. The PostgreSQL pool sets its session search path to the run-specific schema and verifies `current_schema()` before the service is called.
- **Verification:** Focused suite **7/7 passed** and reported successful temporary-schema cleanup with RESTRICT-only drops. `npm run build`, `npm run lint`, `npx prisma validate`, `npm test` (**81/81 tests across 21 files**), `node --check scripts/test-vendor-postgres.mjs`, and `git diff --check` passed. The existing 18-test Vendor/Store integrity suite was not rerun.
- **Scope and limitations:** Real PostgreSQL coverage invokes the production service, not the HTTP controller or global guards. Existing route tests verify authorization using mocked persistence. No Prisma schema or migration SQL changed; no development or production database was accessed.

## Vendor Membership APIs — 2026-12-12

- **Implemented:** Added `src/modules/vendor-memberships/` with a module, controller, service, Vendor-scoped authorization provider, and DTOs for paginated reads, existing-user addition, role change, removed-OWNER restore confirmation, and ownership transfer. Registered the module in `AppModule`.
- **Authorization:** Mutations check Vendor status and re-read the actor's active membership after updating the Vendor invariant-version row. OWNER/MANAGER/STAFF policies, ADMIN read-only oversight, member-email privacy, and self-removal behavior follow the approved matrix. Global SELLER is not used as a membership signal.
- **Lifecycle:** User additions/reactivations require active, verified users. Membership delete is a soft status transition only. Reactivation keeps the existing row and original creator. Ownership transfer promotes the eligible successor and demotes the caller in the same transaction. Vendor SUSPENDED/CLOSED blocks mutations.
- **Concurrency/errors:** Every mutation serializes on `membershipInvariantVersion` before authorization and target reads. The migration's deferred trigger remains authoritative for active OWNER. Retryable PostgreSQL serialization/deadlock errors replay the whole transaction at most three times. Duplicate membership and owner-invariant failures return 409; unexpected database failures are not masked.
- **Tests:** Focused Vitest membership tests passed **28/28**. The real-guard route suite uses mocked persistence. The extended `scripts/test-vendor-postgres.mjs --membership-only` mode passed **18/18** against the pinned disposable target with actual Prisma and PostgreSQL, independent clients, explicit barriers, and observed lock waits. It covered transaction rollback, role transfer, reactivation attribution, owner protection, concurrent remove/demote/suspend/add/reactivation/transfer, cross-Vendor isolation, user eligibility, lifecycle blocks, and manager revocation ordering.
- **Cleanup and scope:** The harness reported temporary-schema cleanup with RESTRICT-only drops. No development/production database, Prisma schema, or migration SQL was changed. No invite provider or membership event log was added; creator attribution remains initial-creation-only.
- **Final verification:** `npm test` passed **109/109** across 24 files; `npm run build`, `npm run lint`, `npx prisma validate`, `node --check scripts/test-vendor-postgres.mjs`, and `git diff --check` passed. The pinned disposable PostgreSQL membership suite passed **18/18** and reported RESTRICT-only schema cleanup.
- **Cleanup verification:** A read-only post-run preflight found zero harness-prefixed schemas, zero non-system application schemas, zero public application objects, and a free harness advisory lock. No development or production database was accessed.
