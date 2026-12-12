# CommerceScale Architecture

## Purpose and scope

CommerceScale is a multi-vendor marketplace backend. The intended product supports customer accounts and shopping alongside vendor onboarding, storefronts, orders, and payments. The repository contains the application foundation, health endpoint, authentication, authorization, security integration, Vendor Application self-service endpoints, admin review, and Vendor Membership APIs. Vendor and Store persistence is in the Prisma schema and has been applied to the development database; Store application behavior is not implemented.

This document distinguishes the **implemented architecture** from the **planned architecture**. Statements about current code are based on the repository, especially `src/`, `prisma/schema.prisma`, migrations, tests, package configuration, and README. Test execution history is summarized separately in `IMPLEMENTATION_STATUS.md` and `ENGINEERING_JOURNAL.md`.

## Implemented architecture

### Style and technology

The application is a NestJS modular monolith. Feature areas are Nest modules in one deployable application and share infrastructure through dependency injection. Microservices are a later evolution option, not the current topology.

The repository declares:

- NestJS 12 and TypeScript 6, using ESM.
- PostgreSQL with Prisma 7.10.x and the `@prisma/adapter-pg` driver adapter.
- Express as the Nest HTTP platform.
- Passport JWT for bearer-token authentication.
- Argon2 for password hashing.
- Vitest for unit, integration-style, and PostgreSQL concurrency tests.
- Arcjet for request-security evaluation.

The installed Prisma CLI and Client were verified as 7.10.1 during Phase 2.1A schema work. Other versions above are from `package.json` declarations.

### NestJS modules

| Module | Responsibility | Current scope |
|---|---|---|
| `AuthModule` | Registration, email verification, login, JWT strategy, refresh rotation, and session endpoints | Implemented; real email provider is absent |
| `AuthorizationModule` | Global role and permission metadata guards | Implemented; checks user-level RBAC only |
| `UsersModule` | User persistence queries and authenticated-user projection | Implemented |
| `HealthModule` | Public `/api/v1/health` health response | Implemented |
| `ArcjetModule` | Global Arcjet client, service, and guard | Implemented; policies are `DRY_RUN` |
| `PrismaModule` | Global Prisma service lifecycle and database client | Implemented |
| `VendorApplicationsModule` | Authenticated application submission, applicant-scoped history, and detail reads | Implemented |
| `AdminVendorApplicationsModule` | Permission-protected review queue, details, approval, and rejection | Implemented; Vendor creation is approval-transaction-only |
| `VendorMembershipsModule` | Vendor-scoped member reads, membership mutations, and ownership transfer | Implemented; authorization reads current database membership state |

`AppModule` imports Config, Prisma, Arcjet, Auth, Authorization, Health, VendorApplications, AdminVendorApplications, and VendorMemberships. Nest's sample `AppController` and `AppService` are still present. Store, Catalog, Order, and Payment runtime modules are not implemented.

### Vendor application self-service

`VendorApplicationsModule` exposes `POST /api/v1/vendor-applications`, `GET /api/v1/vendor-applications`, and `GET /api/v1/vendor-applications/:id`. Every route uses the global JWT/session guard. Submission derives `applicantUserId` from `@CurrentUser()`, allows only business snapshot fields, and maps the pending-applicant unique violation to 409. List, cursor validation, and detail queries are scoped to the authenticated applicant. The API does not expose snapshot editing, deletion, withdrawal, approval, rejection, Vendor creation, or Seller role assignment. DTOs retain free-form `businessType`, optional `displayName`, trim strings, and uppercase the two-character country code.

### Admin Vendor Application review

`AdminVendorApplicationsModule` exposes `GET /api/v1/admin/vendor-applications`, `GET /api/v1/admin/vendor-applications/:id`, and POST approve/reject actions. The controller requires both `ADMIN` and `seller:approve`; the current development RBAC data was verified read-only to assign that permission to ADMIN. List/detail projections explicitly select review-relevant applicant fields and exclude credentials and session data. Review actions take reviewer identity from `@CurrentUser()`.

