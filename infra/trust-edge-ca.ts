import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

// The E2E tests reach the stack through the edge proxy over HTTPS. They trust the local CA that
// npm run setup generated, next to the public roots, and never turn verification off.
setDefaultCACertificates([
  ...getCACertificates('default'),
  readFileSync(path.resolve(__dirname, '../keys/edge/ca.crt'), 'utf8'),
]);
