import { RuleOverlapError } from '../../application/errors';
import type { EarningRuleRepository } from '../../application/ports';
import { categoryOf, EarningRule } from '../../domain/earning-rule';
import { hasSqlState, SQL_EXCLUSION_VIOLATION } from './create-prisma-client';
import type { EarningRule as EarningRuleRow, PrismaClient } from './generated/client';

export class PrismaEarningRuleRepository implements EarningRuleRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async add(rule: EarningRule): Promise<void> {
    await refuseOverlap(this.prisma.earningRule.create({ data: rowOf(rule) }));
  }

  async save(rule: EarningRule): Promise<void> {
    const { id, ...data } = rowOf(rule);
    await refuseOverlap(this.prisma.earningRule.update({ where: { id }, data }));
  }

  async remove(id: string): Promise<void> {
    await this.prisma.earningRule.deleteMany({ where: { id } });
  }

  async findById(id: string): Promise<EarningRule | null> {
    const row = await this.prisma.earningRule.findUnique({ where: { id } });
    return row === null ? null : toDomain(row);
  }

  async findInForce(category: string, at: Date): Promise<EarningRule | null> {
    const row = await this.prisma.earningRule.findFirst({
      where: {
        category,
        validFrom: { lte: at },
        OR: [{ validUntil: null }, { validUntil: { gt: at } }],
      },
    });
    return row === null ? null : toDomain(row);
  }

  async list(filter: { category: string | null }): Promise<EarningRule[]> {
    const rows = await this.prisma.earningRule.findMany({
      where: filter.category === null ? {} : { category: filter.category },
      orderBy: [{ category: 'asc' }, { validFrom: 'asc' }],
    });
    return rows.map(toDomain);
  }
}

/** FR-WA03: the exclusion constraint has the last word over two simultaneous writes. */
async function refuseOverlap(write: Promise<unknown>): Promise<void> {
  try {
    await write;
  } catch (error) {
    if (hasSqlState(error, SQL_EXCLUSION_VIOLATION)) {
      throw new RuleOverlapError();
    }
    throw error;
  }
}

function rowOf(rule: EarningRule): EarningRuleRow {
  const props = rule.toProps();
  return {
    id: props.id,
    category: props.category,
    multiplierHundredths: props.multiplierHundredths,
    validFrom: props.validFrom,
    validUntil: props.validUntil,
    createdBy: props.createdBy,
    createdAt: props.createdAt,
    updatedAt: props.updatedAt,
  };
}

function toDomain(row: EarningRuleRow): EarningRule {
  return EarningRule.restore({ ...row, category: categoryOf(row.category) });
}
