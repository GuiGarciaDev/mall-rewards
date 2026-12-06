import { loadConfig } from '@mall/config';
import { RandomIdGenerator, SystemClock } from '@mall/kernel';
import { EventOutboxWriter, PostgresOutbox } from '@mall/messaging';
import { z } from 'zod';
import { EnsureAdmin } from './application/use-cases';
import { Argon2PasswordHasher } from './infra/crypto/crypto-adapters';
import { createPrismaClient } from './infra/prisma/create-prisma-client';
import { PrismaUserRepository } from './infra/prisma/prisma-user.repository';

const seedConfigSchema = z.object({
  IDENTITY_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  IDENTITY_ADMIN_NAME: z.string().min(1).default('Mall Admin'),
  IDENTITY_ADMIN_EMAIL: z.string().min(1),
  IDENTITY_ADMIN_PASSWORD: z.string().min(1),
});

async function seed(): Promise<void> {
  const config = loadConfig(seedConfigSchema);
  const prisma = createPrismaClient(config.IDENTITY_DATABASE_URL);
  const ids = new RandomIdGenerator();
  const clock = new SystemClock();
  try {
    // The admin's UserRegistered waits in the outbox until the identity service relays it.
    const result = await new EnsureAdmin(
      new PrismaUserRepository(
        prisma,
        new EventOutboxWriter(new PostgresOutbox(clock), ids, clock),
      ),
      new Argon2PasswordHasher(),
      ids,
      clock,
    ).execute({
      name: config.IDENTITY_ADMIN_NAME,
      email: config.IDENTITY_ADMIN_EMAIL,
      password: config.IDENTITY_ADMIN_PASSWORD,
    });
    process.stdout.write(
      result.created ? 'admin user created\n' : 'admin user already exists, left unchanged\n',
    );
  } finally {
    await prisma.$disconnect();
  }
}

seed().catch((error: unknown) => {
  process.stderr.write(`seed failed: ${String(error)}\n`);
  process.exit(1);
});
