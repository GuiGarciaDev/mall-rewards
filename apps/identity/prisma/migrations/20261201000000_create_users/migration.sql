-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('CUSTOMER', 'MERCHANT', 'ADMIN');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "cpf" CHAR(11),
    "password_hash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "failed_login_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_cpf_key" ON "users"("cpf");


-- Defense in depth: the domain enforces these rules, the database refuses to store anything else.
ALTER TABLE "users" ADD CONSTRAINT "users_cpf_digits" CHECK ("cpf" ~ '^[0-9]{11}$');
ALTER TABLE "users" ADD CONSTRAINT "users_customer_has_cpf" CHECK ("role" <> 'CUSTOMER' OR "cpf" IS NOT NULL);
ALTER TABLE "users" ADD CONSTRAINT "users_email_lowercase" CHECK ("email" = lower("email"));
ALTER TABLE "users" ADD CONSTRAINT "users_failed_login_attempts_non_negative" CHECK ("failed_login_attempts" >= 0);
