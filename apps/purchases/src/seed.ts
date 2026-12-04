import { loadConfig } from '@mall/config';
import { RandomIdGenerator, SystemClock } from '@mall/kernel';
import { EventOutboxWriter, PostgresOutbox } from '@mall/messaging';
import { z } from 'zod';
import { StoreAlreadyRegisteredError } from './application/errors';
import { RegisterStore } from './application/stores';
import { createPrismaClient } from './infra/prisma/create-prisma-client';
import { PrismaStoreRepository } from './infra/prisma/prisma-stores';

const seedConfigSchema = z.object({
  PURCHASES_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
});

/** The store of the fake-sefaz seed (FR-FS02), so its invoices can be approved out of the box. */
const DEMO_STORE = { name: 'Demo Store', cnpj: '11.222.333/0001-81', category: 'FASHION' };

async function seed(): Promise<void> {
  const config = loadConfig(seedConfigSchema);
  const prisma = createPrismaClient(config.PURCHASES_DATABASE_URL);
  const ids = new RandomIdGenerator();
  const clock = new SystemClock();
  try {
    // The StoreRegistered event waits in the outbox until the purchases service relays it.
    await new RegisterStore(
      new PrismaStoreRepository(
        prisma,
        new EventOutboxWriter(new PostgresOutbox(clock), ids, clock),
      ),
      ids,
      clock,
    ).execute(DEMO_STORE);
    process.stdout.write('demo store registered\n');
  } catch (error) {
    if (!(error instanceof StoreAlreadyRegisteredError)) {
      throw error;
    }
    process.stdout.write('demo store already registered, left unchanged\n');
  } finally {
    await prisma.$disconnect();
  }
}

seed().catch((error: unknown) => {
  process.stderr.write(`seed failed: ${String(error)}\n`);
  process.exit(1);
});
