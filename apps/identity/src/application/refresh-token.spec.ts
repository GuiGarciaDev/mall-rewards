import { RefreshToken } from './refresh-token';

const FAMILY = '0f8fad5b-d9cb-469f-a165-70867728950e';
const secret = (length: number) => 'a'.repeat(length);

describe('RefreshToken', () => {
  it('composes and parses <familyId>.<secret>', () => {
    const token = RefreshToken.compose(FAMILY, secret(43));

    expect(token).toBe(`${FAMILY}.${secret(43)}`);
    expect(RefreshToken.parse(token)).toEqual({ familyId: FAMILY, secret: secret(43) });
  });

  it.each([32, 128])('accepts a secret of %i characters', (length) => {
    expect(RefreshToken.parse(`${FAMILY}.${secret(length)}`)?.secret).toHaveLength(length);
  });

  it.each([
    ['a secret of 31 characters', `${FAMILY}.${secret(31)}`],
    ['a secret of 129 characters', `${FAMILY}.${secret(129)}`],
    ['text before the family', `x${FAMILY}.${secret(43)}`],
    ['text after the secret', `${FAMILY}.${secret(43)}!`],
    ['an uppercase family id', `${FAMILY.toUpperCase()}.${secret(43)}`],
    ['characters outside base64url', `${FAMILY}.${secret(42)}+`],
    ['no separator', `${FAMILY}${secret(43)}`],
    ['an empty string', ''],
  ])('rejects %s', (_case, token) => {
    expect(RefreshToken.parse(token)).toBeNull();
  });
});
