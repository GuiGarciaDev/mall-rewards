import type { Clock, IdGenerator } from '@mall/kernel';
import { EarningRule, type RuleChanges } from '../domain/earning-rule';
import { RuleNotFoundError } from './errors';
import type { EarningRuleRepository } from './ports';

/** FR-WA03. The repository refuses an overlap, and the database has the last word under races. */
export class CreateEarningRule {
  constructor(
    private readonly rules: EarningRuleRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    category: string;
    multiplierHundredths: number;
    validFrom: Date;
    validUntil: Date | null;
    createdBy: string;
  }): Promise<EarningRule> {
    const rule = EarningRule.create({ ...input, id: this.ids.generate(), now: this.clock.now() });
    await this.rules.add(rule);
    return rule;
  }
}

/** FR-WA03: within what a rule may still change (ADR 0018). */
export class ChangeEarningRule {
  constructor(
    private readonly rules: EarningRuleRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: { ruleId: string; changes: RuleChanges }): Promise<EarningRule> {
    const rule = await this.rules.findById(input.ruleId);
    if (rule === null) {
      throw new RuleNotFoundError();
    }
    rule.change(input.changes, this.clock.now());
    await this.rules.save(rule);
    return rule;
  }
}

/** FR-WA03: only a rule that has not started yet. */
export class DeleteEarningRule {
  constructor(
    private readonly rules: EarningRuleRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: { ruleId: string }): Promise<void> {
    const rule = await this.rules.findById(input.ruleId);
    if (rule === null) {
      throw new RuleNotFoundError();
    }
    rule.assertDeletable(this.clock.now());
    await this.rules.remove(rule.id);
  }
}

export class ListEarningRules {
  constructor(private readonly rules: EarningRuleRepository) {}

  execute(input: { category: string | null }): Promise<EarningRule[]> {
    return this.rules.list(input);
  }
}

export class GetEarningRule {
  constructor(private readonly rules: EarningRuleRepository) {}

  async execute(input: { ruleId: string }): Promise<EarningRule> {
    const rule = await this.rules.findById(input.ruleId);
    if (rule === null) {
      throw new RuleNotFoundError();
    }
    return rule;
  }
}
