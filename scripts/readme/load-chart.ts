export interface LoadResult {
  name: string;
  requirement: string;
  load: string;
  p95: number;
  target: number;
}

const WIDTH = 1000;
const ROW = 64;
const TOP = 96;
const LEFT = 250;
const PLOT = 520;
const BAR = 14;

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const ms = (value: number): string =>
  `${value < 100 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)} ms`;

export function budgetShare(result: LoadResult): number {
  return result.p95 / result.target;
}

export function renderLoadChart(results: LoadResult[], subtitle: string): string {
  const height = TOP + results.length * ROW + 50;
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((share) => {
      const x = LEFT + share * PLOT;
      const stroke = share === 1 ? '#8b949e' : '#21262d';
      const dash = share === 1 ? ' stroke-dasharray="4 4"' : '';
      return `<line x1="${x}" y1="${TOP - 10}" x2="${x}" y2="${height - 46}" stroke="${stroke}"${dash}/><text x="${x}" y="${height - 26}" class="a">${share === 1 ? 'target' : `${share * 100}%`}</text>`;
    })
    .join('');
  const rows = results
    .map((result, i) => {
      const y = TOP + i * ROW;
      const share = Math.min(budgetShare(result), 1);
      const width = Number(Math.max(share * PLOT, 4).toFixed(1));
      return [
        `<g><title>${escapeXml(`${result.name}: p95 ${ms(result.p95)} against a target of ${ms(result.target)} (${result.load})`)}</title>`,
        `<text x="30" y="${y + 12}" class="n">${escapeXml(result.name)}</text>`,
        `<text x="30" y="${y + 31}" class="d">${escapeXml(`${result.requirement} · ${result.load}`)}</text>`,
        `<rect x="${LEFT}" y="${y + 2}" width="${PLOT}" height="${BAR}" rx="4" fill="#161b22"/>`,
        `<path d="M${LEFT} ${y + 2} h${(width - 4).toFixed(1)} a4 4 0 0 1 4 4 v${BAR - 8} a4 4 0 0 1 -4 4 h-${(width - 4).toFixed(1)} z" fill="#388bfd"/>`,
        `<text x="${LEFT + PLOT + 24}" y="${y + 12}" class="n">${ms(result.p95)} <tspan class="d">of ${ms(result.target)}</tspan></text>`,
        `<text x="${LEFT + PLOT + 24}" y="${y + 31}" class="d">${(budgetShare(result) * 100).toFixed(1)}% of the budget</text></g>`,
      ].join('');
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="p95 latency of each load test as a share of its target">
<title>p95 latency against the latency targets</title>
<style>
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif}
.h{font-size:20px;font-weight:600;fill:#e6edf3}.n{font-size:15px;font-weight:600;fill:#e6edf3}
.d{font-size:12.5px;font-weight:400;fill:#8b949e}.a{font-size:12px;fill:#8b949e;text-anchor:middle}
</style>
<rect width="${WIDTH}" height="${height}" rx="16" fill="#0d1117" stroke="#30363d"/>
<text x="30" y="46" class="h">p95 latency, as a share of each target</text>
<text x="30" y="70" class="d" style="font-size:13px">${escapeXml(subtitle)}</text>
${grid}
${rows}
</svg>
`;
}
