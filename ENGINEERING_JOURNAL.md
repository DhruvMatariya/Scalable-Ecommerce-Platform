# Engineering Journal

This journal summarizes implementation history from the repository and `memory.md` handoff notes. **Historical** means a result or event was recorded in those notes; it was not freshly reproduced while writing this document. No tests or database commands were run for this documentation task.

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
