export interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  subtitle: string;
  dashed?: boolean;
}

export interface Step {
  start: number;
  end: number;
  caption: string;
  path: string;
  colour: string;
  label?: string;
  active: string[];
  // Travels the path and comes back, as a synchronous call does.
  roundTrip?: boolean;
}

const CYCLE = 13;

const BOXES: Box[] = [
  {
    id: 'client',
    x: 30,
    y: 252,
    width: 120,
    height: 56,
    title: 'Customer',
    subtitle: 'app or web',
  },
  { id: 'edge', x: 190, y: 252, width: 130, height: 56, title: 'Edge', subtitle: 'Nginx · TLS' },
  {
    id: 'gateway',
    x: 360,
    y: 236,
    width: 150,
    height: 88,
    title: 'Gateway',
    subtitle: 'JWT · rate limit · BFF',
  },
  {
    id: 'identity',
    x: 560,
    y: 100,
    width: 170,
    height: 56,
    title: 'Identity',
    subtitle: 'PostgreSQL · Redis',
  },
  {
    id: 'wallet',
    x: 560,
    y: 190,
    width: 170,
    height: 56,
    title: 'Wallet',
    subtitle: 'PostgreSQL · Redis',
  },
  {
    id: 'rewards',
    x: 560,
    y: 280,
    width: 170,
    height: 56,
    title: 'Rewards',
    subtitle: 'MongoDB · Redis',
  },
  {
    id: 'purchases',
    x: 560,
    y: 370,
    width: 170,
    height: 56,
    title: 'Purchases',
    subtitle: 'PostgreSQL',
  },
  {
    id: 'sefaz',
    x: 560,
    y: 466,
    width: 170,
    height: 50,
    title: 'Fake SEFAZ',
    subtitle: 'invoice authority stand-in',
    dashed: true,
  },
  { id: 'jaeger', x: 850, y: 120, width: 130, height: 50, title: 'Jaeger', subtitle: 'traces' },
  {
    id: 'prometheus',
    x: 850,
    y: 190,
    width: 130,
    height: 50,
    title: 'Prometheus',
    subtitle: 'metrics · alerts',
  },
  {
    id: 'grafana',
    x: 850,
    y: 260,
    width: 130,
    height: 50,
    title: 'Grafana',
    subtitle: 'dashboards',
  },
];

const LABEL_X = 270;
const LABEL_Y = 375;

const LEGEND = [
  { colour: '#58a6ff', text: 'HTTP request through the edge and the gateway' },
  { colour: '#3fb950', text: 'Synchronous call with a timeout and a circuit breaker' },
  { colour: '#d29922', text: 'Event or command through the transactional outbox' },
  { colour: '#bc8cff', text: 'Reply that completes the redemption saga' },
];

const BUS = { x: 770, y: 100, width: 44, height: 326 };
const BUS_X = BUS.x + BUS.width / 2;

const fromGateway = (y: number): string => `M150 280 L510 280 C535 280 535 ${y} 560 ${y}`;
const viaBus = (from: number, to: number): string =>
  `M730 ${from} L${BUS_X} ${from} L${BUS_X} ${to} L730 ${to}`;

export const STEPS: Step[] = [
  {
    start: 0.2,
    end: 1.9,
    caption: '1 · The customer submits the NFC-e access key of a purchase',
    path: fromGateway(398),
    colour: '#58a6ff',
    label: 'POST /api/purchases',
    active: ['client', 'edge', 'gateway', 'purchases'],
  },
  {
    start: 2.1,
    end: 3.5,
    caption: '2 · A worker validates the invoice with SEFAZ, with retries and a circuit breaker',
    path: 'M645 426 L645 466',
    colour: '#3fb950',
    active: ['purchases', 'sefaz'],
    roundTrip: true,
  },
  {
    start: 3.7,
    end: 5.3,
    caption: '3 · PurchaseApproved leaves through the outbox, and the Wallet credits the points',
    path: viaBus(398, 218),
    colour: '#d29922',
    label: 'PurchaseApproved',
    active: ['purchases', 'wallet'],
  },
  {
    start: 5.9,
    end: 7.5,
    caption: '4 · The customer redeems a reward: one unit of stock is reserved',
    path: fromGateway(308),
    colour: '#58a6ff',
    label: 'POST /api/rewards/…/redemptions',
    active: ['client', 'edge', 'gateway', 'rewards'],
  },
  {
    start: 7.7,
    end: 9.2,
    caption: '5 · The redemption saga asks the Wallet for the points',
    path: viaBus(308, 218),
    colour: '#d29922',
    label: 'DebitRequested',
    active: ['rewards', 'wallet'],
  },
  {
    start: 9.4,
    end: 10.9,
    caption: '6 · The Wallet debits the ledger, and the answer issues a voucher with a QR code',
    path: viaBus(218, 308),
    colour: '#bc8cff',
    label: 'PointsDebited',
    active: ['wallet', 'rewards'],
  },
];

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const fraction = (time: number): string => String(Number((time / CYCLE).toFixed(4)));

function visibleBetween(start: number, end: number): string {
  const times = [0, start, start + 0.15, end - 0.15, end, CYCLE].map(fraction).join(';');
  return `<animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="${times}" dur="${CYCLE}s" repeatCount="indefinite"/>`;
}

