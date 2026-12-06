import http from 'k6/http';
import { check } from 'k6';
import {
  GATEWAY,
  WALLET,
  bearer,
  registerCustomers,
  summary,
  tokenOf,
  waitForWallet,
} from './lib/stack.js';

// NFR-GW05: proxy overhead p95 < 20 ms. The same balance lookup through the gateway and straight
// at the wallet; the runner also reads gateway_proxy_overhead_seconds, measured inside the gateway.
const RATE = 40;

export const options = {
  scenarios: {
    throughGateway: {
      executor: 'constant-arrival-rate',
      exec: 'throughGateway',
      rate: RATE,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 20,
      maxVUs: 80,
    },
    direct: {
      executor: 'constant-arrival-rate',
      exec: 'direct',
      rate: RATE,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 20,
      maxVUs: 80,
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)'],
  // Declared so the summary keeps the two series apart; the target is checked on the gateway's own
  // histogram, which leaves out the network hop k6 adds.
  thresholds: {
    'http_req_duration{name:gateway}': ['max>=0'],
    'http_req_duration{name:direct}': ['max>=0'],
    checks: ['rate>0.99'],
  },
};

// 100 customers at 40 requests per second stay well under the gateway's 100 per minute each.
export function setup() {
  const tokens = registerCustomers(100, 'overhead').map(tokenOf);
  tokens.forEach(waitForWallet);
  return { tokens };
}

const pick = (tokens) => tokens[Math.floor(Math.random() * tokens.length)];

export function throughGateway({ tokens }) {
  const response = http.get(`${GATEWAY}/api/wallet/me`, {
    headers: bearer(pick(tokens)),
    tags: { name: 'gateway' },
  });
  check(response, { 'balance read': (r) => r.status === 200 });
}

export function direct({ tokens }) {
  const response = http.get(`${WALLET}/wallet/me`, {
    headers: bearer(pick(tokens)),
    tags: { name: 'direct' },
  });
  check(response, { 'balance read': (r) => r.status === 200 });
}

const gatewaySummary = summary('gateway-overhead', 'http_req_duration{name:gateway}');

export function handleSummary(data) {
  const result = gatewaySummary(data);
  const direct = data.metrics['http_req_duration{name:direct}'].values;
  result.stdout += `gateway-overhead: straight at the wallet p95 ${direct['p(95)'].toFixed(1)} ms, median ${direct.med.toFixed(1)} ms\n`;
  return result;
}
