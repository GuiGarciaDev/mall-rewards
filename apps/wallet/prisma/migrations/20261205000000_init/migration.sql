-- ADR 0018: the rules of one category must not overlap, which needs equality in a GiST index.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "LedgerEntryType" AS ENUM ('CREDIT', 'DEBIT', 'REVERSAL', 'ADJUSTMENT', 'EXPIRATION');

-- CreateEnum
CREATE TYPE "LedgerOrigin" AS ENUM ('PURCHASE', 'REDEMPTION', 'ADMIN');

-- CreateTable
CREATE TABLE "wallets" (
    "customer_id" UUID NOT NULL,
    "balance" BIGINT NOT NULL,
    "version" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("customer_id"),
    -- NFR-WA03: the last defense, against any write that got past the domain and the update.
    CONSTRAINT "wallets_balance_non_negative" CHECK ("balance" >= 0)
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "sequence" BIGSERIAL NOT NULL,
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "type" "LedgerEntryType" NOT NULL,
    "points" BIGINT NOT NULL,
    "balance_after" BIGINT NOT NULL,
    "origin_type" "LedgerOrigin" NOT NULL,
    "origin_id" VARCHAR(100) NOT NULL,
    "rule_id" UUID,
    "multiplier_hundredths" INTEGER,
    "reason" VARCHAR(500),
    "actor_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("sequence"),
    CONSTRAINT "ledger_entries_balance_after_non_negative" CHECK ("balance_after" >= 0),
    CONSTRAINT "ledger_entries_points_sign" CHECK (
        ("type" IN ('CREDIT', 'REVERSAL') AND "points" > 0)
        OR ("type" IN ('DEBIT', 'EXPIRATION') AND "points" < 0)
        OR ("type" = 'ADJUSTMENT' AND "points" <> 0)
    )
);

-- CreateTable
CREATE TABLE "earning_rules" (
    "id" UUID NOT NULL,
    "category" VARCHAR(40) NOT NULL,
    "multiplier_hundredths" INTEGER NOT NULL,
    "valid_from" TIMESTAMPTZ(3) NOT NULL,
    "valid_until" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "earning_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "earning_rules_multiplier_range" CHECK ("multiplier_hundredths" BETWEEN 1 AND 1000),
    CONSTRAINT "earning_rules_period" CHECK ("valid_until" IS NULL OR "valid_until" > "valid_from"),
    -- FR-WA03: at any instant, a category has at most one rule in force.
    CONSTRAINT "earning_rules_no_overlap" EXCLUDE USING gist (
        "category" WITH =,
        tstzrange("valid_from", "valid_until", '[)') WITH &&
    )
);

-- CreateTable
CREATE TABLE "outbox_messages" (
    "id" UUID NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "exchange" VARCHAR(255) NOT NULL,
    "routing_key" VARCHAR(255) NOT NULL,
    "message_type" VARCHAR(100) NOT NULL,
    "body" JSONB NOT NULL,
    "headers" JSONB NOT NULL DEFAULT '{}',
    "expiration_ms" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbox_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_messages" (
    "consumer" VARCHAR(255) NOT NULL,
    "message_id" UUID NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "processed_messages_pkey" PRIMARY KEY ("consumer","message_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entries_id_key" ON "ledger_entries"("id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entries_type_origin_type_origin_id_key" ON "ledger_entries"("type", "origin_type", "origin_id");

-- CreateIndex
CREATE INDEX "ledger_entries_customer_id_sequence_idx" ON "ledger_entries"("customer_id", "sequence" DESC);

-- CreateIndex
CREATE INDEX "ledger_entries_customer_id_type_sequence_idx" ON "ledger_entries"("customer_id", "type", "sequence" DESC);

-- CreateIndex
CREATE INDEX "earning_rules_category_valid_from_idx" ON "earning_rules"("category", "valid_from");

-- CreateIndex
CREATE INDEX "outbox_messages_published_at_sequence_idx" ON "outbox_messages"("published_at", "sequence");

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "wallets"("customer_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- FR-WA05: the ledger is append-only. A trigger binds the table's owner, the service user, which
-- a REVOKE would not; a correction is a new entry.
CREATE FUNCTION "ledger_entries_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ledger_entries is append-only: % is not allowed', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "ledger_entries_no_update_or_delete"
    BEFORE UPDATE OR DELETE ON "ledger_entries"
    FOR EACH ROW EXECUTE FUNCTION "ledger_entries_append_only"();

CREATE TRIGGER "ledger_entries_no_truncate"
    BEFORE TRUNCATE ON "ledger_entries"
    FOR EACH STATEMENT EXECUTE FUNCTION "ledger_entries_append_only"();
