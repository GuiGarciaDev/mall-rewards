import { Cpf } from './cpf';
import { InvalidCpfError } from './errors';

describe('Cpf', () => {
  it.each(['52998224725', '11144477735', '39053344705', '00000000191'])(
    'FR-ID01: accepts the valid CPF %s without a mask',
    (raw) => {
      expect(Cpf.create(raw).value).toBe(raw);
    },
  );

  it.each([
    ['529.982.247-25', '52998224725'],
    ['111.444.777-35', '11144477735'],
    ['  529.982.247-25  ', '52998224725'],
  ])('FR-ID01: accepts the masked CPF %s and stores only the digits', (raw, digits) => {
    expect(Cpf.create(raw).value).toBe(digits);
  });

  it.each([
    ['a wrong first check digit', '52998224715'],
    ['a wrong second check digit', '52998224726'],
    ['both check digits wrong', '52998224700'],
    ['a masked CPF with a wrong check digit', '529.982.247-26'],
  ])('FR-ID01: rejects a CPF with %s', (_case, raw) => {
    expect(() => Cpf.create(raw)).toThrow(InvalidCpfError);
  });

  it.each(['00000000000', '11111111111', '55555555555', '99999999999'])(
    'FR-ID01: rejects %s, whose digits are all equal even though the check digits match',
    (raw) => {
      expect(() => Cpf.create(raw)).toThrow(InvalidCpfError);
    },
  );

  it.each([
    ['10 digits', '5299822472'],
    ['12 digits', '529982247250'],
    ['letters', '5299822472a'],
    ['a partial mask', '529.982247-25'],
    ['a dash in the wrong place', '529.982.24-725'],
    ['other separators', '529-982-247.25'],
    ['an empty string', ''],
    ['a CPF inside other text', 'cpf 52998224725'],
    ['text before a masked CPF', 'cpf 529.982.247-25'],
    ['text after a masked CPF', '529.982.247-25 ok'],
    ['text after an unmasked CPF', '52998224725 ok'],
  ])('FR-ID01: rejects input with %s', (_case, raw) => {
    expect(() => Cpf.create(raw)).toThrow(InvalidCpfError);
  });

  it('formats and masks the CPF', () => {
    const cpf = Cpf.create('52998224725');

    expect(cpf.formatted).toBe('529.982.247-25');
    expect(cpf.masked).toBe('***.***.***-25');
  });

  it('compares by value regardless of the input mask', () => {
    expect(Cpf.create('529.982.247-25').equals(Cpf.create('52998224725'))).toBe(true);
    expect(Cpf.create('52998224725').equals(Cpf.create('11144477735'))).toBe(false);
  });
});
