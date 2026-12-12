# Architecture Decision Log

This is an ADR-style record of decisions visible in the repository or supplied project context. It does not claim that a formal ADR process existed when the implementation was created. Where a choice is inferred from code, that is stated explicitly. Planned domain choices are recommendations, not approved implementation decisions.

## ADR-001: Use a modular monolith before microservices

- **Context:** The project is a multi-vendor marketplace backend and needs clear domain boundaries while the domain is still being established.
- **Decision:** Keep one NestJS application organized into modules. Microservices are a later-phase possibility.
- **Alternatives:** Split services by domain immediately; build a single unstructured application.
- **Trade-offs:** A monolith keeps local transactions and operations simpler, but requires module boundaries and dependency discipline to prevent coupling. Early service extraction adds network, deployment, and consistency costs before domain boundaries are proven.
- **Current status:** Implemented in repository structure; later microservices remain planned.
- **Record type:** Consistent with project context and implementation; no earlier formal ADR was found.

## ADR-002: Use NestJS and TypeScript

- **Context:** The backend uses Nest's module and dependency-injection model and needs typed application code.
- **Decision:** Use NestJS 12, TypeScript, and ESM, as declared by the project configuration and source imports.
- **Alternatives:** A different Node.js framework or unstructured Node.js services.
- **Trade-offs:** Nest provides modules, guards, pipes, and DI conventions; it also requires understanding framework lifecycle and provider boundaries.
- **Current status:** Implemented. Declared package ranges are in `package.json`.
- **Record type:** Inferred from the repository's explicit implementation.

## ADR-003: Use PostgreSQL with Prisma 7

- **Context:** Authentication, RBAC, sessions, and future commerce domains need relational integrity and transactions.
- **Decision:** Use PostgreSQL through Prisma 7.10.x and `@prisma/adapter-pg`.
- **Alternatives:** Another relational database/ORM or direct SQL for all persistence.
- **Trade-offs:** Relational constraints and Prisma's model layer support consistent transactional domain data; schema changes require reviewed migrations and generated-client synchronization.
- **Current status:** Implemented for current user/auth entities. Vendor/Store models and migrations are in the Prisma schema and applied to development; Order/Payment schema does not exist.
- **Record type:** Inferred from schema, migrations, and package configuration.

## ADR-004: Separate runtime pooled connection from CLI direct connection

- **Context:** Runtime and schema-management operations may require different PostgreSQL connection paths.
- **Decision:** `PrismaService` uses `DATABASE_URL`; `prisma.config.ts` uses `DIRECT_URL` for Prisma CLI operations.
- **Alternatives:** Use one connection setting for both; configure the runtime to connect directly.
- **Trade-offs:** A pooled runtime path can suit application connection management while direct CLI connectivity supports schema operations. Both settings need secure, environment-specific provisioning.
- **Current status:** Implemented in source/configuration. Actual connection values and environment provisioning are not documented here.
- **Record type:** Explicit in source comments and implementation.

## ADR-005: Persist login sessions in PostgreSQL

- **Context:** The system needs session listing, logout, logout-all, and refresh-token revocation.
- **Decision:** Persist sessions and refresh-token state in PostgreSQL.
- **Alternatives:** Stateless access and refresh tokens; an external session store.
- **Trade-offs:** Database checks enable revocation and session visibility, at the cost of database reads and transactional writes during authentication.
- **Current status:** Implemented in `Session` and `RefreshToken` models and auth services.
- **Record type:** Inferred from the implementation.

## ADR-006: Use JWT access tokens and opaque refresh tokens

- **Context:** Clients need bearer authentication and renewable sessions with replay detection.
- **Decision:** Issue JWT access tokens containing user subject and session ID; issue random opaque refresh tokens and persist only their hashes.
- **Alternatives:** Opaque access tokens with a lookup on every request; long-lived JWTs without server-side refresh state.
- **Trade-offs:** JWTs are portable and short-lived; the strategy still queries PostgreSQL to validate the session and load current authorization. Opaque refresh tokens can be revoked and rotated but require durable state.
- **Current status:** Implemented in `TokenService`, `JwtStrategy`, and `SessionService`.
- **Record type:** Inferred from the implementation.

## ADR-007: Hash passwords with Argon2id

- **Context:** User passwords must be stored in a password-hashing format rather than recoverable form.
- **Decision:** Use Argon2id with the parameters in `PasswordService` and a dummy hash path for unknown users.
- **Alternatives:** Plaintext or reversible encryption; a different password-hashing algorithm.
- **Trade-offs:** Memory-hard hashing raises the cost of offline guessing and adds CPU/memory load to authentication. Parameters should be reviewed against production capacity and current security guidance.
- **Current status:** Implemented; unit tests exist and historical test runs are recorded.
- **Record type:** Inferred from source.

