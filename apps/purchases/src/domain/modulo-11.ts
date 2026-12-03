/**
 * The check digit shared by the CNPJ and the NF-e access key: weights 2 to 9 from the rightmost
 * digit, restarting at 2, and a remainder below 2 gives 0.
 */
export function modulo11CheckDigit(digits: string): number {
  let sum = 0;
  let weight = 2;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    sum += Number(digits[index]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const remainder = sum % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}
