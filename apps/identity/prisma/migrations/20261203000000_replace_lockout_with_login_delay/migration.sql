-- The account lockout became a progressive delay kept in Redis per login identifier (FR-ID11), and
-- the version column only served the lockout's optimistic locking.
ALTER TABLE "users" DROP COLUMN "failed_login_attempts",
DROP COLUMN "locked_until",
DROP COLUMN "version";
