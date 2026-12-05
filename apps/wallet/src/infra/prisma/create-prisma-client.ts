import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/client';

export function createPrismaClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

export const UNIQUE_CONSTRAINT_VIOLATION = 'P2002';
export const SQL_EXCLUSION_VIOLATION = '23P01';

/** The SQLSTATE behind an error Prisma has no code of its own for, such as an exclusion one. */
export function hasSqlState(error: unknown, sqlState: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }
  const meta = error.meta as
    { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined;
  return meta?.driverAdapterError?.cause?.originalCode === sqlState;
}
