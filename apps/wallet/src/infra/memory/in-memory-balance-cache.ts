import type { BalanceCache, WalletBalance } from '../../application/ports';

/** For the unit tests; it shares the contract suite of the Redis one. */
export class InMemoryBalanceCache implements BalanceCache {
  private readonly balances = new Map<string, WalletBalance>();
  /** Set by a test to act as a Redis that is away: reads miss and writes are lost. */
  unavailable = false;

  get(customerId: string): Promise<WalletBalance | null> {
    const cached = this.unavailable ? undefined : this.balances.get(customerId);
    return Promise.resolve(cached === undefined ? null : { ...cached });
  }

  put(balance: WalletBalance): Promise<void> {
    const cached = this.balances.get(balance.customerId);
    if (!this.unavailable && (cached === undefined || cached.version < balance.version)) {
      this.balances.set(balance.customerId, { ...balance });
    }
    return Promise.resolve();
  }
}
