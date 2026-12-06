import { randomUUID } from 'node:crypto';
import { RuleOverlapError } from '../../src/application/errors';
import type { EarningRuleRepository } from '../../src/application/ports';
import { EarningRule } from '../../src/domain/earning-rule';

export interface EarningRuleRepositoryHarness {
  rules: () => EarningRuleRepository;
}

const NOW = new Date('2026-12-10T12:00:00.000Z');
const days = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000);
const ADMIN = '00000000-0000-4000-8000-0000000000a1';

function rule(category: string, from: number, until: number | null, multiplier = 200) {
  return EarningRule.create({
    id: randomUUID(),
    category,
    multiplierHundredths: multiplier,
    validFrom: days(from),
    validUntil: until === null ? null : days(until),
    createdBy: ADMIN,
    now: NOW,
  });
}

/** Run against the in-memory rules and the Postgres ones, so the fake cannot drift. */
export function earningRuleRepositoryContract(
  name: string,
  harness: () => Promise<EarningRuleRepositoryHarness>,
) {
  describe(`${name} (earning rule repository contract)`, () => {
    let rules: EarningRuleRepository;

    beforeEach(async () => {
      rules = (await harness()).rules();
    });

    it('FR-WA03: stores rules and lists them by category, then start', async () => {
      const late = rule('FOOD', 10, null);
      const early = rule('FOOD', 1, 3);
      const books = rule('BOOKS', 5, 6);
      for (const each of [late, early, books]) {
        await rules.add(each);
      }

      await expect(rules.findById(early.id)).resolves.toEqual(early);
      await expect(rules.findById(randomUUID())).resolves.toBeNull();
      await expect(rules.list({ category: null })).resolves.toEqual([books, early, late]);
      await expect(rules.list({ category: 'FOOD' })).resolves.toEqual([early, late]);
      await expect(rules.list({ category: 'HOME' })).resolves.toEqual([]);
    });

    it('FR-WA02: finds the rule in force from its first instant up to, not including, its end', async () => {
      const bounded = rule('FASHION', 1, 3);
      const open = rule('FASHION', 3, null);
      await rules.add(bounded);
      await rules.add(open);

      await expect(
        rules.findInForce('FASHION', new Date(days(1).getTime() - 1)),
      ).resolves.toBeNull();
      await expect(rules.findInForce('FASHION', days(1))).resolves.toEqual(bounded);
      await expect(rules.findInForce('FASHION', new Date(days(3).getTime() - 1))).resolves.toEqual(
        bounded,
      );
      await expect(rules.findInForce('FASHION', days(3))).resolves.toEqual(open);
      await expect(rules.findInForce('FASHION', days(900))).resolves.toEqual(open);
      await expect(rules.findInForce('FOOD', days(2))).resolves.toBeNull();
      await expect(rules.findInForce('TOYS', days(2))).resolves.toBeNull();
    });

    it('FR-WA03: refuses a rule overlapping another of its category, on add and on save', async () => {
      await rules.add(rule('SPORTS', 1, 5));
      const after = rule('SPORTS', 5, 8);
      await rules.add(after);
      await rules.add(rule('HOME', 1, 5));

      await expect(rules.add(rule('SPORTS', 4, 6))).rejects.toThrow(RuleOverlapError);
      await expect(rules.add(rule('SPORTS', 0, null))).rejects.toThrow(RuleOverlapError);

      after.change({ validFrom: days(4) }, NOW);
      await expect(rules.save(after)).rejects.toThrow(RuleOverlapError);
      await expect(rules.list({ category: 'SPORTS' })).resolves.toHaveLength(2);
    });

    it('FR-WA03: saves a change and removes a rule', async () => {
      const subject = rule('BEAUTY', 1, 2);
      await rules.add(subject);

      subject.change({ multiplierHundredths: 450, validUntil: null }, NOW);
      await rules.save(subject);
      await expect(rules.findById(subject.id)).resolves.toEqual(subject);

      await rules.remove(subject.id);
      await rules.remove(subject.id);
      await expect(rules.findById(subject.id)).resolves.toBeNull();
    });
  });
}
