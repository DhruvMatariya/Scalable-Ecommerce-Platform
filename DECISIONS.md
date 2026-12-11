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
- **Current status:** Implemented for current user/auth entities. No Vendor/Store/Order/Payment schema exists.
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
- **Decision:** Preserve User, Seller role/capability, Vendor, and Store as distinct concepts. Vendor and Store models are not yet implemented. A future design should add explicit Vendor membership and Store-to-Vendor ownership after product cardinalities are approved.
- **Alternatives:** Treat a User with the SELLER role as the business; attach a single Store directly to a User.
- **Trade-offs:** Separate entities support multiple staff members and potentially multiple stores per business, but require scoped membership checks, lifecycle rules, and additional persistence.
- **Current status:** Distinction is a design recommendation for Phase 2. Existing code only has User/Role and seeded Seller permission names.
- **Record type:** Recommended from domain analysis; not a pre-existing formal decision.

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
