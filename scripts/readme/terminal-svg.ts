export interface CastHeader {
  width: number;
  height: number;
  title: string;
  command: string;
}

export interface Cast {
  header: CastHeader;
  events: [number, string][];
}

export interface Style {
  fg?: number;
  bg?: number;
  bold?: boolean;
  dim?: boolean;
  inverse?: boolean;
}

export interface Span {
  text: string;
  style: Style;
}

export interface Line {
  time: number;
  spans: Span[];
}

export interface Timing {
  start: number;
  maxGap: number;
  maxDuration: number;
}

export interface RenderOptions extends Timing {
  hold: number;
  step: number;
}

export const defaultRenderOptions: RenderOptions = {
  start: 1.2,
  maxGap: 0.6,
  maxDuration: 16,
  hold: 6,
  step: 0.1,
};

export function parseCast(text: string): Cast {
  const [first, ...rest] = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as unknown);
  const header = first as CastHeader;
  const events = rest
    .map((event) => event as [number, string, string])
    .filter(([, kind]) => kind === 'o')
    .map(([time, , data]): [number, string] => [time, data]);
  return { header, events };
}

const ESCAPE = '\u001b';

function applySgr(style: Style, codes: number[]): Style {
  let next = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i] ?? 0;
    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 7) next.inverse = true;
    else if (code === 22) {
      delete next.bold;
      delete next.dim;
    } else if (code === 27) delete next.inverse;
    else if (code >= 30 && code <= 37) next.fg = code - 30;
    else if (code >= 90 && code <= 97) next.fg = code - 90 + 8;
    else if (code === 39) delete next.fg;
    else if (code >= 40 && code <= 47) next.bg = code - 40;
    else if (code >= 100 && code <= 107) next.bg = code - 100 + 8;
    else if (code === 49) delete next.bg;
    else if (code === 38 || code === 48) i += codes[i + 1] === 5 ? 2 : 4;
  }
  return next;
}

function sameStyle(a: Style, b: Style): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    !!a.bold === !!b.bold &&
    !!a.dim === !!b.dim &&
    !!a.inverse === !!b.inverse
  );
}

export function toLines(events: [number, string][]): Line[] {
  const lines: Line[] = [];
  let current: Line | undefined;
  let style: Style = {};
  let overwrite = false;

  const write = (time: number, char: string): void => {
    if (!current || overwrite) {
      current = { time: current && overwrite ? current.time : time, spans: [] };
      if (overwrite) lines.pop();
      lines.push(current);
      overwrite = false;
    }
    const last = current.spans.at(-1);
    if (last && sameStyle(last.style, style)) last.text += char;
    else current.spans.push({ text: char, style: { ...style } });
  };

  for (const [time, data] of events) {
    for (let i = 0; i < data.length; i++) {
      const char = data[i] as string;
      if (char === ESCAPE) {
        if (data[i + 1] === '[') {
          let end = i + 2;
          while (end < data.length && !/[@-~]/.test(data[end] as string)) end++;
          if (data[end] === 'm') {
            const params = data.slice(i + 2, end);
            style = applySgr(style, params === '' ? [0] : params.split(';').map(Number));
          }
          i = end;
        } else if (data[i + 1] === ']') {
          const end = data.indexOf('\u0007', i);
          i = end === -1 ? data.length : end;
        } else {
          i++;
        }
      } else if (char === '\n') {
        if (!current) lines.push({ time, spans: [] });
        current = undefined;
        overwrite = false;
      } else if (char === '\r') {
        overwrite = current !== undefined && data[i + 1] !== '\n';
      } else if (char >= ' ') {
        write(time, char);
      }
    }
  }
  return lines;
}

export function retime(times: number[], timing: Timing): number[] {
  const compressed: number[] = [];
  let previous = times[0] ?? 0;
  let elapsed = 0;
  for (const time of times) {
    elapsed += Math.min(Math.max(time - previous, 0), timing.maxGap);
    previous = time;
    compressed.push(elapsed);
  }
  const total = compressed.at(-1) ?? 0;
  const scale = total > timing.maxDuration ? timing.maxDuration / total : 1;
  return compressed.map((time) => Number((timing.start + time * scale).toFixed(3)));
}

const PALETTE = [
  '#484f58',
  '#ff7b72',
  '#3fb950',
  '#d29922',
  '#58a6ff',
  '#bc8cff',
  '#39c5cf',
  '#b1bac4',
  '#6e7681',
  '#ffa198',
  '#56d364',
  '#e3b341',
  '#79c0ff',
  '#d2a8ff',
  '#56d4dd',
  '#f0f6fc',
];
const FOREGROUND = '#c9d1d9';
const BACKGROUND = '#0d1117';
const CHAR_WIDTH = 7.8;
const LINE_HEIGHT = 18;
const PADDING = 18;
const TITLE_BAR = 34;

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function colours(style: Style): { fg: string; bg: string | undefined } {
  const fg = style.fg === undefined ? FOREGROUND : (PALETTE[style.fg] ?? FOREGROUND);
  const bg = style.bg === undefined ? undefined : PALETTE[style.bg];
  return style.inverse ? { fg: bg ?? BACKGROUND, bg: fg } : { fg, bg };
}

