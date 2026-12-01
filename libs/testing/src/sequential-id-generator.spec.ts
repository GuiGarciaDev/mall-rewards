import { SequentialIdGenerator } from './sequential-id-generator';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('SequentialIdGenerator', () => {
  it('generates predictable ids in sequence', () => {
    const generator = new SequentialIdGenerator();

    expect(generator.generate()).toBe('00000000-0000-4000-8000-000000000001');
    expect(generator.generate()).toBe('00000000-0000-4000-8000-000000000002');
  });

  it('generates ids that are valid UUID v4 strings', () => {
    const generator = new SequentialIdGenerator();
    const ids = Array.from({ length: 20 }, () => generator.generate());

    expect(ids.every((id) => uuidV4.test(id))).toBe(true);
  });

  it('uses hexadecimal digits so ids stay valid beyond nine', () => {
    const generator = new SequentialIdGenerator();
    const ids = Array.from({ length: 16 }, () => generator.generate());

    expect(ids[9]).toBe('00000000-0000-4000-8000-00000000000a');
    expect(ids[15]).toBe('00000000-0000-4000-8000-000000000010');
  });

  it('keeps independent sequences per instance', () => {
    const first = new SequentialIdGenerator();
    const second = new SequentialIdGenerator();

    first.generate();

    expect(second.generate()).toBe('00000000-0000-4000-8000-000000000001');
  });
});
