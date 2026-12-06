// Weights of the 43 digits from left to right, as the NF-e manual lists them. Purchases computes
// the same check digit its own way; the two must agree (independent proof).
const WEIGHTS = '4329876543298765432987654329876543298765432';
const NFCE_MODEL = '65';

export enum KeyEmission {
  NORMAL = '1',
  OFFLINE_CONTINGENCY = '9',
}

export interface AccessKeyFields {
  stateCode: number;
  year: number;
  month: number;
  cnpj: string;
  series: number;
  number: number;
  emission: KeyEmission;
  randomCode: number;
}

export function accessKeyCheckDigit(first43: string): number {
  let sum = 0;
  for (let index = 0; index < WEIGHTS.length; index += 1) {
    sum += Number(first43.charAt(index)) * Number(WEIGHTS.charAt(index));
  }
  const remainder = sum % 11;
  return remainder === 0 || remainder === 1 ? 0 : 11 - remainder;
}

export function buildAccessKey(fields: AccessKeyFields): string {
  if (!/^\d{14}$/.test(fields.cnpj)) {
    throw new RangeError('The CNPJ must have 14 digits');
  }
  const first43 = [
    pad(fields.stateCode, 2),
    pad(fields.year % 100, 2),
    pad(fields.month, 2),
    fields.cnpj,
    NFCE_MODEL,
    pad(fields.series, 3),
    pad(fields.number, 9),
    fields.emission,
    pad(fields.randomCode, 8),
  ].join('');
  if (first43.length !== 43) {
    throw new RangeError('A field does not fit its width in the access key');
  }
  return `${first43}${String(accessKeyCheckDigit(first43))}`;
}

export function isValidAccessKey(key: string): boolean {
  return /^\d{44}$/.test(key) && accessKeyCheckDigit(key.slice(0, 43)) === Number(key.charAt(43));
}

export function cnpjOf(key: string): string {
  return key.slice(6, 20);
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}
