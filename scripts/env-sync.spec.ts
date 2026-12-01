import { missingVariables } from './env-sync';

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
