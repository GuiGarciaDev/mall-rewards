import { check } from 'k6';
import { login, registerCustomers, summary } from './lib/stack.js';

// NFR-ID05: login p95 < 300 ms. Identity is called directly; the gateway's login limit is per
// address and would turn this into a test of the limit.
export const options = {
  scenarios: {
    logins: {
      executor: 'constant-arrival-rate',
      rate: 20,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 20,
      maxVUs: 60,
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)'],
  thresholds: { 'http_req_duration{name:login}': ['p(95)<300'], checks: ['rate>0.99'] },
};

export function setup() {
  return { customers: registerCustomers(50, 'login') };
}

export default function ({ customers }) {
  const customer = customers[Math.floor(Math.random() * customers.length)];
  const response = login(customer, { name: 'login' });
  check(response, { 'logged in': (r) => r.status === 200 });
}

export const handleSummary = summary('login', 'http_req_duration{name:login}');