function percent(time: number, cycle: number): string {
  return `${Number(((time / cycle) * 100).toFixed(3))}%`;
}

function renderLine(line: Line, row: number, width: number, group: number): string {
  const y = PADDING + row * LINE_HEIGHT;
  const parts: string[] = [];
  let column = 0;
  for (const span of line.spans) {
    if (column >= width) break;
    const text = Array.from(span.text)
      .slice(0, width - column)
      .join('');
    const length = Array.from(text).length;
    const x = PADDING + column * CHAR_WIDTH;
    const { fg, bg } = colours(span.style);
    if (bg) {
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${y + 2}" width="${(length * CHAR_WIDTH).toFixed(1)}" height="${LINE_HEIGHT - 1}" fill="${bg}"/>`,
      );
    }
    if (text.trim() !== '') {
      const weight = span.style.bold ? ' font-weight="700"' : '';
      const opacity = span.style.dim ? ' opacity="0.6"' : '';
      parts.push(
        `<text x="${x.toFixed(1)}" y="${y + 14}" fill="${fg}"${weight}${opacity} textLength="${(length * CHAR_WIDTH).toFixed(1)}" lengthAdjust="spacingAndGlyphs">${escapeXml(text)}</text>`,
      );
    }
    column += length;
  }
  return `<g class="l g${group}">${parts.join('')}</g>`;
}

export function renderSvg(cast: Cast, options: RenderOptions = defaultRenderOptions): string {
  const { width, height, command } = cast.header;
  const prompt: Line = {
    time: 0,
    spans: [
      { text: '$ ', style: { fg: 2, bold: true } },
      { text: command, style: { bold: true } },
    ],
  };
  const output = toLines(cast.events);
  while (output.length > 0 && output.at(-1)?.spans.length === 0) output.pop();

  const times = retime(
    output.map((line) => line.time),
    options,
  ).map((time) => Math.round(time / options.step) * options.step);
  const lines = [
    { ...prompt, time: 0.3 },
    ...output.map((line, i) => ({ ...line, time: times[i] ?? 0 })),
  ];
  const end = lines.at(-1)?.time ?? 0;
  const cycle = end + options.hold;

  const groups = [...new Set(lines.map((line) => line.time))];
  const groupOf = new Map(groups.map((time, i) => [time, i]));

  const scrolls: { time: number; offset: number }[] = [];
  lines.forEach((line, i) => {
    const offset = Math.max(0, i - height + 1) * LINE_HEIGHT;
    if (offset > (scrolls.at(-1)?.offset ?? 0)) {
      if (scrolls.at(-1)?.time === line.time) scrolls.pop();
      scrolls.push({ time: line.time, offset });
    }
  });

  const css = [
    `text{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;font-size:13px;white-space:pre}`,
    `.l{opacity:0}`,
    ...groups.map(
      (time, i) =>
        `.g${i}{animation:k${i} ${cycle.toFixed(2)}s steps(1,end) infinite}@keyframes k${i}{0%{opacity:0}${percent(time, cycle)}{opacity:1}}`,
    ),
    `#s{animation:s ${cycle.toFixed(2)}s steps(1,end) infinite}`,
    `@keyframes s{0%{transform:translateY(0)}${scrolls
      .map(({ time, offset }) => `${percent(time, cycle)}{transform:translateY(-${offset}px)}`)
      .join('')}}`,
    `@media (prefers-reduced-motion:reduce){.l,#s{animation:none!important}.l{opacity:1}#s{transform:translateY(-${scrolls.at(-1)?.offset ?? 0}px)}}`,
  ].join('');

  const screenWidth = PADDING * 2 + width * CHAR_WIDTH;
  const screenHeight = PADDING * 2 + height * LINE_HEIGHT;
  const totalHeight = TITLE_BAR + screenHeight;
  const body = lines
    .map((line, i) => renderLine(line, i, width, groupOf.get(line.time) ?? 0))
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${screenWidth.toFixed(0)}" height="${totalHeight}" viewBox="0 0 ${screenWidth.toFixed(0)} ${totalHeight}" role="img" aria-label="${escapeXml(cast.header.title)}: ${escapeXml(command)}">
<title>${escapeXml(cast.header.title)}</title>
<style>${css}</style>
<defs><clipPath id="c"><rect x="0" y="${TITLE_BAR + PADDING / 2}" width="${screenWidth.toFixed(0)}" height="${screenHeight - PADDING}"/></clipPath></defs>
<rect width="100%" height="100%" rx="10" fill="${BACKGROUND}" stroke="#30363d"/>
<circle cx="20" cy="17" r="6" fill="#ff5f57"/><circle cx="40" cy="17" r="6" fill="#febc2e"/><circle cx="60" cy="17" r="6" fill="#28c840"/>
<text x="${(screenWidth / 2).toFixed(0)}" y="22" fill="#8b949e" text-anchor="middle">${escapeXml(cast.header.title)}</text>
<g clip-path="url(#c)"><g transform="translate(0 ${TITLE_BAR})"><g id="s">
${body}
</g></g></g>
</svg>
`;
}
