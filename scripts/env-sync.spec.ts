import { missingVariables, withValues } from './env-sync';

describe('missingVariables', () => {
  it('NFR-G25: returns the example lines whose variables the current file lacks', () => {
    const current = 'A=1\n# comment\nB = custom\n';
    const example = 'A=example\nB=example\n\n# new section\nC=3\n  D = 4\n';

    expect(missingVariables(current, example)).toEqual(['C=3', '  D = 4']);
  });

  it('keeps the values already customized in the current file', () => {
    expect(missingVariables('A=mine', 'A=theirs')).toEqual([]);
  });

  it('handles Windows line endings and commented-out assignments', () => {
    expect(missingVariables('A=1\r\n# B=2\r\n', 'A=1\r\nB=2\r\n')).toEqual(['B=2']);
  });

  it('ignores lines that are not assignments', () => {
    expect(missingVariables('', '# only a comment\n\n=no-name\n1A=invalid\n')).toEqual([]);
  });
});

describe('withValues', () => {
  it('NFR-ID06: replaces the value on the line that defines the variable and keeps every other line', () => {
    const current = '# keys\nA=old\nB=keep\n\nC=old\n';

    expect(withValues(current, { A: 'new', C: '' })).toBe('# keys\nA=new\nB=keep\n\nC=\n');
  });

  it('NFR-ID06: appends a variable the file does not define yet', () => {
    expect(withValues('A=1\n', { B: '2', C: '3' })).toBe('A=1\nB=2\nC=3\n');
  });

  it('NFR-ID06: writes a value containing = and + as it is, as base64 values do', () => {
    expect(withValues('A=1', { A: 'ab+/c==' })).toBe('A=ab+/c==\n');
  });

  it('leaves comments that mention the variable alone and handles Windows line endings', () => {
    expect(withValues('# A=commented\r\nA=1\r\n', { A: '2' })).toBe('# A=commented\nA=2\n');
  });

  it('writes into an empty file', () => {
    expect(withValues('', { A: '1' })).toBe('A=1\n');
  });
});
