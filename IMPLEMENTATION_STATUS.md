# Implementation Status

This status reflects the repository inspected for the foundational documentation task. **Current verification** means checked from source/configuration during this documentation pass; no application tests, build, lint, or database commands were run. **Historically tested** refers only to results recorded in `memory.md` and is not a claim that those commands were rerun now.

## Summary

| Area | Status | Notes |
|---|---|---|
| NestJS application foundation | Implemented; historically built | Modular monolith, global prefix and validation pipe |
| Prisma/PostgreSQL infrastructure | Implemented; historical connection/validation checks recorded | Current environment connectivity was not checked |
| Authentication | Implemented; historically tested | Registration, email verification, login, JWT, refresh rotation, sessions, logout |
| Authorization | Implemented; historically tested | Database-derived user-level roles and permissions; no resource ownership |
| Arcjet | Partially implemented; historical tests recorded | Integrated but disabled when unconfigured and policies remain `DRY_RUN` |
| Vendor & Store | Not implemented | Phase 2 design and schema approval pending |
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

Source is present for these capabilities. Project handoff notes historically report successful builds and tests, but this status update did not execute them.

## Partial implementation and pending features

### Authentication and email

- Email delivery has a development/test implementation and an unconfigured production implementation. There is no provider adapter. Production registration is unavailable until an email provider is selected and configured.
- The registration endpoint only creates a pending CUSTOMER. It does not create or approve seller applications.
- Access-token/session behavior is implemented, but it depends on PostgreSQL lookup on authenticated requests.

### Authorization and security

- `SELLER`, seller permissions, and `seller:approve` exist in the RBAC seed, but there is no application workflow to grant seller access or enforce it against Vendor/Store resources.
- No Vendor membership, Store ownership policy, or shared ownership guard exists.
- Arcjet does not currently enforce rate limits or bot rules because policies are `DRY_RUN`. Evaluation errors fail open; absent configuration disables Arcjet.
- Trusted ingress/client IP behavior and production live-policy tuning are not verified in this repository review.

## Known technical debt and security follow-up

- Create scoped membership/ownership checks for any Vendor or Store route; global SELLER role checks are insufficient for resource authorization.
- Define auditable onboarding decisions, role grants/revocations, and lifecycle transitions before implementing Vendor approval.
- Select and implement production email delivery, including operational failure handling.
- Review Arcjet fail-open behavior and `DRY_RUN` policies against production availability and abuse-control requirements before changing enforcement.
- Review Argon2id parameters for production capacity and current security requirements.
- Review configuration validation and operational startup behavior for required database/JWT settings before deployment.
- Address the historically recorded standalone TypeScript test typing errors in `auth.routes.integration.spec.ts` and `email-verification.service.spec.ts` when test-maintenance work is scheduled.
- `Address.isDefault` has no schema-level constraint ensuring at most one default address per user.
- README remains largely starter documentation, and migration wording does not identify an environment.

These items are follow-up areas inferred from the implementation; this document does not claim a complete external security review.

## Tests and verification

### Test inventory

- Unit specs for AuthService, password/token/session/email verification services, JWT strategy, UsersService, RBAC guards, health, app sample, and Arcjet components.
- Mocked HTTP auth route integration tests using the real Passport/JWT path with mocked persistence.
- Arcjet and health HTTP integration test.
- `test/auth-concurrency.postgres.test.ts` for PostgreSQL refresh/session/logout-all concurrency.
- `test/app.e2e-spec.ts`, a starter root-route e2e test; it is not an auth or marketplace e2e suite.

### Historical results (not rerun)

`memory.md` records a 46/46 ordinary test pass, a 5/5 PostgreSQL auth-concurrency pass, and successful build and lint at the latest handoff. It also records that the default e2e suite was not run and a standalone `tsc --noEmit` had test-only strict-null/mock typing errors in two auth specs. A separate earlier Arcjet note says a full 14-test run passed before a bot allowlist adjustment; after that adjustment, 13 non-socket tests passed, and a final full rerun was declined. These records refer to different checkpoints and should not be presented as a single fresh run.

No tests, build, lint, typecheck, or database verification were executed for this documentation task.

## Migrations and database status

Checked-in migrations:

1. `20261210053834_init_user_auth` — initial user, RBAC, address, session, and refresh-token schema.
2. `20261210120000_add_email_verification_tokens` — email-verification token table and relation.

The project handoff notes record both migrations applied to the marked disposable PostgreSQL concurrency-test database. The README says the email verification migration has not been applied but does not say to which environment. No live database state was inspected for this status document. Therefore, migration status in development, staging, and production is **unknown**. No migration was run for this task.

The seed script is designed to create CUSTOMER, SELLER, and ADMIN roles and permission mappings idempotently. Its current execution state in any database is not verified.

## Phase 2: Vendor & Store roadmap

1. Confirm business rules: Users per Vendor, Vendors per User, Stores per Vendor, store approval requirements, review/rejection/reapplication behavior, and whether a SELLER role is granted at vendor approval.
2. Approve a model that preserves **User ≠ Seller role ≠ Vendor business ≠ Store**. Candidate concepts are VendorApplication, Vendor, VendorMembership, and Store, but no schema is approved by this document.
3. Define lifecycle states, reviewer attribution, decision timestamps/reasons, uniqueness constraints, foreign-key delete behavior, and audit requirements.
4. Review and approve Prisma schema/migration before implementation.
5. Implement application submission and admin review, then Vendor membership/profile operations.
6. Implement Store management with authorization scoped through Vendor membership, not only a global role.
7. Add unit, route, ownership, and PostgreSQL tests for state transitions, constraints, and concurrent admin decisions.

All Phase 2 items above are planned and not implemented.

## Later roadmap

- **Catalog and inventory:** planned marketplace capabilities; no corresponding modules/models exist.
- **Order and fulfillment:** planned; define seller/store order partitions and lifecycle before implementation.
- **Payment:** planned; define provider-independent payment state, idempotent event handling, and reconciliation before implementation.
- **Microservices evolution:** later phase only. The current modular monolith should establish domain ownership first; extraction would require explicit service/data boundaries and operational design.

No future-domain schema, API, or microservice implementation is represented as complete here.