## ADR-008: Rotate refresh tokens and revoke on replay

- **Context:** A stolen or reused refresh token should not silently mint multiple active successors.
- **Decision:** Consume each token once, record its successor, and revoke its session family if a consumed token is replayed.
- **Alternatives:** Reusable refresh tokens; rotation without reuse handling.
- **Trade-offs:** Rotation improves replay detection but requires transactional state changes and can invalidate a legitimate session after token theft or retry races.
- **Current status:** Implemented and covered by mocked and PostgreSQL concurrency tests according to historical project records.
- **Record type:** Inferred from implementation and test coverage.

## ADR-009: Coordinate session mutations with PostgreSQL row locks

- **Context:** Refresh rotation, session creation, and logout-all can race and otherwise leave an unintended active session/token.
- **Decision:** Serialize relevant operations using a transaction-scoped `SELECT ... FOR UPDATE` lock on the owning User row, then re-read and conditionally update refresh-token state.
- **Alternatives:** Rely only on application-level mutexes; rely only on conditional updates; lock a different shared row.
- **Trade-offs:** Database locking works across application instances and gives a transaction-level ordering point, but serializes these operations for the same user and depends on consistent lock order.
- **Current status:** Implemented. The handoff notes record PostgreSQL concurrency verification for competing rotations and both logout-all orderings.
- **Record type:** Inferred from source and tests; no standalone ADR was found.

## ADR-010: Represent RBAC relationships explicitly

- **Context:** Users can have multiple roles and roles can grant multiple permissions.
- **Decision:** Use `UserRole` and `RolePermission` join models with composite primary keys and database foreign keys.
- **Alternatives:** Store role/permission names as arrays or JSON on User; hard-code role checks throughout the application.
- **Trade-offs:** Explicit relations support database-derived current authorization and assignment timestamps. Current guards remain user-level and do not provide resource-scoped ownership by themselves.
- **Current status:** Implemented. Seed defines CUSTOMER, SELLER, ADMIN and permission records.
- **Record type:** Inferred from schema and seed.

## ADR-011: Keep Seller capability distinct from Vendor business and Store

- **Context:** Marketplace permissions and a business entity have different identity, lifecycle, and ownership requirements.
- **Decision:** Preserve User, Seller role/capability, Vendor, and Store as distinct concepts. Represent Vendor application, business, membership, and Store separately. Do not use the global SELLER role as proof of resource ownership.
- **Alternatives:** Treat a User with the SELLER role as the business; attach a single Store directly to a User.
- **Trade-offs:** Separate entities support multiple staff members and multiple Vendor memberships per User, but require scoped membership checks and lifecycle rules. The initial design intentionally limits each Vendor to one Store.
- **Current status:** The persistence design is deployed. Applicant self-service and admin review are implemented; scoped membership authorization remains pending.
- **Record type:** Approved in Phase 2 design discussion; this ADR entry is recorded now and was not a pre-existing formal ADR.

## ADR-012: Postpone production email provider integration

- **Context:** Registration requires verification delivery, but the provider choice and credentials are not established.
- **Decision:** Keep a provider abstraction, a development/test implementation, and an unconfigured production implementation. Production registration remains unavailable until a provider is implemented and configured.
- **Alternatives:** Select a provider and add credentials now; expose verification tokens directly in production responses.
- **Trade-offs:** Avoids premature provider coupling and undocumented credentials; blocks production registration until the integration is completed.
- **Current status:** Implemented as described; real provider is pending by project intent and README.
- **Record type:** Explicitly described as intentionally postponed in README and project context.

## ADR-013: Keep Arcjet policies in DRY_RUN during development

- **Context:** Arcjet integration is present, while enforcement behavior and trusted ingress configuration need operational validation.
- **Decision:** Baseline and route policies use `DRY_RUN`. Missing configuration disables the client; evaluation errors fail open.
- **Alternatives:** Enforce policies immediately; reject requests when Arcjet is unavailable.
- **Trade-offs:** Dry run allows observation without blocking traffic but provides no actual policy enforcement. Fail-open behavior favors request availability but reduces protection during Arcjet failures.
- **Current status:** Implemented. Live enforcement is not enabled.
- **Record type:** Explicit in Arcjet source and README.

## ADR-014: Future services may be extracted only after domain boundaries mature

- **Context:** Project context describes microservices as a later phase, while current domains and shared transactional needs are still being developed.
- **Decision:** Continue with the modular monolith. Treat service extraction as a future architecture change after ownership, data boundaries, and operating requirements are understood.
- **Alternatives:** Split Vendor, Catalog, Order, and Payment into services immediately.
- **Trade-offs:** Delays independent deployment and scaling, but avoids distributed transactions and premature operational complexity.
- **Current status:** Planned direction only; no microservices or inter-service contracts are implemented.
- **Record type:** Project roadmap context, not a formal recorded ADR.

