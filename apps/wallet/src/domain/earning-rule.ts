import { STORE_CATEGORIES, type StoreCategoryName } from '@mall/contracts';
import {
  InvalidCategoryError,
  InvalidMultiplierError,
  InvalidRulePeriodError,
  RuleNotEditableError,
} from './errors';
import { MAX_MULTIPLIER_HUNDREDTHS, MIN_MULTIPLIER_HUNDREDTHS } from './points';

export interface EarningRuleProps {
  id: string;
  category: StoreCategoryName;
  multiplierHundredths: number;
  /** Inclusive. */
  validFrom: Date;
  /** Exclusive; `null` is open-ended. */
  validUntil: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RuleChanges {
  multiplierHundredths?: number;
  validFrom?: Date;
  validUntil?: Date | null;
}

const CATEGORIES = new Set<string>(STORE_CATEGORIES);

export function categoryOf(value: string): StoreCategoryName {
  if (!CATEGORIES.has(value)) {
    throw new InvalidCategoryError(value);
  }
  return value as StoreCategoryName;
}

/**
 * FR-WA03: a multiplier for one store category over a half-open period. A rule never changes what
 * it already credited (ADR 0018): it starts at or after its creation, a rule in force can only have
 * its end moved to now or later, and a rule that ended is final.
 */
export class EarningRule {
  private constructor(private props: EarningRuleProps) {}

  static create(input: {
    id: string;
    category: string;
    multiplierHundredths: number;
    validFrom: Date;
    validUntil: Date | null;
    createdBy: string;
    now: Date;
  }): EarningRule {
    assertMultiplier(input.multiplierHundredths);
    assertNotBefore(input.validFrom, input.now, 'a rule cannot start in the past');
    assertPeriod(input.validFrom, input.validUntil);
    return new EarningRule({
      id: input.id,
      category: categoryOf(input.category),
      multiplierHundredths: input.multiplierHundredths,
      validFrom: input.validFrom,
      validUntil: input.validUntil,
      createdBy: input.createdBy,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  static restore(props: EarningRuleProps): EarningRule {
    return new EarningRule({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get category(): StoreCategoryName {
    return this.props.category;
  }

  get multiplierHundredths(): number {
    return this.props.multiplierHundredths;
  }

  get validFrom(): Date {
    return this.props.validFrom;
  }

  get validUntil(): Date | null {
    return this.props.validUntil;
  }

  appliesAt(instant: Date): boolean {
    return (
      this.props.validFrom.getTime() <= instant.getTime() &&
      (this.props.validUntil === null || instant.getTime() < this.props.validUntil.getTime())
    );
  }

  /** Same category and a shared instant; two such rules must never both exist. */
  overlaps(other: EarningRule): boolean {
    return (
      this.props.id !== other.id &&
      this.props.category === other.category &&
      this.props.validFrom.getTime() < endOf(other.validUntil) &&
      other.validFrom.getTime() < endOf(this.props.validUntil)
    );
  }

  change(changes: RuleChanges, now: Date): void {
    if (this.hasEnded(now)) {
      throw new RuleNotEditableError('it has ended');
    }
    const next = { ...this.props };
    if (changes.multiplierHundredths !== undefined) {
      assertMultiplier(changes.multiplierHundredths);
      next.multiplierHundredths = changes.multiplierHundredths;
    }
    if (changes.validFrom !== undefined) {
      next.validFrom = changes.validFrom;
    }
    if (changes.validUntil !== undefined) {
      next.validUntil = changes.validUntil;
    }
    if (this.hasStarted(now)) {
      if (
        next.multiplierHundredths !== this.props.multiplierHundredths ||
        next.validFrom.getTime() !== this.props.validFrom.getTime()
      ) {
        throw new RuleNotEditableError('a rule in force can only have its end moved');
      }
      if (next.validUntil !== null) {
        assertNotBefore(next.validUntil, now, 'a rule in force cannot end in the past');
      }
    } else {
      assertNotBefore(next.validFrom, now, 'a rule cannot start in the past');
    }
    assertPeriod(next.validFrom, next.validUntil);
    next.updatedAt = now;
    this.props = next;
  }

  /** Only a rule that has not started can go: one that started may have credited points. */
  assertDeletable(now: Date): void {
    if (this.hasStarted(now)) {
      throw new RuleNotEditableError('it has started; end it instead');
    }
  }

  hasStarted(now: Date): boolean {
    return this.props.validFrom.getTime() <= now.getTime();
  }

  hasEnded(now: Date): boolean {
    return this.props.validUntil !== null && this.props.validUntil.getTime() <= now.getTime();
  }

  toProps(): EarningRuleProps {
    return { ...this.props };
  }
}

function endOf(validUntil: Date | null): number {
  return validUntil === null ? Number.POSITIVE_INFINITY : validUntil.getTime();
}

function assertMultiplier(value: number): void {
  if (
    !Number.isInteger(value) ||
    value < MIN_MULTIPLIER_HUNDREDTHS ||
    value > MAX_MULTIPLIER_HUNDREDTHS
  ) {
    throw new InvalidMultiplierError();
  }
}

function assertNotBefore(instant: Date, now: Date, reason: string): void {
  if (instant.getTime() < now.getTime()) {
    throw new InvalidRulePeriodError(reason);
  }
}

function assertPeriod(validFrom: Date, validUntil: Date | null): void {
  if (validUntil !== null && validUntil.getTime() <= validFrom.getTime()) {
    throw new InvalidRulePeriodError('the end must come after the start');
  }
}
