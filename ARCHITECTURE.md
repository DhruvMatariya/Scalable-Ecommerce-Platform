# CommerceScale Architecture

## Purpose and scope

CommerceScale is a multi-vendor marketplace backend. The intended product supports customer accounts and shopping alongside vendor onboarding, storefronts, orders, and payments. At present, the repository contains the application foundation, health endpoint, authentication, authorization, security integration, and user/address/authentication persistence. The marketplace domains are planned and are not implemented yet.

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

These versions are those declared in `package.json`; installed/runtime versions were not rechecked as part of writing this document.

### NestJS modules

| Module | Responsibility | Current scope |
|---|---|---|
| `AuthModule` | Registration, email verification, login, JWT strategy, refresh rotation, and session endpoints | Implemented; real email provider is absent |
| `AuthorizationModule` | Global role and permission metadata guards | Implemented; checks user-level RBAC only |
| `UsersModule` | User persistence queries and authenticated-user projection | Implemented |
| `HealthModule` | Public `/api/v1/health` health response | Implemented |
| `ArcjetModule` | Global Arcjet client, service, and guard | Implemented; policies are `DRY_RUN` |
| `PrismaModule` | Global Prisma service lifecycle and database client | Implemented |

`AppModule` imports Config, Prisma, Arcjet, Auth, Authorization, and Health. Nest's sample `AppController` and `AppService` are still present. There are no Vendor, Store, Catalog, Order, or Payment modules.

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

RBAC uses explicit `UserRole` and `RolePermission` join models. Role checks allow any role listed by the route decorator; permission checks require every listed permission. Seeded names include `CUSTOMER`, `SELLER`, and `ADMIN`. A role establishes a user-level capability only. The current implementation has no business membership or resource ownership model, so `SELLER` does not prove access to a particular Vendor or Store.

### PostgreSQL and Prisma integration

`PrismaModule` is global and provides the injected `PrismaService`. The service extends the generated Prisma client, constructs `PrismaPg` with the runtime `DATABASE_URL`, and connects/disconnects with Nest module lifecycle hooks.

`prisma.config.ts` configures the Prisma CLI to use `DIRECT_URL`; this separates the CLI's direct database connection from the application's runtime connection. The actual connection values are intentionally not documented here.

### Existing data model

`prisma/schema.prisma` currently defines nine models and two enums:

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

`UserStatus` contains pending verification, active, suspended, and deactivated states. `AddressType` contains home, work, and other. IDs use PostgreSQL UUIDs. The migrations create quoted model/field names matching Prisma defaults; the schema does not define explicit `@@map` or `@map` naming overrides.

The checked-in SQL migrations create the initial user/auth schema and add email-verification tokens. They do not contain vendor or commerce domain tables. A migration's presence in source does not establish whether it has been applied in any particular environment.

## Current limitations

- Registration assigns only `CUSTOMER`; seller onboarding and seller role grant/revocation workflows do not exist.
- Seeded seller and admin permission codes are not backed by Vendor/Store services or ownership checks.
- There is no distinction represented in persistence between a human User, a Seller capability, a Vendor business, and a Store.
- There is no application review history, vendor membership, store lifecycle, or resource-scoped authorization.
- The production email-delivery implementation is intentionally unconfigured.
- Arcjet rules are in `DRY_RUN`, and Arcjet fails open on evaluation errors.
- Current migration status is environment-specific and was not queried for this documentation task.
- Existing e2e coverage is a Nest starter sample; marketplace behavior has no tests because it does not exist yet.

## Planned architecture

The following is a domain direction for future work, not an implemented design or approved schema.

### Vendor and Store

Preserve the distinction between:

- **User**: an authenticated person.
- **Seller role/capability**: platform-level permission to use seller features.
- **Vendor**: the business entity participating in the marketplace.
- **Store**: a storefront owned by a Vendor.

Vendor onboarding should represent application and review state explicitly, with reviewer, decision time, and a reason for rejection. Vendor membership should connect Users to Vendors and support scoped responsibilities. Store should reference its Vendor. A Vendor-to-Store one-to-many relationship is a reasonable starting option if the product confirms that a business may manage multiple stores. The cardinalities and lifecycle policies require product approval before schema work.

### Order and Payment

Planned Order functionality should represent customer purchase intent and fulfillment state, with order lines retaining seller/store ownership needed for multi-vendor fulfillment. Payment should represent provider-independent payment intent/transaction state and reconcile provider events idempotently. No Order or Payment entities or APIs exist yet; exact boundaries, state machines, and provider integrations require separate design.

### Future microservices evolution

The near-term design remains a modular monolith with explicit module boundaries and a shared PostgreSQL database. If operational scale or team ownership later justifies extraction, candidate domains can be separated behind stable APIs/events. Extraction would require deliberate decisions about data ownership, transaction boundaries, outbox/event delivery, observability, and service authentication. None of those microservices or distributed mechanisms are implemented by the current repository.
