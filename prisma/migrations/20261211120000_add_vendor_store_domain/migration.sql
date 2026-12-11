-- CreateEnum
CREATE TYPE "VendorApplicationStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "VendorStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "VendorMembershipRole" AS ENUM ('OWNER', 'MANAGER', 'STAFF');

-- CreateEnum
CREATE TYPE "VendorMembershipStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'REMOVED');

-- CreateEnum
CREATE TYPE "StoreStatus" AS ENUM ('DRAFT', 'ACTIVE', 'SUSPENDED', 'CLOSED');

-- CreateTable
CREATE TABLE "VendorApplication" (
    "id" UUID NOT NULL,
    "applicantUserId" UUID NOT NULL,
    "status" "VendorApplicationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "businessName" VARCHAR(200) NOT NULL,
    "businessType" VARCHAR(80) NOT NULL,
    "registrationNumber" VARCHAR(100),
    "contactEmail" VARCHAR(320) NOT NULL,
    "contactPhone" VARCHAR(32) NOT NULL,
    "websiteUrl" VARCHAR(2048),
    "addressLine1" VARCHAR(255) NOT NULL,
    "addressLine2" VARCHAR(255),
    "city" VARCHAR(100) NOT NULL,
    "region" VARCHAR(100) NOT NULL,
    "postalCode" VARCHAR(20) NOT NULL,
    "countryCode" CHAR(2) NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decisionByUserId" UUID,
    "decisionAt" TIMESTAMP(3),
    "rejectionReason" VARCHAR(2000),
    "withdrawnAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VendorApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vendor" (
    "id" UUID NOT NULL,
    "sourceApplicationId" UUID NOT NULL,
    "status" "VendorStatus" NOT NULL DEFAULT 'ACTIVE',
    "businessName" VARCHAR(200) NOT NULL,
    "businessType" VARCHAR(80) NOT NULL,
    "registrationNumber" VARCHAR(100),
    "contactEmail" VARCHAR(320) NOT NULL,
    "contactPhone" VARCHAR(32) NOT NULL,
    "websiteUrl" VARCHAR(2048),
    "addressLine1" VARCHAR(255) NOT NULL,
    "addressLine2" VARCHAR(255),
    "city" VARCHAR(100) NOT NULL,
    "region" VARCHAR(100) NOT NULL,
    "postalCode" VARCHAR(20) NOT NULL,
    "countryCode" CHAR(2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VendorMembership" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "VendorMembershipRole" NOT NULL,
    "status" "VendorMembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VendorMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Store" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "status" "StoreStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Store_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VendorApplication_applicantUserId_createdAt_idx" ON "VendorApplication"("applicantUserId", "createdAt");

-- CreateIndex
CREATE INDEX "VendorApplication_status_createdAt_idx" ON "VendorApplication"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "VendorApplication_one_pending_per_applicant_key" ON "VendorApplication"("applicantUserId") WHERE ("status" = 'SUBMITTED');

-- CreateIndex
CREATE UNIQUE INDEX "Vendor_sourceApplicationId_key" ON "Vendor"("sourceApplicationId");

-- CreateIndex
CREATE INDEX "Vendor_status_idx" ON "Vendor"("status");

-- CreateIndex
CREATE INDEX "VendorMembership_userId_status_idx" ON "VendorMembership"("userId", "status");

-- CreateIndex
CREATE INDEX "VendorMembership_vendorId_status_idx" ON "VendorMembership"("vendorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "VendorMembership_vendorId_userId_key" ON "VendorMembership"("vendorId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Store_vendorId_key" ON "Store"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "Store_slug_key" ON "Store"("slug");

-- CreateIndex
CREATE INDEX "Store_status_idx" ON "Store"("status");

-- AddForeignKey
ALTER TABLE "VendorApplication" ADD CONSTRAINT "VendorApplication_applicantUserId_fkey" FOREIGN KEY ("applicantUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorApplication" ADD CONSTRAINT "VendorApplication_decisionByUserId_fkey" FOREIGN KEY ("decisionByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_sourceApplicationId_fkey" FOREIGN KEY ("sourceApplicationId") REFERENCES "VendorApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorMembership" ADD CONSTRAINT "VendorMembership_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorMembership" ADD CONSTRAINT "VendorMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Store" ADD CONSTRAINT "Store_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints Prisma Schema Language does not currently represent.
ALTER TABLE "VendorApplication"
    ADD CONSTRAINT "VendorApplication_decision_metadata_check" CHECK (
        (
            "status" = 'SUBMITTED'
            AND "decisionByUserId" IS NULL
            AND "decisionAt" IS NULL
            AND "rejectionReason" IS NULL
            AND "withdrawnAt" IS NULL
        )
        OR (
            "status" = 'APPROVED'
            AND "decisionByUserId" IS NOT NULL
            AND "decisionByUserId" <> "applicantUserId"
            AND "decisionAt" IS NOT NULL
            AND "rejectionReason" IS NULL
            AND "withdrawnAt" IS NULL
        )
        OR (
            "status" = 'REJECTED'
            AND "decisionByUserId" IS NOT NULL
            AND "decisionByUserId" <> "applicantUserId"
            AND "decisionAt" IS NOT NULL
            AND NULLIF(BTRIM("rejectionReason"), '') IS NOT NULL
            AND "withdrawnAt" IS NULL
        )
        OR (
            "status" = 'WITHDRAWN'
            AND "decisionByUserId" IS NULL
            AND "decisionAt" IS NULL
            AND "rejectionReason" IS NULL
            AND "withdrawnAt" IS NOT NULL
        )
    );

ALTER TABLE "Store"
    ADD CONSTRAINT "Store_slug_canonical_check" CHECK (
        "slug" = LOWER("slug")
        AND "slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    );

-- Applications are immutable submitted snapshots with one terminal outcome.
CREATE FUNCTION "prevent_vendor_domain_delete"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION '% records cannot be deleted; use a lifecycle status', TG_TABLE_NAME
        USING ERRCODE = '23514';
END;
$$;

CREATE FUNCTION "protect_vendor_application_history"()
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
        NEW."applicantUserId",
        NEW."businessName",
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
        OLD."applicantUserId",
        OLD."businessName",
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
        RAISE EXCEPTION 'Submitted vendor application information is immutable'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "VendorApplication_protect_history"
BEFORE INSERT OR UPDATE OR DELETE ON "VendorApplication"
FOR EACH ROW EXECUTE FUNCTION "protect_vendor_application_history"();

CREATE TRIGGER "VendorApplication_prevent_truncate"
BEFORE TRUNCATE ON "VendorApplication"
FOR EACH STATEMENT EXECUTE FUNCTION "prevent_vendor_domain_delete"();

-- A Vendor may only reference an application after its approval.
CREATE FUNCTION "require_approved_vendor_application"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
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

CREATE TRIGGER "Vendor_require_approved_application"
BEFORE INSERT OR UPDATE OF "sourceApplicationId" ON "Vendor"
FOR EACH ROW EXECUTE FUNCTION "require_approved_vendor_application"();

CREATE FUNCTION "require_vendor_for_approved_application"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."status" = 'APPROVED' AND NOT EXISTS (
        SELECT 1
        FROM "Vendor"
        WHERE "sourceApplicationId" = NEW."id"
    ) THEN
        RAISE EXCEPTION 'An approved application requires its Vendor in the same transaction'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "VendorApplication_requires_vendor_when_approved"
AFTER INSERT OR UPDATE OF "status" ON "VendorApplication"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "require_vendor_for_approved_application"();

-- A Vendor must have at least one active OWNER at transaction commit.
-- Locking its Vendor row serializes competing owner removals across connections.
CREATE FUNCTION "enforce_vendor_active_owner"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    affected_vendor_ids UUID[];
    affected_vendor_id UUID;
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
        PERFORM 1
        FROM "Vendor"
        WHERE "id" = affected_vendor_id
        FOR UPDATE;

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

CREATE CONSTRAINT TRIGGER "Vendor_requires_active_owner"
AFTER INSERT OR UPDATE OR DELETE ON "Vendor"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "enforce_vendor_active_owner"();

CREATE CONSTRAINT TRIGGER "VendorMembership_requires_active_owner"
AFTER INSERT OR UPDATE OR DELETE ON "VendorMembership"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "enforce_vendor_active_owner"();

-- Lifecycle statuses replace physical deletion for business entities and membership history.
CREATE TRIGGER "Vendor_prevent_delete"
BEFORE DELETE ON "Vendor"
FOR EACH ROW EXECUTE FUNCTION "prevent_vendor_domain_delete"();

CREATE TRIGGER "Vendor_prevent_truncate"
BEFORE TRUNCATE ON "Vendor"
FOR EACH STATEMENT EXECUTE FUNCTION "prevent_vendor_domain_delete"();

CREATE TRIGGER "VendorMembership_prevent_delete"
BEFORE DELETE ON "VendorMembership"
FOR EACH ROW EXECUTE FUNCTION "prevent_vendor_domain_delete"();

CREATE TRIGGER "VendorMembership_prevent_truncate"
BEFORE TRUNCATE ON "VendorMembership"
FOR EACH STATEMENT EXECUTE FUNCTION "prevent_vendor_domain_delete"();

CREATE TRIGGER "Store_prevent_delete"
BEFORE DELETE ON "Store"
FOR EACH ROW EXECUTE FUNCTION "prevent_vendor_domain_delete"();

CREATE TRIGGER "Store_prevent_truncate"
BEFORE TRUNCATE ON "Store"
FOR EACH STATEMENT EXECUTE FUNCTION "prevent_vendor_domain_delete"();
