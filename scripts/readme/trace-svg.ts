export interface JaegerSpan {
  spanID: string;
  operationName: string;
  processID: string;
  startTime: number;
  duration: number;
  references: { refType: string; spanID: string }[];
}

export interface JaegerTrace {
  traceID: string;
  spans: JaegerSpan[];
  processes: Record<string, { serviceName: string }>;
}

export interface Row {
  service: string;
  operation: string;
  depth: number;
  start: number;
  duration: number;
}

export interface Segment {
  from: number;
  to: number;
}

// Slots 1 to 4 of the validated categorical palette, dark steps, in a fixed order.
const SERVICE_COLOURS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23'];

const WIDTH = 1000;
const LABELS = 30;
const CHART = 450;
const CHART_WIDTH = 440;
const BREAK = 34;
const ROW = 26;
const TOP = 118;

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function toRows(trace: JaegerTrace, hidden: RegExp): Row[] {
  const byId = new Map(trace.spans.map((span) => [span.spanID, span]));
  const visibleParent = (span: JaegerSpan): string | undefined => {
    let parent = byId.get(span.references[0]?.spanID ?? '');
    while (parent && hidden.test(parent.operationName)) {
      parent = byId.get(parent.references[0]?.spanID ?? '');
    }
    return parent?.spanID;
  };
  const visible = trace.spans.filter((span) => !hidden.test(span.operationName));
  const children = new Map<string | undefined, JaegerSpan[]>();
  for (const span of visible) {
    const parent = visibleParent(span);
    children.set(parent, [...(children.get(parent) ?? []), span]);
  }
  const origin = Math.min(...trace.spans.map((span) => span.startTime));
  const rows: Row[] = [];
  const walk = (parent: string | undefined, depth: number): void => {
    const ordered = [...(children.get(parent) ?? [])].sort(
      (a, b) => a.startTime - b.startTime || a.duration - b.duration,
    );
    for (const span of ordered) {
      rows.push({
        service: trace.processes[span.processID]?.serviceName ?? 'unknown',
        operation: span.operationName,
        depth,
        start: (span.startTime - origin) / 1000,
        duration: span.duration / 1000,
      });
      walk(span.spanID, depth + 1);
    }
  };
  walk(undefined, 0);
  return rows;
}

/** The busy stretches of the trace, with the idle gaps longer than `minGap` ms left out. */
export function segments(rows: Row[], minGap: number): Segment[] {
  const sorted = [...rows].sort((a, b) => a.start - b.start);
  const result: Segment[] = [];
  for (const row of sorted) {
    const last = result.at(-1);
    const end = row.start + row.duration;
    if (last && row.start - last.to <= minGap) last.to = Math.max(last.to, end);
    else result.push({ from: row.start, to: end });
  }
  return result;
}

function scale(parts: Segment[]): (time: number) => number {
  const busy = parts.reduce((total, part) => total + (part.to - part.from), 0);
  const perMs = (CHART_WIDTH - BREAK * (parts.length - 1)) / busy;
  return (time) => {
    let x = CHART;
    for (const part of parts.slice(0, -1)) {
      if (time <= part.to) return x + (Math.max(time, part.from) - part.from) * perMs;
      x += (part.to - part.from) * perMs + BREAK;
    }
    return x + (time - (parts.at(-1)?.from ?? 0)) * perMs;
  };
}

const ms = (value: number): string =>
  value >= 100 ? `${Math.round(value)} ms` : `${Number(value.toFixed(2))} ms`;

export function renderTrace(rows: Row[], parts: Segment[], subtitle: string): string {
  const services = [...new Set(rows.map((row) => row.service))];
  const colour = (service: string): string =>
    SERVICE_COLOURS[services.indexOf(service) % SERVICE_COLOURS.length] ?? '#8b949e';
  const x = scale(parts);
  const height = TOP + rows.length * ROW + 40;
  const bottom = TOP + rows.length * ROW;

  const axis = parts
    .map((part, i) => {
      const left = x(part.from);
      const right = x(part.to);
      const gap = i > 0 ? part.from - (parts[i - 1]?.to ?? 0) : 0;
      const marker =
        i > 0
          ? `<path d="M${left - BREAK + 10} ${bottom + 4} l6 -12 M${left - 16} ${bottom + 4} l6 -12" stroke="#6e7681"/><text x="${left - BREAK / 2}" y="${TOP - 26}" class="a" style="text-anchor:middle">+${ms(gap)}</text>`
          : '';
      return `${marker}<rect x="${left}" y="${TOP - 8}" width="${right - left}" height="${bottom - TOP + 8}" fill="#161b22"/><text x="${left}" y="${TOP - 14}" class="a">${ms(part.from)}</text><text x="${right}" y="${TOP - 14}" class="a" style="text-anchor:end">${ms(part.to)}</text>`;
    })
    .join('');

  const body = rows
    .map((row, i) => {
      const y = TOP + i * ROW;
      const left = x(row.start);
      const width = Math.max(x(row.start + row.duration) - left, 3);
      const indent = LABELS + row.depth * 16;
      return [
        `<g><title>${escapeXml(`${row.service}: ${row.operation}, ${ms(row.duration)} at ${ms(row.start)}`)}</title>`,
        `<circle cx="${indent + 5}" cy="${y + 9}" r="4" fill="${colour(row.service)}"/>`,
        `<text x="${indent + 15}" y="${y + 13}" class="s">${escapeXml(row.service)}</text>`,
        `<text x="${indent + 15 + row.service.length * 7.4 + 8}" y="${y + 13}" class="o">${escapeXml(row.operation)}</text>`,
        `<rect x="${left.toFixed(1)}" y="${y + 3}" width="${width.toFixed(1)}" height="12" rx="3" fill="${colour(row.service)}"/>`,
        `<text x="${(left + width + 6).toFixed(1)}" y="${y + 13}" class="a">${ms(row.duration)}</text></g>`,
      ].join('');
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="Waterfall of one distributed trace across ${services.join(', ')}">
<title>One trace across ${services.length} services</title>
<style>
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;font-size:12.5px}
.h{font-size:20px;font-weight:600;fill:#e6edf3}.d{font-size:13px;fill:#8b949e}
.s{font-weight:600;fill:#e6edf3}.o{fill:#c9d1d9;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.a{font-size:11.5px;fill:#8b949e}
</style>
<rect width="${WIDTH}" height="${height}" rx="16" fill="#0d1117" stroke="#30363d"/>
<text x="30" y="46" class="h">One trace across ${services.length} services</text>
<text x="30" y="70" class="d">${escapeXml(subtitle)}</text>
${axis}
${body}
</svg>
`;
}
