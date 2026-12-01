import { isSensitiveKey, maskCpf, sanitize } from './sanitize';

describe('maskCpf', () => {
  it.each([
    ['52998224725', '***.***.***-25'],
    ['529.982.247-25', '***.***.***-25'],
    ['cpf=529.982.247-25;', 'cpf=***.***.***-25;'],
    ['a 52998224725 and 11144477735', 'a ***.***.***-25 and ***.***.***-35'],
  ])('NFR-G13: masks %s', (input, expected) => {
    expect(maskCpf(input)).toBe(expected);
  });

  it.each(['1234567890', '123456789012', 'abc', '529.982.247'])('leaves %s untouched', (input) => {
    expect(maskCpf(input)).toBe(input);
  });
});

describe('isSensitiveKey', () => {
  it.each([
    'password',
    'Password',
    'new_password',
    'currentPassword',
    'passwordHash',
    'token',
    'accessToken',
    'refresh_token',
    'id-token',
    'authorization',
    'Cookie',
    'set-cookie',
    'secret',
    'clientSecret',
    'privateKey',
    'apiKey',
  ])('treats %s as sensitive', (key) => {
    expect(isSensitiveKey(key)).toBe(true);
  });

  it.each([
    'email',
    'name',
    'tokenType',
    'passwordPolicy',
    'expiresIn',
    'userId',
    'mypassword',
    'tokens',
  ])('does not treat %s as sensitive', (key) => {
    expect(isSensitiveKey(key)).toBe(false);
  });
});

describe('sanitize', () => {
  it('returns primitives other than strings unchanged', () => {
    expect([null, undefined, 7, true].map((value) => sanitize(value))).toEqual([
      null,
      undefined,
      7,
      true,
    ]);
  });

  it('stops at the maximum depth', () => {
    expect(sanitize({ a: 1 }, 10)).toBe('[Truncated]');
    expect(sanitize({ a: 1 }, 9)).toEqual({ a: 1 });
  });
});
