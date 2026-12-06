import http from 'k6/http';
import { sleep } from 'k6';

// The scripts run in a container on the backend network and call the services by their compose
// names: the edge proxy and the gateway rate limit by address, which one load generator would hit.
export const IDENTITY = __ENV.IDENTITY_URL || 'http://identity:3001';
export const GATEWAY = __ENV.GATEWAY_URL || 'http://gateway:3000';
export const PURCHASES = __ENV.PURCHASES_URL || 'http://purchases:3002';
export const WALLET = __ENV.WALLET_URL || 'http://wallet:3003';

const JSON_HEADERS = { 'content-type': 'application/json' };

export function cpf(seed) {
  const digits = Array.from(String(100000000 + (seed % 899999999)).padStart(9, '0'), Number);
  for (const length of [9, 10]) {
    const sum = digits
      .slice(0, length)
      .reduce((total, digit, i) => total + digit * (length + 1 - i), 0);
    const rest = sum % 11;
    digits.push(rest < 2 ? 0 : 11 - rest);
  }
  return digits.join('');
}

/** Registers `count` customers of this run and returns their credentials. */
export function registerCustomers(count, prefix) {
  const run = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const seed = Math.floor(Math.random() * 800000000);
  const customers = [];
  for (let index = 0; index < count; index += 1) {
    const customer = {
      email: `${prefix}-${run}-${index}@load.test`,
      password: 'load-test-password-1',
    };
    const response = http.post(
      `${IDENTITY}/auth/register`,
      JSON.stringify({ name: `Load ${index}`, cpf: cpf(seed + index), ...customer }),
      { headers: JSON_HEADERS },
    );
    if (response.status !== 201) {
      throw new Error(`register answered ${response.status}: ${response.body}`);
    }
    customers.push(customer);
  }
  return customers;
}

export function login(customer, tags = {}) {
  return http.post(`${IDENTITY}/auth/login`, JSON.stringify(customer), {
    headers: JSON_HEADERS,
    tags,
  });
}

export function tokenOf(customer) {
  const response = login(customer);
  if (response.status !== 200) {
    throw new Error(`login answered ${response.status}: ${response.body}`);
  }
  return response.json('accessToken');
}

/** The wallet opens an account when it consumes UserRegistered; waits until it has. */
export function waitForWallet(token) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (http.get(`${WALLET}/wallet/me`, { headers: bearer(token) }).status === 200) {
      return;
    }
    sleep(1);
  }
  throw new Error('the wallet account was not opened');
}

export function bearer(token) {
  return { authorization: `Bearer ${token}`, ...JSON_HEADERS };
}

/** Prints the p95 the phase README records, and keeps the whole summary as JSON. */
export function summary(name, metric) {
  return (data) => {
    const values = data.metrics[metric].values;
    const line = `${name}: p95 ${values['p(95)'].toFixed(1)} ms, p99 ${values['p(99)'].toFixed(1)} ms, median ${values.med.toFixed(1)} ms over ${data.metrics.iterations.values.count} iterations\n`;
    return { stdout: line, [`/results/${name}.json`]: JSON.stringify(data, null, 2) };
  };
}