## ADR-015: Enforce Vendor application and active-owner invariants in PostgreSQL

- **Context:** Reapplication must preserve historical records, only one application per User may be pending, one application may produce at most one Vendor, and every Vendor must retain an active OWNER even under concurrent membership changes.
- **Decision:** Use a partial unique index for `SUBMITTED` applications; unique foreign keys for Vendor source application and one Store per Vendor; CHECK constraints for decision metadata and canonical Store slugs; and deferred PostgreSQL constraint triggers for approved-application/Vendor pairing and active-owner existence. Protect application and domain history from physical deletion and preserve submitted application fields separately from mutable Vendor profile fields.
- **Alternatives:** Enforce these rules only in Nest services; use ordinary unique constraints that prevent reapplication; use a singleton owner constraint.
- **Trade-offs:** Database enforcement protects against concurrent or bypass writes, but custom SQL triggers are outside the Prisma schema and require manual review in future migrations. The deferred owner trigger makes Vendor creation and initial OWNER membership a single-transaction requirement. Multiple active OWNERs remain allowed.
- **Current status:** Base and hardening SQL are applied to development. The disposable PostgreSQL suite passed 18 integrity tests, and deployment catalog checks confirmed the triggers and constraints.
- **Record type:** Approved Phase 2.1A database design and implementation; no earlier formal ADR existed.

## ADR-016: Serialize Vendor membership invariants with a versioned guard row

- **Context:** A deferred `SELECT FOR UPDATE` of an otherwise unchanged Vendor row can leave REPEATABLE READ transactions checking stale membership snapshots.
- **Decision:** Use `Vendor.membershipInvariantVersion` as a transactional guard. The deferred owner validator increments it before counting active OWNER memberships. The internal version update is excluded from the Vendor status-validation trigger to avoid recursion. Keep multiple active OWNERs allowed and require Vendor plus initial OWNER creation in one transaction.
- **Alternatives:** Require READ COMMITTED and reject stronger isolation; add a separate guard table; rely only on service-level locks.
- **Trade-offs:** The version write serializes writers at READ COMMITTED and causes a stale REPEATABLE READ/SERIALIZABLE updater to receive a serialization failure rather than validate against an old snapshot. Trigger checks execute late, so mixed Vendor/membership lock orders can deadlock; PostgreSQL aborts a victim and callers need retry handling. Custom trigger SQL remains outside Prisma's schema representation.
- **Current status:** Implemented in the applied hardening migration. The disposable PostgreSQL suite passed 18 integrity tests, including owner-guard concurrency coverage.
- **Record type:** Approved hardening decision, recorded here during implementation.

## ADR-017: Keep requested and current Vendor display names separate

- **Context:** The applicant's proposed public name is an application snapshot; the Vendor's display name is a mutable business profile field.
- **Decision:** Capture an optional `displayName` on `VendorApplication` and a separate optional mutable `displayName` on `Vendor`. On approval, copy the application value directly to the Vendor; if it is null, Vendor `displayName` is null. Never fall back to `businessName`. Keep the original application snapshot unchanged.
- **Alternatives:** Store only `businessName`; use application display name as the permanent Vendor value.
- **Trade-offs:** Preserves what the applicant requested while allowing the approved Vendor profile to change. Presentational fallback behavior remains a separate concern and is not persisted into Vendor `displayName`.
- **Current status:** Both fields are deployed; Admin review copies the requested value, including null, without changing the application snapshot.
- **Record type:** Approved implementation choice, resolved by the user on 2026-12-11.

## ADR-018: Reviewer ADMIN authorization remains in the application layer

- **Context:** `decisionByUserId` is a User foreign key and cannot by itself prove that the reviewer has ADMIN privileges.
- **Decision:** Enforce reviewer authorization in the application layer using current RBAC data. The migration records a reviewer and blocks self-review but does not encode the ADMIN role in a cross-table trigger.
- **Alternatives:** Add role-dependent database triggers; rely on the foreign key alone.
- **Trade-offs:** Keeps RBAC enforcement in the existing Nest authorization boundary, but review services must explicitly require ADMIN and tests must cover unauthorized reviewers.
- **Current status:** Admin review requires both the `ADMIN` role and `seller:approve` permission. A read-only query verified the permission is present and assigned to ADMIN in the CommerceScale development database. Reviewer identity comes only from the authenticated session. Self-review is denied in the service as well as prohibited by the database check.
- **Record type:** Explicitly approved boundary for this phase.

