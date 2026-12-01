import { Email } from './email';
import { InvalidEmailError } from './errors';

describe('Email', () => {
  it('FR-ID01: normalizes case and surrounding spaces', () => {
    expect(Email.create('  Ana.Silva@Example.COM ').value).toBe('ana.silva@example.com');
  });

  it.each(['ana@example.com', 'a+tag@sub.example.com.br', 'x@y.co'])('accepts %s', (raw) => {
    expect(Email.create(raw).value).toBe(raw);
  });

  it.each([
    ['no at sign', 'ana.example.com'],
    ['no domain dot', 'ana@example'],
    ['two at signs', 'ana@@example.com'],
    ['an inner space', 'ana silva@example.com'],
    ['an empty local part', '@example.com'],
    ['an empty label', 'ana@example..com'],
    ['a trailing dot', 'ana@example.com.'],
    ['an empty string', ''],
  ])('rejects an address with %s', (_case, raw) => {
    expect(() => Email.create(raw)).toThrow(InvalidEmailError);
  });

  it('accepts 254 characters and rejects 255', () => {
    const domain = '@example.com';
    const atLimit = `${'a'.repeat(254 - domain.length)}${domain}`;
    const overLimit = `a${atLimit}`;

    expect(Email.create(atLimit).value).toHaveLength(254);
    expect(() => Email.create(overLimit)).toThrow(InvalidEmailError);
  });

  it('compares by normalized value', () => {
    expect(Email.create('ANA@example.com').equals(Email.create('ana@example.com'))).toBe(true);
    expect(Email.create('ana@example.com').equals(Email.create('bia@example.com'))).toBe(false);
  });
});
