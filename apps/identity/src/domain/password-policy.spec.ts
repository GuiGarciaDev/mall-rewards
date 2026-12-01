import { WeakPasswordError } from './errors';
import { PasswordPolicy } from './password-policy';

describe('PasswordPolicy', () => {
  it('FR-ID02: rejects 7 characters with a letter and a digit', () => {
    expect(PasswordPolicy.violations('abcdef1')).toEqual(['too short']);
  });

  it('FR-ID02: accepts 8 characters with a letter and a digit', () => {
    expect(PasswordPolicy.violations('abcdefg1')).toEqual([]);
  });

  it('FR-ID02: rejects a password without a digit', () => {
    expect(PasswordPolicy.violations('abcdefgh')).toEqual(['no digit']);
  });

  it('FR-ID02: rejects a password without a letter', () => {
    expect(PasswordPolicy.violations('12345678')).toEqual(['no letter']);
  });

  it('FR-ID02: reports every violation at once', () => {
    expect(PasswordPolicy.violations('')).toEqual(['too short', 'no letter', 'no digit']);
  });

  it('accepts 128 characters and rejects 129, which bounds the hashing cost', () => {
    expect(PasswordPolicy.violations(`a1${'x'.repeat(126)}`)).toEqual([]);
    expect(PasswordPolicy.violations(`a1${'x'.repeat(127)}`)).toEqual(['too long']);
  });

  it('counts characters, not UTF-16 units, and accepts non-ASCII letters', () => {
    expect(PasswordPolicy.violations('ção1😀😀😀😀')).toEqual([]);
    expect(PasswordPolicy.violations('ção1😀😀😀')).toEqual(['too short']);
  });

  it('accepts symbols alongside the required letter and digit', () => {
    expect(PasswordPolicy.violations('!@#$%a1 ')).toEqual([]);
  });

  it('FR-ID02: assert throws with the violations', () => {
    expect(() => {
      PasswordPolicy.assert('short1');
    }).toThrow(new WeakPasswordError(['too short']));
    expect(() => {
      PasswordPolicy.assert('abcdefg1');
    }).not.toThrow();
  });

  it('describes the violations in the error message', () => {
    expect(new WeakPasswordError(['too short', 'no digit']).message).toBe(
      'The password does not meet the policy: too short, no digit.',
    );
  });
});
