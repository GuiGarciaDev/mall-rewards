import { InvalidQrCodeError } from './errors';
import { InvoiceKey } from './invoice-key';

export interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

const MAX_QR_CODE_LENGTH = 1_000;
const SUPPORTED_QR_VERSIONS = new Set(['2', '3']);
const ISSUE_DAY_FIELD = 3;

/**
 * What the customer submits: the bare access key, or the content of the DANFE QR code (ADR 0014).
 * Only the QR code of an invoice issued in offline contingency carries the issue day, which the
 * key lacks; FR-PU08b needs it when SEFAZ does not know the invoice yet.
 */
export class InvoiceReference {
  private constructor(
    readonly key: InvoiceKey,
    readonly contingencyIssueDay: CalendarDay | null,
  ) {}

  static parse(input: string): InvoiceReference {
    const text = input.trim();
    if (/^[\d\s]+$/.test(text)) {
      return InvoiceReference.fromKey(InvoiceKey.parse(text));
    }
    return InvoiceReference.fromQrCode(text);
  }

  static fromKey(key: InvoiceKey): InvoiceReference {
    return new InvoiceReference(key, null);
  }

  static restore(key: InvoiceKey, contingencyIssueDay: CalendarDay | null): InvoiceReference {
    return new InvoiceReference(key, contingencyIssueDay);
  }

  /**
   * Layouts 2.00 and 3.00 of the MOC DANFE NFC-e: `p=key|version|environment|...`; in offline
   * contingency the fourth field is the two-digit issue day. Its signature is not checked: the day
   * can only delay a rejection, never approve an invoice SEFAZ does not know.
   */
  private static fromQrCode(text: string): InvoiceReference {
    if (text.length > MAX_QR_CODE_LENGTH) {
      throw new InvalidQrCodeError('it is too long');
    }
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new InvalidQrCodeError('it is neither an access key nor a URL');
    }
    const parameter = url.searchParams.get('p');
    if (parameter === null) {
      throw new InvalidQrCodeError('it has no p parameter');
    }

    const fields = parameter.split('|');
    const key = InvoiceKey.parse(fields[0] ?? '');
    if (!SUPPORTED_QR_VERSIONS.has(fields[1] ?? '')) {
      throw new InvalidQrCodeError('only versions 2 and 3 are supported');
    }
    if (!key.isOfflineContingency) {
      return new InvoiceReference(key, null);
    }
    return new InvoiceReference(key, issueDay(key, fields[ISSUE_DAY_FIELD]));
  }
}

function issueDay(key: InvoiceKey, field: string | undefined): CalendarDay {
  if (field === undefined || !/^\d{2}$/.test(field)) {
    throw new InvalidQrCodeError('the issue day of a contingency invoice is missing');
  }
  const day = Number(field);
  const daysInMonth = new Date(Date.UTC(key.issueYear, key.issueMonth, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) {
    throw new InvalidQrCodeError('the issue day does not exist in the month of the key');
  }
  return { year: key.issueYear, month: key.issueMonth, day };
}
