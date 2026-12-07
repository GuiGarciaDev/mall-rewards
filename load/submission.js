import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';
import { PURCHASES, bearer, registerCustomers, summary, tokenOf } from './lib/stack.js';
import { invoiceKey } from './lib/invoice-key.js';

// NFR-PU04: the submission answers p95 < 150 ms even with SEFAZ slow. The runner restarts
// fake-sefaz with FAKE_SEFAZ_LATENCY_MS=5000 for this script: validation happens after the 202.
export const options = {
  scenarios: {
    submissions: {
      executor: 'constant-arrival-rate',
      rate: 20,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 20,
      maxVUs: 60,
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)'],
  thresholds: { 'http_req_duration{name:submission}': ['p(95)<150'], checks: ['rate>0.99'] },
};

// Each customer may submit 10 invoices a day (FR-PU12): the 1 200 submissions are shared in turn
// among 130 of them, 9 or 10 each.
export function setup() {
  return { tokens: registerCustomers(130, 'submission').map(tokenOf) };
}

export default function ({ tokens }) {
  const token = tokens[exec.scenario.iterationInTest % tokens.length];
  const response = http.post(`${PURCHASES}/purchases`, JSON.stringify({ invoice: invoiceKey() }), {
    headers: bearer(token),
    tags: { name: 'submission' },
  });
  check(response, { accepted: (r) => r.status === 202 });
}

export const handleSummary = summary('submission', 'http_req_duration{name:submission}');