function renderBox(box: Box): string {
  const cx = box.x + box.width / 2;
  const highlights = STEPS.filter((step) => step.active.includes(box.id))
    .map((step) => visibleBetween(step.start, step.end + 0.2))
    .map(
      (animation) =>
        `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="10" fill="none" stroke="#58a6ff" stroke-width="2" opacity="0">${animation}</rect>`,
    );
  return [
    `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="10" fill="#161b22" stroke="#30363d"${box.dashed ? ' stroke-dasharray="5 4"' : ''}/>`,
    ...highlights,
    `<text x="${cx}" y="${box.y + box.height / 2 - 3}" class="t">${escapeXml(box.title)}</text>`,
    `<text x="${cx}" y="${box.y + box.height / 2 + 14}" class="s">${escapeXml(box.subtitle)}</text>`,
  ].join('');
}

function renderStep(step: Step): string {
  const times = step.roundTrip
    ? { points: '0;0;1;0;0', keys: [0, step.start, (step.start + step.end) / 2, step.end, CYCLE] }
    : { points: '0;0;1;1', keys: [0, step.start, step.end, CYCLE] };
  const motion = `<animateMotion path="${step.path}" keyPoints="${times.points}" keyTimes="${times.keys.map(fraction).join(';')}" calcMode="linear" dur="${CYCLE}s" repeatCount="indefinite"/>`;
  const packet = `<circle r="6" fill="${step.colour}" opacity="0">${motion}${visibleBetween(step.start, step.end)}</circle>`;
  const glow = `<circle r="12" fill="${step.colour}" fill-opacity="0.25" opacity="0">${motion}${visibleBetween(step.start, step.end)}</circle>`;
  const label = step.label
    ? `<g opacity="0">${visibleBetween(step.start, step.end)}<rect x="${LABEL_X - step.label.length * 3.6 - 12}" y="${LABEL_Y - 17}" width="${step.label.length * 7.2 + 24}" height="26" rx="13" fill="${step.colour}" fill-opacity="0.15" stroke="${step.colour}"/><text x="${LABEL_X}" y="${LABEL_Y}" class="m" fill="${step.colour}">${escapeXml(step.label)}</text></g>`
    : '';
  const caption = `<text x="500" y="560" class="c" opacity="0">${visibleBetween(step.start, step.end + 0.4)}${escapeXml(step.caption)}</text>`;
  return glow + packet + label + caption;
}

export function renderArchitecture(): string {
  const links = [
    'M150 280 L190 280',
    'M320 280 L360 280',
    ...[128, 218, 308, 398].map((y) => `M510 280 C535 280 535 ${y} 560 ${y}`),
    ...[128, 218, 308, 398].map((y) => `M730 ${y} L${BUS.x} ${y}`),
    'M645 426 L645 466',
  ];
  const telemetry = [145, 215, 285].map((y) => `M${BUS.x + BUS.width} ${y} L850 ${y}`);
  const reducedMotion = '@media (prefers-reduced-motion:reduce){.flow{animation:none}}';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="600" viewBox="0 0 1000 600" role="img" aria-label="Mall Rewards architecture: a request goes through the edge and the gateway to the services, which talk through RabbitMQ">
<title>Mall Rewards architecture and the flow of a purchase and a redemption</title>
<style>
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;text-anchor:middle}
.t{font-size:15px;font-weight:600;fill:#e6edf3}.s{font-size:11.5px;fill:#8b949e}
.m{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;font-weight:600}
.c{font-size:15px;fill:#e6edf3}.h{font-size:12px;fill:#8b949e;letter-spacing:.08em}
.flow{stroke-dasharray:4 6;animation:flow 1.2s linear infinite}@keyframes flow{to{stroke-dashoffset:-20}}
${reducedMotion}
</style>
<rect width="1000" height="600" rx="16" fill="#0d1117" stroke="#30363d"/>
<text x="30" y="46" class="t" style="text-anchor:start;font-size:20px">Mall Rewards</text>
<text x="30" y="70" class="s" style="text-anchor:start;font-size:13px">From an invoice to points, from points to a voucher</text>
<text x="645" y="88" class="h">SERVICES</text><text x="${BUS_X}" y="88" class="h">EVENTS</text><text x="915" y="108" class="h">TELEMETRY</text>
<g fill="none" stroke="#30363d" stroke-width="1.5">${links.map((d) => `<path d="${d}"/>`).join('')}</g>
<g fill="none" stroke="#6e7681" stroke-width="1.2" class="flow">${telemetry.map((d) => `<path d="${d}"/>`).join('')}</g>
<rect x="${BUS.x}" y="${BUS.y}" width="${BUS.width}" height="${BUS.height}" rx="10" fill="#1f1a10" stroke="#d29922" stroke-opacity="0.6"/>
<text transform="translate(${BUS_X + 5} ${BUS.y + BUS.height / 2}) rotate(-90)" class="m" fill="#d29922">RabbitMQ · mall.events</text>
${BOXES.map(renderBox).join('\n')}
${STEPS.map(renderStep).join('\n')}
${LEGEND.map((item, i) => `<circle cx="44" cy="${428 + i * 24}" r="5" fill="${item.colour}"/><text x="58" y="${432 + i * 24}" class="s" style="text-anchor:start;font-size:12px">${escapeXml(item.text)}</text>`).join('')}
<line x1="30" y1="530" x2="970" y2="530" stroke="#21262d"/>
</svg>
`;
}
