import { parseArgs } from 'node:util';
import { buildAccessKey, KeyEmission } from './domain/access-key';

const HELP = `Prints NFC-e access keys with a valid check digit (FR-FS04).

  --count <n>       how many keys (default 1, at most 10000)
  --cnpj <digits>   issuer CNPJ, 14 digits (default 11222333000181)
  --month <YYMM>    issue year and month (default the current month)
  --state <code>    IBGE state code (default 35)
  --contingency     emission type 9, offline contingency
`;

function currentYymm(now: Date): string {
  return `${String(now.getUTCFullYear() % 100).padStart(2, '0')}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function fail(message: string): never {
  process.stderr.write(`${message}\n\n${HELP}`);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    count: { type: 'string', default: '1' },
    cnpj: { type: 'string', default: '11222333000181' },
    month: { type: 'string', default: currentYymm(new Date()) },
    state: { type: 'string', default: '35' },
    contingency: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

const count = Number(values.count);
if (!Number.isInteger(count) || count < 1 || count > 10_000) {
  fail('--count must be a whole number from 1 to 10000');
}
if (!/^\d{4}$/.test(values.month)) {
  fail('--month must be YYMM');
}

const keys: string[] = [];
for (let index = 0; index < count; index += 1) {
  try {
    keys.push(
      buildAccessKey({
        stateCode: Number(values.state),
        year: Number(values.month.slice(0, 2)),
        month: Number(values.month.slice(2)),
        cnpj: values.cnpj,
        series: 1,
        number: 1 + Math.floor(Math.random() * 999_999_998),
        emission: values.contingency ? KeyEmission.OFFLINE_CONTINGENCY : KeyEmission.NORMAL,
        randomCode: Math.floor(Math.random() * 100_000_000),
      }),
    );
  } catch (error: unknown) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
process.stdout.write(`${keys.join('\n')}\n`);
