import { type JaegerSpan, type JaegerTrace, renderTrace, segments, toRows } from './trace-svg';

function span(
  spanID: string,
  operationName: string,
  processID: string,
  startTime: number,
  duration: number,
  parent?: string,
): JaegerSpan {
  return {
    spanID,
    operationName,
    processID,
    startTime,
    duration,
    references: parent ? [{ refType: 'CHILD_OF', spanID: parent }] : [],
  };
}

const trace: JaegerTrace = {
  traceID: 't',
  processes: { p1: { serviceName: 'gateway' }, p2: { serviceName: 'identity' } },
  spans: [
    span('c', 'pg.query:INSERT', 'p2', 1_006_000, 400, 'h'),
    span('a', 'POST /api/*path', 'p1', 1_000_000, 9_000),
    span('m', 'middleware - helmet', 'p1', 1_000_000, 10, 'a'),
    span('h', 'request handler', 'p2', 1_001_000, 7_000, 'b'),
    span('b', 'POST /auth/register', 'p2', 1_001_000, 7_500, 'a'),
    span('d', 'pg.query:BEGIN', 'p2', 1_006_000, 200, 'h'),
    span('e', 'mall.events publish', 'p2', 1_939_000, 2_000, 'h'),
  ],
};

describe('toRows', () => {
  it('leaves the hidden spans out and gives their children to the nearest shown ancestor', () => {
    expect(toRows(trace, /^(middleware|request handler)/)).toEqual([
      { service: 'gateway', operation: 'POST /api/*path', depth: 0, start: 0, duration: 9 },
      { service: 'identity', operation: 'POST /auth/register', depth: 1, start: 1, duration: 7.5 },
      { service: 'identity', operation: 'pg.query:BEGIN', depth: 2, start: 6, duration: 0.2 },
      { service: 'identity', operation: 'pg.query:INSERT', depth: 2, start: 6, duration: 0.4 },
      { service: 'identity', operation: 'mall.events publish', depth: 2, start: 939, duration: 2 },
    ]);
  });

  it('keeps every span when nothing is hidden, nested under its parent', () => {
    const rows = toRows(trace, /^$/);

    expect(rows.map((row) => `${row.depth} ${row.operation}`)).toEqual([
      '0 POST /api/*path',
      '1 middleware - helmet',
      '1 POST /auth/register',
      '2 request handler',
      '3 pg.query:BEGIN',
      '3 pg.query:INSERT',
      '3 mall.events publish',
    ]);
  });

  it('names a span of a process it does not know', () => {
    const rows = toRows({ ...trace, spans: [span('x', 'op', 'p9', 0, 1)] }, /^$/);

    expect(rows[0]?.service).toBe('unknown');
  });
});

describe('segments', () => {
  const row = (start: number, duration: number) => ({
    service: 's',
    operation: 'o',
    depth: 0,
    start,
    duration,
  });

  it('merges the spans closer than the gap and splits at the longer idle stretches', () => {
    expect(segments([row(939, 2), row(0, 9), row(6, 1), row(50, 1)], 41)).toEqual([
      { from: 0, to: 51 },
      { from: 939, to: 941 },
    ]);
  });

  it('splits at a gap one past the limit and not at the limit itself', () => {
    expect(segments([row(0, 10), row(60, 1)], 50)).toEqual([{ from: 0, to: 61 }]);
    expect(segments([row(0, 10), row(61, 1)], 50)).toHaveLength(2);
  });

  it('keeps a segment as long as its longest span', () => {
    expect(segments([row(0, 20), row(5, 1)], 1)).toEqual([{ from: 0, to: 20 }]);
  });
});

describe('renderTrace', () => {
  const rows = toRows(trace, /^(middleware|request handler)/);
  const svg = renderTrace(rows, segments(rows, 50), 'A & B');

  it('labels each row with its service, operation and duration', () => {
    expect(svg).toContain('<title>One trace across 2 services</title>');
    expect(svg).toContain('>A &amp; B</text>');
    expect(svg).toContain('class="s">identity</text>');
    expect(svg).toContain('class="o">mall.events publish</text>');
    expect(svg).toContain('>7.5 ms</text>');
    expect(svg).toContain('identity: pg.query:BEGIN, 0.2 ms at 6 ms</title>');
  });

  it('colours the services in the fixed palette order of their first appearance', () => {
    expect(svg).toMatch(/<circle cx="35" cy="\d+" r="4" fill="#338ced"\/>/);
    expect(svg).toMatch(/<circle cx="51" cy="\d+" r="4" fill="#e76624"\/>/);
  });

  it('breaks the time axis at the idle gap and says how long it was', () => {
    expect(svg).toContain('>+930 ms</text>');
    expect(svg).toContain('>9 ms</text><path');
    expect(svg).toContain('>939 ms</text>');
    expect(svg).toContain('>941 ms</text>');
  });

  it('places the bars on the busy stretches, the break between them', () => {
    expect(svg).toContain('<rect x="450.0" y="121" width="');
    expect(svg).toMatch(/<rect x="(\d+\.\d)" y="225" width="(\d+\.\d)" height="12"/);
    const [, x, width] = /<rect x="(\d+\.\d)" y="225" width="(\d+\.\d)"/.exec(
      svg,
    ) as RegExpExecArray;
    expect(Number(x) + Number(width)).toBeCloseTo(890, 0);
  });
});
