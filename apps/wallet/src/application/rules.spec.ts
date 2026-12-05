import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import { ADMIN, InMemoryEarningRuleRepository } from '../../test/fakes';
import { InvalidCategoryError, RuleNotEditableError } from '../domain/errors';
import { RuleNotFoundError, RuleOverlapError } from './errors';
import {
  ChangeEarningRule,
  CreateEarningRule,
  DeleteEarningRule,
  GetEarningRule,
  ListEarningRules,
} from './rules';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const days = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000);
const MISSING = '00000000-0000-4000-8000-0000000000ff';

function setup() {
  const rules = new InMemoryEarningRuleRepository();
  const clock = new FixedClock(NOW);
  return {
    rules,
    clock,
    create: new CreateEarningRule(rules, new SequentialIdGenerator(), clock),
    change: new ChangeEarningRule(rules, clock),
    remove: new DeleteEarningRule(rules, clock),
    list: new ListEarningRules(rules),
    get: new GetEarningRule(rules),
  };
}

const blackFriday = {
  category: 'ELECTRONICS',
  multiplierHundredths: 300,
  validFrom: days(1),
  validUntil: days(4),
  createdBy: ADMIN,
};

describe('earning rules', () => {
  it('FR-WA03: creates a rule, finds it, and lists the rules by category then start', async () => {
    const subject = setup();

    const rule = await subject.create.execute(blackFriday);
    await subject.create.execute({ ...blackFriday, validFrom: days(10), validUntil: null });
    await subject.create.execute({ ...blackFriday, category: 'BOOKS' });

    await expect(subject.get.execute({ ruleId: rule.id })).resolves.toEqual(rule);
    const all = await subject.list.execute({ category: null });
    expect(all.map((item) => [item.category, item.validFrom])).toEqual([
      ['BOOKS', days(1)],
      ['ELECTRONICS', days(1)],
      ['ELECTRONICS', days(10)],
    ]);
    await expect(subject.list.execute({ category: 'BOOKS' })).resolves.toHaveLength(1);
    await expect(subject.rules.findInForce('ELECTRONICS', days(2))).resolves.toEqual(rule);
    await expect(subject.rules.findInForce('ELECTRONICS', days(4))).resolves.toBeNull();
  });

  it('FR-WA03: refuses a rule overlapping another of its category, not one that meets it', async () => {
    const subject = setup();
    await subject.create.execute(blackFriday);

    await expect(
      subject.create.execute({ ...blackFriday, validFrom: days(3), validUntil: days(5) }),
    ).rejects.toThrow(RuleOverlapError);
    await expect(
      subject.create.execute({ ...blackFriday, validFrom: days(4), validUntil: days(5) }),
    ).resolves.toMatchObject({ validFrom: days(4) });
    await expect(subject.create.execute({ ...blackFriday, category: 'TOYS' })).rejects.toThrow(
      InvalidCategoryError,
    );
  });

  it('FR-WA03: changes a rule within what it may still change, and refuses an overlap', async () => {
    const subject = setup();
    const first = await subject.create.execute(blackFriday);
    await subject.create.execute({ ...blackFriday, validFrom: days(10), validUntil: days(12) });

    await expect(
      subject.change.execute({ ruleId: first.id, changes: { multiplierHundredths: 250 } }),
    ).resolves.toMatchObject({ multiplierHundredths: 250 });
    await expect(
      subject.change.execute({ ruleId: first.id, changes: { validUntil: days(11) } }),
    ).rejects.toThrow(RuleOverlapError);
    await expect(subject.get.execute({ ruleId: first.id })).resolves.toMatchObject({
      validUntil: days(4),
      multiplierHundredths: 250,
    });

    subject.clock.set(days(2));
    await expect(
      subject.change.execute({ ruleId: first.id, changes: { multiplierHundredths: 100 } }),
    ).rejects.toThrow(RuleNotEditableError);
    await expect(
      subject.change.execute({ ruleId: first.id, changes: { validUntil: days(2) } }),
    ).resolves.toMatchObject({ validUntil: days(2) });
  });

  it('FR-WA03: deletes a rule only before it starts', async () => {
    const subject = setup();
    const rule = await subject.create.execute(blackFriday);
    const later = await subject.create.execute({
      ...blackFriday,
      validFrom: days(5),
      validUntil: null,
    });

    await subject.remove.execute({ ruleId: later.id });
    subject.clock.set(days(1));

    await expect(subject.remove.execute({ ruleId: rule.id })).rejects.toThrow(RuleNotEditableError);
    await expect(subject.list.execute({ category: null })).resolves.toEqual([rule]);
  });

  it('FR-WA03: an unknown rule is not found', async () => {
    const subject = setup();

    await expect(subject.get.execute({ ruleId: MISSING })).rejects.toThrow(RuleNotFoundError);
    await expect(subject.change.execute({ ruleId: MISSING, changes: {} })).rejects.toThrow(
      RuleNotFoundError,
    );
    await expect(subject.remove.execute({ ruleId: MISSING })).rejects.toThrow(RuleNotFoundError);
  });
});
