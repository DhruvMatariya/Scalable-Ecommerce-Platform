-- AlterTable
ALTER TABLE "VendorApplication" ADD COLUMN     "displayName" VARCHAR(160);

-- AlterTable
ALTER TABLE "Vendor" ADD COLUMN     "displayName" VARCHAR(160),
ADD COLUMN     "membershipInvariantVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "VendorMembership" ADD COLUMN     "createdByUserId" UUID;

-- CreateIndex
CREATE INDEX "VendorMembership_createdByUserId_idx" ON "VendorMembership"("createdByUserId");

-- AddForeignKey
ALTER TABLE "VendorMembership" ADD CONSTRAINT "VendorMembership_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Keep review and withdrawal timestamps within the application lifecycle.
ALTER TABLE "VendorApplication"
    ADD CONSTRAINT "VendorApplication_decision_at_after_submitted_check"
        CHECK ("decisionAt" IS NULL OR "decisionAt" >= "submittedAt"),
    ADD CONSTRAINT "VendorApplication_withdrawn_at_after_submitted_check"
        CHECK ("withdrawnAt" IS NULL OR "withdrawnAt" >= "submittedAt");

-- Extend the original trigger without removing its insert, terminal-state,
-- deletion, or submitted-business-snapshot protections.
CREATE OR REPLACE FUNCTION "protect_vendor_application_history"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'SUBMITTED' THEN
            RAISE EXCEPTION 'Vendor applications must start in SUBMITTED status'
                USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Vendor application history cannot be deleted'
            USING ERRCODE = '23514';
    END IF;

    IF OLD."status" <> 'SUBMITTED' THEN
        RAISE EXCEPTION 'A decided vendor application is immutable'
            USING ERRCODE = '23514';
    END IF;

    IF ROW(
        NEW."id",
        NEW."createdAt",
        NEW."applicantUserId",
        NEW."businessName",
        NEW."displayName",
        NEW."businessType",
        NEW."registrationNumber",
        NEW."contactEmail",
        NEW."contactPhone",
        NEW."websiteUrl",
        NEW."addressLine1",
        NEW."addressLine2",
        NEW."city",
        NEW."region",
        NEW."postalCode",
        NEW."countryCode",
        NEW."submittedAt"
    ) IS DISTINCT FROM ROW(
        OLD."id",
        OLD."createdAt",
        OLD."applicantUserId",
        OLD."businessName",
        OLD."displayName",
        OLD."businessType",
        OLD."registrationNumber",
        OLD."contactEmail",
        OLD."contactPhone",
        OLD."websiteUrl",
        OLD."addressLine1",
        OLD."addressLine2",
        OLD."city",
        OLD."region",
        OLD."postalCode",
        OLD."countryCode",
        OLD."submittedAt"
    ) THEN
        RAISE EXCEPTION 'Submitted vendor application information and identity are immutable'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

-- Preserve the source-application relationship as immutable audit provenance.
CREATE OR REPLACE FUNCTION "require_approved_vendor_application"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE'
       AND NEW."sourceApplicationId" IS DISTINCT FROM OLD."sourceApplicationId" THEN
        RAISE EXCEPTION 'A Vendor source application cannot be changed'
            USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM "VendorApplication"
        WHERE "id" = NEW."sourceApplicationId"
          AND "status" = 'APPROVED'
    ) THEN
        RAISE EXCEPTION 'A Vendor requires an approved source application'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

-- Membership ownership identity and creator attribution are immutable; role
-- and status remain mutable through the lifecycle.
CREATE FUNCTION "protect_vendor_membership_identity"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."vendorId" IS DISTINCT FROM OLD."vendorId"
       OR NEW."userId" IS DISTINCT FROM OLD."userId"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
        RAISE EXCEPTION 'Vendor membership identity and creator cannot be changed'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "VendorMembership_protect_identity"
BEFORE UPDATE OF "vendorId", "userId", "createdByUserId" ON "VendorMembership"
FOR EACH ROW EXECUTE FUNCTION "protect_vendor_membership_identity"();

CREATE FUNCTION "protect_store_vendor_identity"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."vendorId" IS DISTINCT FROM OLD."vendorId" THEN
        RAISE EXCEPTION 'A Store Vendor cannot be changed'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "Store_protect_vendor_identity"
BEFORE UPDATE OF "vendorId" ON "Store"
FOR EACH ROW EXECUTE FUNCTION "protect_store_vendor_identity"();

-- Bump a per-Vendor version row as a real write before checking membership
-- state. Conflicting writers then serialize at READ COMMITTED and a stale
-- REPEATABLE READ/SERIALIZABLE writer receives a serialization failure.
CREATE OR REPLACE FUNCTION "enforce_vendor_active_owner"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    affected_vendor_ids UUID[];
    affected_vendor_id UUID;
    guard_vendor_id UUID;
BEGIN
    IF TG_TABLE_NAME = 'Vendor' THEN
        IF TG_OP = 'DELETE' THEN
            affected_vendor_ids := ARRAY[OLD."id"];
        ELSE
            affected_vendor_ids := ARRAY[NEW."id"];
        END IF;
    ELSIF TG_OP = 'INSERT' THEN
        affected_vendor_ids := ARRAY[NEW."vendorId"];
    ELSIF TG_OP = 'DELETE' THEN
        affected_vendor_ids := ARRAY[OLD."vendorId"];
    ELSE
        affected_vendor_ids := ARRAY[OLD."vendorId", NEW."vendorId"];
    END IF;

    FOR affected_vendor_id IN
        SELECT DISTINCT candidate_id
        FROM UNNEST(affected_vendor_ids) AS candidates(candidate_id)
        ORDER BY candidate_id
    LOOP
        UPDATE "Vendor"
        SET "membershipInvariantVersion" = "membershipInvariantVersion" + 1
        WHERE "id" = affected_vendor_id
        RETURNING "id" INTO guard_vendor_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'A Vendor must retain at least one active OWNER'
                USING ERRCODE = '23514';
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM "VendorMembership"
            WHERE "vendorId" = affected_vendor_id
              AND "role" = 'OWNER'
              AND "status" = 'ACTIVE'
        ) THEN
            RAISE EXCEPTION 'A Vendor must retain at least one active OWNER'
                USING ERRCODE = '23514';
        END IF;
    END LOOP;

    RETURN NULL;
END;
$$;

-- The guard-version-only UPDATE above must not recursively queue this check.
DROP TRIGGER "Vendor_requires_active_owner" ON "Vendor";
CREATE CONSTRAINT TRIGGER "Vendor_requires_active_owner"
AFTER INSERT OR UPDATE OF "status" OR DELETE ON "Vendor"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "enforce_vendor_active_owner"();

-- Applications and services should lock/update Vendor guard versions in
-- ascending Vendor ID order before changing memberships. Deferred checks are
-- the database backstop; inconsistent lock ordering can deadlock, in which
-- case PostgreSQL aborts one transaction and the caller must retry as needed.
