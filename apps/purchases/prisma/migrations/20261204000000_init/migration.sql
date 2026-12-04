-- CreateEnum
CREATE TYPE "PurchaseStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'UNDER_REVIEW', 'VALIDATION_DELAYED');

-- CreateTable
CREATE TABLE "stores" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "cnpj" CHAR(14) NOT NULL,
    "category" VARCHAR(40) NOT NULL,
    "active" BOOLEAN NOT NULL,
    "revision" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchases" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "invoice_key" CHAR(44) NOT NULL,
    "contingency_issue_day" DATE,
    "status" "PurchaseStatus" NOT NULL,
    "status_reason" VARCHAR(500),
    "store_id" UUID,
    "amount_cents" BIGINT,
    "issued_at" TIMESTAMPTZ(3),
    "reviewer_id" UUID,
    "review_reason" VARCHAR(500),
    "reviewed_at" TIMESTAMPTZ(3),
    "submitted_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_submissions" (
    "customer_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "daily_submissions_pkey" PRIMARY KEY ("customer_id","day")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "cpf" CHAR(11),
    "registered_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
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
CREATE UNIQUE INDEX "stores_cnpj_key" ON "stores"("cnpj");

-- CreateIndex
CREATE INDEX "stores_name_id_idx" ON "stores"("name", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_invoice_key_key" ON "purchases"("invoice_key");

-- CreateIndex
CREATE INDEX "purchases_customer_id_submitted_at_id_idx" ON "purchases"("customer_id", "submitted_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "purchases_status_updated_at_id_idx" ON "purchases"("status", "updated_at", "id");

-- CreateIndex
CREATE INDEX "outbox_messages_published_at_sequence_idx" ON "outbox_messages"("published_at", "sequence");

