import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // Not required by `prisma generate`, which runs on install without a database.
  datasource: { url: process.env['IDENTITY_DATABASE_URL'] ?? '' },
});
