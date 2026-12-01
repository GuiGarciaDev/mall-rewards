import { RandomIdGenerator } from './id-generator';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('RandomIdGenerator', () => {
  it('NFR-G05: generates UUID v4 identifiers', () => {
    expect(new RandomIdGenerator().generate()).toMatch(uuidV4);
  });

  it('generates a different id on every call', () => {
    const generator = new RandomIdGenerator();
    const ids = new Set(Array.from({ length: 1_000 }, () => generator.generate()));

    expect(ids.size).toBe(1_000);
  });
});
