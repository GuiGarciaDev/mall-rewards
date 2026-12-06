import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { rotateSigningKeys } from '../apps/identity/src/infra/jwt/key-rotation';
import {
  encodeRetiredKeys,
  parseRetiredKeys,
  retentionMs,
} from '../apps/identity/src/infra/jwt/key-set';
import { withValues } from './env-sync';

const ACTIVE = 'IDENTITY_JWT_PRIVATE_KEY';
const NEXT = 'IDENTITY_JWT_NEXT_PRIVATE_KEY';
const RETIRED = 'IDENTITY_JWT_RETIRED_PUBLIC_KEYS';
const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 900;

const { values } = parseArgs({
  options: {
    'discard-current': { type: 'boolean', default: false },
    'env-file': { type: 'string', default: path.resolve(__dirname, '../.env') },
  },
});
const envFile = path.resolve(values['env-file']);
const discardCurrent = values['discard-current'];

const decode = (base64: string) => Buffer.from(base64, 'base64').toString('utf8');
const encode = (pem: string) => Buffer.from(pem).toString('base64');

function generatePem(): string {
  return generateKeyPairSync('rsa', {
    modulusLength: 3072,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;
}

const content = readFileSync(envFile, 'utf8');
const env = parseEnv(content);
const active = env[ACTIVE];
if (active === undefined || active === '') {
  process.stderr.write(`${ACTIVE} is missing from ${envFile}; run npm run setup first\n`);
  process.exit(1);
}

const rotated = rotateSigningKeys({
  activePem: decode(active),
  nextPem: env[NEXT] ? decode(env[NEXT]) : null,
  retired: parseRetiredKeys(env[RETIRED] ?? ''),
  now: new Date(),
  retentionMs: retentionMs(
    Number(env['ACCESS_TOKEN_TTL_SECONDS'] ?? DEFAULT_ACCESS_TOKEN_TTL_SECONDS),
  ),
  generatePem,
  discardCurrent,
});

writeFileSync(
  envFile,
  withValues(content, {
    [ACTIVE]: encode(rotated.activePem),
    [NEXT]: encode(rotated.nextPem),
    [RETIRED]: encodeRetiredKeys(rotated.retired),
  }),
);

process.stdout.write(
  discardCurrent
    ? `discarded every signing key in ${envFile} and generated new ones; follow docs/runbooks/signing-key-compromise.md\n`
    : `rotated the signing key in ${envFile}; restart identity now: docker compose up --detach --wait identity\n`,
);
