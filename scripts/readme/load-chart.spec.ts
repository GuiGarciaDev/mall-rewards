import { budgetShare, renderLoadChart } from './load-chart';

const login = { name: 'Login', requirement: 'NFR-ID05', load: '20 req/s', p95: 11.14, target: 300 };

describe('renderLoadChart', () => {
  it('draws each result as its share of the target, with its value and requirement', () => {
    const svg = renderLoadChart([login], 'k6 & compose');

    expect(budgetShare(login)).toBeCloseTo(0.0371);
    expect(svg).toContain('>k6 &amp; compose</text>');
    expect(svg).toContain('>NFR-ID05 · 20 req/s</text>');
    expect(svg).toContain('>11.1 ms <tspan class="d">of 300 ms</tspan></text>');
    expect(svg).toContain('>3.7% of the budget</text>');
    expect(svg).toContain('h15.3 ');
  });

  it('caps a result over its target at the target line and still reports it', () => {
    const svg = renderLoadChart([{ ...login, p95: 450 }], '');

    expect(svg).toContain('h516.0 ');
    expect(svg).toContain('>450 ms <tspan');
    expect(svg).toContain('>150.0% of the budget</text>');
  });

  it('keeps a bar visible when the result is close to zero', () => {
    expect(renderLoadChart([{ ...login, p95: 0 }], '')).toContain('h0.0 ');
  });

  it('writes whole milliseconds without a decimal and grows with each row', () => {
    const svg = renderLoadChart([{ ...login, p95: 2 }, login], '');

    expect(svg).toContain('>2 ms <tspan');
    expect(svg).toContain('height="274"');
  });
});
