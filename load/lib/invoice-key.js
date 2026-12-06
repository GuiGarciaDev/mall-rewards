// A random NFC-e access key of the store the purchases seed registers.
const STORE_CNPJ = '11222333000181';
const KEY_WEIGHTS = Array.from({ length: 43 }, (_, index) => 2 + ((42 - index) % 8));

function digits(length) {
  return Array.from({ length }, () => String(Math.floor(Math.random() * 10))).join('');
}

export function invoiceKey() {
  const now = new Date();
  const yymm = `${String(now.getUTCFullYear()).slice(2)}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const prefix = `35${yymm}${STORE_CNPJ}65001${digits(9)}1${digits(8)}`;
  const sum = KEY_WEIGHTS.reduce(
    (total, weight, index) => total + Number(prefix[index]) * weight,
    0,
  );
  const remainder = sum % 11;
  return `${prefix}${remainder < 2 ? 0 : 11 - remainder}`;
}
