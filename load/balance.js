import http from 'k6/http';
import { check } from 'k6';
import { WALLET, bearer, registerCustomers, summary, tokenOf, waitForWallet } from './lib/stack.js';

// NFR-WA04: balance lookup p95 < 50 ms, straight at the wallet.
export const options = {
  scenarios: {
    balances: {
      executor: 'constant-arrival-rate',
      rate: 100,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 20,
      maxVUs: 100,
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)'],
  thresholds: { 'http_req_duration{name:balance}': ['p(95)<50'], checks: ['rate>0.99'] },
};

export function setup() {
  const tokens = registerCustomers(50, 'balance').map(tokenOf);
  tokens.forEach(waitForWallet);
  return { tokens };
}

export default function ({ tokens }) {
  const token = tokens[Math.floor(Math.random() * tokens.length)];
  const response = http.get(`${WALLET}/wallet/me`, {
    headers: bearer(token),
    tags: { name: 'balance' },
  });
  check(response, { 'balance read': (r) => r.status === 200 });
}

export const handleSummary = summary('balance', 'http_req_duration{name:balance}');