## ADR-019: Isolate Vendor/PostgreSQL integration tests in a pinned disposable target

- **Context:** The Vendor/Store migrations contain custom PostgreSQL checks and deferred triggers whose behavior cannot be validated by Prisma schema checks or mocked tests. The suite must never fall back to the development database.
- **Decision:** Keep the database suite outside the ordinary Vitest tests. Load only the direct URL from ignored `.env.test.local`, compare its SHA-256 fingerprint to a reviewed target pin before constructing a PostgreSQL pool, refuse pre-existing public-schema objects or leftover test schemas, then use a random temporary schema for migrations and test data. Drop only that generated schema in the runner's `finally` cleanup.
- **Alternatives:** Use the application `DATABASE_URL` fallback, infer the target from `current_database()` (which may be a provider-generic physical name), share the ordinary test suite, or leave persistent fixtures in public.
- **Trade-offs:** The exact connection URL must be re-reviewed and its fingerprint updated if the provider rotates it. Temporary schemas and separate connections allow repeatable cleanup and concurrency coordination, but PostgreSQL visibility/trigger behavior still requires running the dedicated suite. A process termination before cleanup can leave a prefixed schema; the runner refuses to continue until that state is reviewed.
- **Current status:** The pinned disposable harness has run; the reported Vendor suite passed 18 integrity tests and its temporary schema was cleaned with RESTRICT-only drops. The development database is a separately verified resource.
- **Record type:** Safety design recorded during harness implementation; not a prior formal ADR.

## ADR-020: Enforce Vendor membership policy from current database state

- **Context:** Global roles do not prove access to a particular Vendor, and membership mutations must preserve the PostgreSQL active-OWNER invariant during concurrent operations.
- **Decision:** Use a feature-scoped `VendorAuthorizationService` that reads the actor's membership from PostgreSQL. For every mutation, first update that Vendor's `membershipInvariantVersion` row inside the transaction, then evaluate actor and target state. Keep the deferred PostgreSQL trigger as the authoritative owner-count check.
- **Authorization policy:** OWNER has full membership administration except generic self role/status changes; self-removal and final-owner safety follow the approved member rules. MANAGER can add/manage STAFF only and may self-remove. STAFF has read access, sees only their own email, and may self-remove. Global ADMIN has membership read-only access and cannot bypass Vendor-scoped mutation authorization. Global SELLER is not used as Vendor membership proof.
- **Lifecycle:** Only ACTIVE, email-verified users may be added/reactivated. Addition conflicts if a membership already exists. Reactivation reuses the existing row and immutable creator. Reactivating a removed OWNER requires explicit confirmation. Vendor SUSPENDED/CLOSED states permit reads and block mutations. Ownership transfer promotes an active eligible successor and demotes the caller's OWNER row atomically.
- **Alternatives:** Use global SELLER or ADMIN for mutations; authorize from JWT role claims; enforce owner count only with application-side prechecks; physically delete membership rows.
- **Trade-offs:** Database reads and one guard-row update are required for each mutation, but concurrent authorization is linearized with membership changes and PostgreSQL remains the invariant backstop. Retry only complete transactions for serialization/deadlock failures, bounded to three attempts.
- **Limitations:** `createdByUserId` records initial creator only. Later role/status changes have no actor-attributed event history. Invitations, Store APIs, and global permission/seed changes are excluded.
- **Current status:** Implemented and tested. The focused Vitest suite passed 28/28. The production service passed 18/18 real PostgreSQL membership cases on the pinned disposable target; the generated temporary schema was removed with RESTRICT-only cleanup. No schema/migration SQL was changed.
- **Record type:** Explicitly approved Phase 3 policy and implementation decision.

## Development migration deployment record — 2026-12-11

- Prisma Console identified the selected development resource as the `commercescale` database in the `commercescale` project, separate from disposable test resources.
- `prisma.config.ts` selects `DIRECT_URL` for CLI operations. Before deployment, the Console ledger contained only the initial auth migration; the three pending migrations were unapplied and Vendor/Store tables were absent from `public`.
- No retained automated backup was listed. A current 12-hour PITR window and restore into a separate database were available.
- The initial sandboxed CLI error was caused by DNS/network restrictions. With network access, `prisma migrate deploy` applied all three pending migrations. A final `migrate status` reported the database up to date.
- Post-deployment catalog inspection verified all four Vendor/Store tables, the migrations' CHECK and foreign-key constraints, enabled custom triggers, and all four successful migration-ledger rows.
- Prisma validation and Client generation passed, as did build, lint, and 52/52 unit tests. The first unit-test run's loopback `EPERM` failures passed when rerun with loopback access.
