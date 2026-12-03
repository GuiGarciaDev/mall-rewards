import { Cnpj } from './cnpj';
import { InvalidInvoiceKeyError } from './errors';
import { modulo11CheckDigit } from './modulo-11';

// IBGE codes of the 27 federative units.
const STATE_CODES = new Set([
  11, 12, 13, 14, 15, 16, 17, 21, 22, 23, 24, 25, 26, 27, 28, 29, 31, 32, 33, 35, 41, 42, 43, 50,
  51, 52, 53,
]);
const NFCE_MODEL = 65;

export enum EmissionType {
  NORMAL = 1,
  OFFLINE_CONTINGENCY = 9,
}

const EMISSION_TYPES = new Set<number>([EmissionType.NORMAL, EmissionType.OFFLINE_CONTINGENCY]);

/**
 * The 44-digit access key of an NFC-e: state (2), issue year and month YYMM (4), issuer CNPJ (14),
 * model (2), series (3), number (9), emission type (1), random code (8) and check digit (1).
 */
export class InvoiceKey {
  private constructor(
    readonly value: string,
    readonly issuerCnpj: Cnpj,
  ) {}

  static parse(raw: string): InvoiceKey {
    // The DANFE prints the key in groups of four digits.
    const digits = raw.replace(/\s/g, '');
    if (!/^\d{44}$/.test(digits)) {
      throw new InvalidInvoiceKeyError('it must have 44 digits');
    }
    if (modulo11CheckDigit(digits.slice(0, 43)) !== Number(digits[43])) {
      throw new InvalidInvoiceKeyError('the check digit does not match');
    }
    if (!STATE_CODES.has(field(digits, 0, 2))) {
      throw new InvalidInvoiceKeyError('the state code does not exist');
    }
    const month = field(digits, 4, 6);
    if (month < 1 || month > 12) {
      throw new InvalidInvoiceKeyError('the issue month does not exist');
    }
    if (field(digits, 20, 22) !== NFCE_MODEL) {
      throw new InvalidInvoiceKeyError('it is not an NFC-e (model 65)');
    }
    if (!EMISSION_TYPES.has(field(digits, 34, 35))) {
      throw new InvalidInvoiceKeyError('the emission type is not valid for an NFC-e');
    }
    let issuerCnpj: Cnpj;
    try {
      issuerCnpj = Cnpj.create(digits.slice(6, 20));
    } catch {
      throw new InvalidInvoiceKeyError('the issuer CNPJ is invalid');
    }
    return new InvoiceKey(digits, issuerCnpj);
  }

  get stateCode(): number {
    return field(this.value, 0, 2);
  }

  get issueYear(): number {
    return 2000 + field(this.value, 2, 4);
  }

  get issueMonth(): number {
    return field(this.value, 4, 6);
  }

  get series(): number {
    return field(this.value, 22, 25);
  }

  get number(): number {
    return field(this.value, 25, 34);
  }

  get emissionType(): EmissionType {
    return field(this.value, 34, 35) === 9 ? EmissionType.OFFLINE_CONTINGENCY : EmissionType.NORMAL;
  }

  get isOfflineContingency(): boolean {
    return this.emissionType === EmissionType.OFFLINE_CONTINGENCY;
  }

  equals(other: InvoiceKey): boolean {
    return this.value === other.value;
  }
}

function field(digits: string, start: number, end: number): number {
  return Number(digits.slice(start, end));
}
