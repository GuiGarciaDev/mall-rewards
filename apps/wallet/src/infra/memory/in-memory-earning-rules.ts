import { RuleOverlapError } from '../../application/errors';
import type { EarningRuleRepository } from '../../application/ports';
import { EarningRule } from '../../domain/earning-rule';

/** For the unit tests; it shares the contract suite of the Postgres one. */
export class InMemoryEarningRuleRepository implements EarningRuleRepository {
  private readonly rules = new Map<string, EarningRule>();

  add(rule: EarningRule): Promise<void> {
    return this.store(rule);
  }

  save(rule: EarningRule): Promise<void> {
    return this.store(rule);
  }

  remove(id: string): Promise<void> {
    this.rules.delete(id);
    return Promise.resolve();
  }

  findById(id: string): Promise<EarningRule | null> {
    return Promise.resolve(copyOf(this.rules.get(id)));
  }

  findInForce(category: string, at: Date): Promise<EarningRule | null> {
    return Promise.resolve(
      copyOf(
        [...this.rules.values()].find((rule) => rule.category === category && rule.appliesAt(at)),
      ),
    );
  }

  list(filter: { category: string | null }): Promise<EarningRule[]> {
    return Promise.resolve(
      [...this.rules.values()]
        .filter((rule) => filter.category === null || rule.category === filter.category)
        .sort(
          (a, b) =>
            a.category.localeCompare(b.category, 'en') ||
            a.validFrom.getTime() - b.validFrom.getTime(),
        )
        .map((rule) => EarningRule.restore(rule.toProps())),
    );
  }

  private store(rule: EarningRule): Promise<void> {
    if ([...this.rules.values()].some((other) => other.overlaps(rule))) {
      return Promise.reject(new RuleOverlapError());
    }
    this.rules.set(rule.id, EarningRule.restore(rule.toProps()));
    return Promise.resolve();
  }
}

function copyOf(rule: EarningRule | undefined): EarningRule | null {
  return rule === undefined ? null : EarningRule.restore(rule.toProps());
}