Approval uses a default-isolation Prisma transaction and an atomic `UPDATE ... WHERE id = ? AND status = 'SUBMITTED'` claim. Only the winner creates a Vendor and the applicant's ACTIVE OWNER membership in the same transaction. Deferred database triggers enforce the approved-application/Vendor pair and active-owner invariant at commit. Vendor business fields are copied from the immutable application snapshot; `Vendor.displayName` copies `VendorApplication.displayName` directly, including null, and the application snapshot itself is not modified. Rejection conditionally transitions the application and records reviewer, time, and reason without deleting history. Already-decided applications return 409.

### Request lifecycle and global behavior

`src/main.ts` creates the Nest application, applies the global `/api/v1` prefix, installs a global `ValidationPipe`, and listens on the configured port (default 3000). The pipe transforms DTOs, strips non-whitelisted properties, and rejects unknown properties.

Global guards are registered using `APP_GUARD`:

- Arcjet evaluates its baseline rules and optional route metadata. Missing Arcjet configuration disables the client; evaluation failures fail open.
- JWT authentication is required unless a handler/class has `@Public()` metadata.
- Role and permission guards read metadata set by `@Roles(...)` and `@Permissions(...)` and inspect the authenticated user.

The authenticated request identity is built by `UsersService.findAuthenticatedUser` from the current database session, active user status, roles, and permission relations. No global interceptors or exception filters are registered in the inspected application source. Cross-guard ordering is not documented as a contract; any behavior that depends on ordering should be verified with a focused route test.

### Authentication and authorization

Registration creates a pending customer and an email-verification token in a transaction. The password is hashed with Argon2id. Verification tokens and refresh tokens are opaque random tokens; only their SHA-256 hashes are persisted. The email verification service consumes a valid token once and activates the pending user.

Login issues a short-lived JWT access token with `sub` (user ID) and `sid` (session ID) claims and creates a PostgreSQL-backed session with a refresh token. On each bearer-authenticated request, Passport validates the JWT, then the strategy reloads the active user and session from PostgreSQL. Current roles and permissions are therefore database-derived rather than embedded in the JWT.

Refresh rotation consumes each refresh token conditionally, creates a successor within the transaction, and revokes the session family when a consumed token is replayed. Logout revokes the current session family; logout-all revokes all active sessions for the user. Session creation, rotation, and logout-all coordinate on a transaction-scoped lock of the User row.

RBAC uses explicit `UserRole` and `RolePermission` join models. Role checks allow any role listed by the route decorator; permission checks require every listed permission. Seeded names include `CUSTOMER`, `SELLER`, and `ADMIN`. A role establishes a user-level capability only. Vendor Membership APIs use current database membership state for Vendor-scoped authorization: OWNER manages membership roles and states, MANAGER manages STAFF, and STAFF can read names and roles and remove their own membership. Global ADMIN has read-only membership oversight, while global SELLER is not proof of membership or access to any particular Vendor or Store.

### Vendor membership management

`VendorMembershipsModule` exposes `GET /api/v1/vendors/:vendorId/members`, `GET /api/v1/me/vendor-memberships`, `POST /api/v1/vendors/:vendorId/members`, `PATCH /api/v1/vendors/:vendorId/members/:membershipId/role`, suspend/reactivate actions, soft removal with `DELETE`, and `POST /api/v1/vendors/:vendorId/members/:membershipId/transfer-ownership`. Both list routes use deterministic cursor pagination with a default limit of 20 and maximum of 50. The current-user route returns active memberships only.

`VendorAuthorizationService` checks Vendor existence and reads the actor's membership for that Vendor from PostgreSQL. Global ADMIN has read-only oversight; ADMIN mutations are denied even if that user has a Vendor membership. OWNER can manage membership roles/statuses, subject to the active-owner invariant. MANAGER can add, suspend, reactivate, or remove STAFF, but cannot manage peers or owners. STAFF can list names/roles, see their own email, and remove only their own membership. OWNER and MANAGER can see member emails; ADMIN oversight can see membership-related emails. Global SELLER has no Vendor authorization meaning.

Membership mutations open a default-isolation Prisma transaction, update the Vendor's `membershipInvariantVersion` row before reading actor/target authority, then re-evaluate current state. The existing deferred PostgreSQL trigger remains the final active-OWNER check. Serialization failures and deadlocks receive up to three full-transaction attempts; owner invariant and duplicate-add conflicts become HTTP 409. Ownership transfer promotes an eligible active successor and demotes the caller's active OWNER membership in the same transaction. Removed OWNER reactivation requires `confirmOwnerRestore: true`. Membership history is retained by status changes; there is no actor-attributed event log or invitation support.

