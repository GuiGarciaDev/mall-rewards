import { InvalidCursorError } from './errors';

/** FR-WA08: opaque to the client, the sequence of the last entry of the page. */
export function encodeCursor(sequence: number): string {
  return Buffer.from(String(sequence), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): number {
  const text = Buffer.from(cursor, 'base64url').toString('utf8');
  const sequence = Number(text);
  if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(sequence)) {
    throw new InvalidCursorError();
  }
  return sequence;
}
