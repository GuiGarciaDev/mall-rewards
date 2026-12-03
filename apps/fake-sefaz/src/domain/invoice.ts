export interface FakeInvoice {
  accessKey: string;
  cnpj: string;
  issuedAt: Date;
  /** `vNF` as SEFAZ writes it: a decimal with a dot. */
  totalAmount: string;
  cpf: string | null;
  scenario: string;
}
