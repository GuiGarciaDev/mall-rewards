export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /^(password|passwordhash|newpassword|currentpassword|token|accesstoken|refreshtoken|idtoken|authorization|cookie|setcookie|secret|clientsecret|privatekey|apikey)$/;

const CPF = /(?<!\d)(\d{3})\.?(\d{3})\.?(\d{3})-?(\d{2})(?!\d)/g;

const MAX_DEPTH = 10;

export function maskCpf(text: string): string {
  return text.replace(
    CPF,
    (_match, _a, _b, _c, checkDigits: string) => `***.***.***-${checkDigits}`,
  );
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key.toLowerCase().replace(/[^a-z]/g, ''));
}

export function sanitize(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return maskCpf(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth >= MAX_DEPTH) {
    return '[Truncated]';
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, depth + 1));
  }
  if (value instanceof Error) {
    return sanitize(
      { type: value.name, message: value.message, stack: value.stack, cause: value.cause },
      depth,
    );
  }
  if (value instanceof Date) {
    return value;
  }

  const result: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    result[key] = isSensitiveKey(key) ? REDACTED : sanitize(nested, depth + 1);
  }
  return result;
}