### PostgreSQL and Prisma integration

`PrismaModule` is global and provides the injected `PrismaService`. The service extends the generated Prisma client, constructs `PrismaPg` with the runtime `DATABASE_URL`, and connects/disconnects with Nest module lifecycle hooks.

`prisma.config.ts` configures the Prisma CLI to use `DIRECT_URL`; this separates the CLI's direct database connection from the application's runtime connection. The actual connection values are intentionally not documented here.

### Existing data model

`prisma/schema.prisma` defines thirteen models and seven enums. The five Vendor/Store enums and four models are present in the schema; their migrations were applied to the CommerceScale development database on 2026-12-11:

| Entity | Main relationships and constraints |
|---|---|
| `User` | Unique email; has roles, sessions, addresses, and email-verification tokens |
| `Role` | Unique name; joins users and permissions |
| `Permission` | Unique code; joins roles |
| `UserRole` | Composite primary key `(userId, roleId)`; cascades with User and Role |
| `RolePermission` | Composite primary key `(roleId, permissionId)`; cascades with Role and Permission |
| `Session` | Belongs to User; has refresh tokens; indexed by user and expiry |
| `RefreshToken` | Belongs to Session; unique token hash and replacement reference; indexed by session and expiry |
| `EmailVerificationToken` | Belongs to User; unique token hash; indexed by user and expiry |
| `Address` | Belongs to User; includes `isDefault`, with no database constraint limiting a user to one default address |
| `VendorApplication` | Belongs to applicant User; optional reviewer User; preserves typed submitted business information, including an optional requested display name, and one decision; partial unique index permits only one `SUBMITTED` application per applicant |
| `Vendor` | Has a unique immutable source application, legal/business name, optional mutable display name, typed mutable business profile, and an internal membership-invariant version |
| `VendorMembership` | Connects User and Vendor with role/status; unique `(vendorId, userId)`; optional restrictive creator reference; deferred migration trigger requires at least one active OWNER at transaction commit |
| `Store` | Belongs to one Vendor; unique Vendor and globally unique slug; migration check requires canonical lowercase slugs |

`UserStatus` contains pending verification, active, suspended, and deactivated states. `AddressType` contains home, work, and other. IDs use PostgreSQL UUIDs. The migrations create quoted model/field names matching Prisma defaults; the schema does not define explicit `@@map` or `@map` naming overrides.

The checked-in SQL migrations create the initial user/auth schema, add email-verification tokens, add the Vendor/Store domain, and add a hardening revision. The hardening revision adds optional requested application display name, optional Vendor display name, optional membership creator, and the Vendor membership-invariant version. It replaces trigger functions to make application identity/details, Vendor source application, membership identity, and Store ownership immutable. It also adds timestamp checks. These migrations were generated and manually reviewed, then applied to the development database on 2026-12-11. Post-deployment inspection confirmed the Vendor/Store tables, validated SQL constraints, enabled custom triggers, and four successful migration-ledger entries. The owner check updates the Vendor version row before recounting active OWNER memberships. This should serialize conflicting writers at READ COMMITTED; at REPEATABLE READ/SERIALIZABLE a stale competing update should abort with a serialization failure. The disposable PostgreSQL suite previously passed 18 integrity tests. The partial index is represented in Prisma with the `partialIndexes` preview feature; other CHECK constraints/triggers are custom SQL not validated by Prisma schema validation. The migration requires an approved application and its Vendor to be committed together.

The 2026-12-11 deployment preflight independently identified the `commercescale` Prisma Console database. The initial CLI failure was caused by sandbox DNS/network restrictions; the network-enabled status and deploy commands succeeded. Prisma Console showed no retained automated backups, but a 12-hour PITR window with a current recovery point and restore into a separate database. All three pending migrations were deployed, and a final status check reported the database up to date.

