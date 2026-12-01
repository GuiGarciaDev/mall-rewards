import {
  checkRequirements,
  extractCoveredIds,
  extractDeclaredIds,
  extractKnownIds,
  type SourceFile,
} from './requirements';

const requirementsDoc = `
## 3. Purchases
- **FR-PU08** Technical failure goes to delayed validation.
- **FR-PU08b** Missing invoice issued less than 24h ago is delayed.
- **NFR-G01** Clean Architecture.
`;

const phaseReadme = `
# Phase

## Requirements covered

| ID | Test(s) |
|---|---|
| FR-PU08 | \`purchase.spec.ts\` |
| FR-PU08b | \`purchase.spec.ts\` |

## Technical decisions

NFR-G01 is mentioned here but is not declared as covered.
`;

describe('extractKnownIds', () => {
  it('reads every bold requirement id from the requirements document', () => {
    expect(extractKnownIds(requirementsDoc)).toEqual(new Set(['FR-PU08', 'FR-PU08b', 'NFR-G01']));
  });
});

describe('extractDeclaredIds', () => {
  it('reads only the ids listed in the covered requirements section', () => {
    expect(extractDeclaredIds(phaseReadme)).toEqual(new Set(['FR-PU08', 'FR-PU08b']));
  });

  it('returns nothing when the covered requirements section is missing', () => {
    expect(extractDeclaredIds('# Phase\n\nFR-PU08 only appears in prose.')).toEqual(new Set());
  });

  it('stops at the end of the document when the section is the last one', () => {
    const readme = '# Phase\n\nFR-PU13 in the intro.\n\n## Requirements covered\n\n| NFR-G01 | x |';

    expect(extractDeclaredIds(readme)).toEqual(new Set(['NFR-G01']));
  });

  it('stops at the next level-two heading even when long sections follow', () => {
    const readme = [
      '## Requirements covered',
      '| FR-PU08 | a.spec.ts |',
      '## Technical decisions',
      'FR-PU13 is discussed here.',
      'x'.repeat(500),
    ].join('\n');

    expect(extractDeclaredIds(readme)).toEqual(new Set(['FR-PU08']));
  });

  it('keeps reading when "##" appears in the middle of a line', () => {
    const readme = '## Requirements covered\n| FR-PU08 | see ## notes |\n| FR-PU08b | b |';

    expect(extractDeclaredIds(readme)).toEqual(new Set(['FR-PU08', 'FR-PU08b']));
  });

  it('tolerates extra spaces around the section heading', () => {
    expect(extractDeclaredIds('##   Requirements covered   \n| FR-PU08 | a |')).toEqual(
      new Set(['FR-PU08']),
    );
  });

  it.each([
    ['a deeper heading', '### Requirements covered\n| FR-PU08 | a |'],
    ['a heading with extra words', '## Requirements covered partially\n| FR-PU08 | a |'],
  ])('ignores %s that only resembles the section', (_case, readme) => {
    expect(extractDeclaredIds(readme)).toEqual(new Set());
  });
});

describe('extractCoveredIds', () => {
  it('collects ids that appear in test titles', () => {
    const source = `
      describe('Purchase', () => {
        it('FR-PU08: delays validation after technical failures', () => {});
        test("FR-PU08b: delays a recent missing invoice", () => {});
      });
    `;

    expect(extractCoveredIds(source)).toEqual(new Set(['FR-PU08', 'FR-PU08b']));
  });

  it('collects ids from parameterized test titles', () => {
    const source = `
      it.each(cases)('NFR-G02: denies %s access to %s', async () => {});
      test.each\`a\`('NFR-G03: something', () => {});
    `;

    expect(extractCoveredIds(source)).toEqual(new Set(['NFR-G02', 'NFR-G03']));
  });

  it('ignores ids that only appear outside test titles', () => {
    const source = `
      const id = 'FR-PU08';
      // FR-PU08b mentioned in a comment
      it('delays validation', () => { expect(status).toBe('FR-PU13'); });
    `;

    expect(extractCoveredIds(source)).toEqual(new Set());
  });

  it('ignores test-like text inside strings so fixtures cannot fake coverage', () => {
    const source = `
      const fixture = "it('FR-PU08: x', () => {})";
      it('parses fixtures', () => { expect(parse(fixture)).toBeDefined(); });
    `;

    expect(extractCoveredIds(source)).toEqual(new Set());
  });

  it('collects ids from template literal titles', () => {
    const source = 'it(`FR-PU08: ${String(1)} delayed`, () => {});';

    expect(extractCoveredIds(source)).toEqual(new Set(['FR-PU08']));
  });

  it('collects ids written after an interpolation in a template literal title', () => {
    const source = 'it(`case ${String(1)} covers FR-PU08b`, () => {});';

    expect(extractCoveredIds(source)).toEqual(new Set(['FR-PU08b']));
  });

  it('collects ids from describe titles', () => {
    expect(extractCoveredIds(`describe('FR-PU13: state machine', () => {});`)).toEqual(
      new Set(['FR-PU13']),
    );
  });

  it('ignores calls whose first argument is not a title', () => {
    const source = `
      it(title, () => {});
      it();
      other('FR-PU08: not a test function', () => {});
      callbacks[0]('FR-PU08b: called through an element access', () => {});
    `;

    expect(extractCoveredIds(source)).toEqual(new Set());
  });

  it('does not treat a longer id as covering its prefix', () => {
    expect(extractCoveredIds(`it('FR-PU08b: delays', () => {});`)).toEqual(new Set(['FR-PU08b']));
  });
});

describe('checkRequirements', () => {
  const known = new Set(['FR-PU08', 'FR-PU08b', 'NFR-G01']);

  it('passes when every declared id has at least one test', () => {
    const tests: SourceFile[] = [
      { path: 'a.spec.ts', content: `it('FR-PU08: x', () => {}); it('FR-PU08b: y', () => {});` },
    ];

    const result = checkRequirements({
      knownIds: known,
      phases: [{ path: 'phase-03/README.md', content: phaseReadme }],
      tests,
    });

    expect(result).toEqual({ ok: true, missing: [], unknown: [] });
  });

  it('reports declared ids without tests, with the phase that declared them', () => {
    const result = checkRequirements({
      knownIds: known,
      phases: [{ path: 'phase-03/README.md', content: phaseReadme }],
      tests: [{ path: 'a.spec.ts', content: `it('FR-PU08: x', () => {});` }],
    });

    expect(result).toEqual({
      ok: false,
      missing: [{ id: 'FR-PU08b', phase: 'phase-03/README.md' }],
      unknown: [],
    });
  });

  it('reports declared ids that do not exist in the requirements document', () => {
    const result = checkRequirements({
      knownIds: known,
      phases: [{ path: 'phase-01/README.md', content: '## Requirements covered\n| FR-XX99 | t |' }],
      tests: [{ path: 'a.spec.ts', content: `it('FR-XX99: x', () => {});` }],
    });

    expect(result).toEqual({
      ok: false,
      missing: [],
      unknown: [{ id: 'FR-XX99', phase: 'phase-01/README.md' }],
    });
  });

  it('accepts coverage spread across several test files', () => {
    const result = checkRequirements({
      knownIds: known,
      phases: [{ path: 'phase-03/README.md', content: phaseReadme }],
      tests: [
        { path: 'a.spec.ts', content: `it('FR-PU08: x', () => {});` },
        { path: 'b.int-spec.ts', content: `it('FR-PU08b: y', () => {});` },
      ],
    });

    expect(result.ok).toBe(true);
  });
});