`scripts/test-vendor-postgres.mjs` is a separate `pg`-based integration harness. When explicitly run, it verifies a pinned fingerprint of the direct URL loaded from ignored `.env.test.local`, refuses a non-empty `public` schema or leftover test schema, creates a random temporary schema, applies the four checked-in SQL migrations there, runs constraint and concurrency cases, and drops only that schema. The reported Vendor suite result is 18 integrity tests passed; the generated temporary schema was subsequently cleaned with explicit `RESTRICT` drops. The test target is separate from the development database.

`npm run test:vendor-admin-postgres` reuses that same target verification, migrations, marked schema, and RESTRICT-only cleanup, but runs seven focused Admin review cases. It imports the production `AdminVendorApplicationsService` into a Nest testing module and injects a real Prisma Client backed by PrismaPg. Each Prisma pool sets and verifies the run-specific schema as its search path. This tests the service transaction and PostgreSQL triggers without starting the HTTP server; global role/permission guards remain covered by mocked route integration tests. The latest focused run passed 7/7, including exact nullable display-name copy, rollback on both insert failure points, one-winner concurrent approval with a 409 loser, post-rejection conflict, and rejection without Vendor creation. `npm test` passes 81/81; build, lint, Prisma validation, harness syntax, and diff checks also pass. The earlier 18-case integrity suite was not rerun in this verification.

## Current limitations

- Registration assigns only `CUSTOMER`; seller onboarding and seller role grant/revocation workflows do not exist.
- Seeded seller permissions are not backed by Store services or Store ownership checks. Vendor membership APIs do not grant global SELLER roles.
- Vendor application self-service, admin review, and Vendor membership APIs are implemented. Vendor profile editing and Store services/APIs remain unimplemented.
- Application data fields are immutable after submission and terminal applications are immutable under migration triggers. Reviewer actions are stored on the application; there is no separate event-history table.
- Applications capture an optional requested `displayName`; approval copies it to the Vendor's separate mutable display name as-is, including null. The application snapshot remains unchanged.
- Reviewer ADMIN and `seller:approve` authorization is enforced in the application layer; the database User foreign key alone does not prove reviewer authorization.
- `membershipInvariantVersion` is reserved for serialization. Membership writes acquire/update it as the guard before checking owner count. Future multi-Vendor writes must acquire guards in ascending Vendor ID order and handle deadlock/serialization retries.
- The production email-delivery implementation is intentionally unconfigured.
- Arcjet rules are in `DRY_RUN`, and Arcjet fails open on evaluation errors.
- Development migration status was verified after deployment on 2026-12-11; other environments remain unverified.
- Existing e2e coverage is a Nest starter sample; marketplace behavior has no tests because it does not exist yet.
- The separate PostgreSQL harness loads the production membership service in a marked temporary schema. Membership mode passed 18 cases and used RESTRICT-only cleanup; Vendor/Store SQL integrity remains a separate mode.

## Planned application behavior and future architecture

The following separates implemented behavior from remaining marketplace runtime work.

### Vendor and Store

Preserve the distinction between:

- **User**: an authenticated person.
- **Seller role/capability**: platform-level permission to use seller features.
- **Vendor**: the business entity participating in the marketplace.
- **Store**: a storefront owned by a Vendor.

The persistence design represents onboarding and review state with `VendorApplication`, reviewer, decision time, and rejection reason. Admin review, atomic approval with initial OWNER membership, Vendor membership management, and resource-scoped membership authorization are implemented. `Store` references its Vendor and the schema enforces one Store per Vendor. Store lifecycle and Store-level resource authorization remain future work. The pinned PostgreSQL harness has separate 18-case Vendor/Store integrity and 18-case production membership service modes.

### Order and Payment

Planned Order functionality should represent customer purchase intent and fulfillment state, with order lines retaining seller/store ownership needed for multi-vendor fulfillment. Payment should represent provider-independent payment intent/transaction state and reconcile provider events idempotently. No Order or Payment entities or APIs exist yet; exact boundaries, state machines, and provider integrations require separate design.

### Future microservices evolution

The near-term design remains a modular monolith with explicit module boundaries and a shared PostgreSQL database. If operational scale or team ownership later justifies extraction, candidate domains can be separated behind stable APIs/events. Extraction would require deliberate decisions about data ownership, transaction boundaries, outbox/event delivery, observability, and service authentication. None of those microservices or distributed mechanisms are implemented by the current repository.
