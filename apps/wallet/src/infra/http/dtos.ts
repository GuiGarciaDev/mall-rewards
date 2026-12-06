import { STORE_CATEGORIES } from '@mall/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { WalletBalance } from '../../application/ports';
import type { StatementPage } from '../../application/queries';
import type { EarningRule } from '../../domain/earning-rule';
import { type LedgerEntry, LedgerEntryType, LedgerOrigin } from '../../domain/ledger-entry';

export const MAX_STATEMENT_LIMIT = 100;

export class BalanceResponse {
  @ApiProperty({ format: 'uuid' })
  customerId!: string;

  @ApiProperty({ example: 1_250 })
  balance!: number;
}

export function balanceResponse(wallet: WalletBalance): BalanceResponse {
  return { customerId: wallet.customerId, balance: wallet.balance };
}

export class StatementQuery {
  @ApiPropertyOptional({ description: 'The nextCursor of the previous page.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  cursor?: string;

  @ApiPropertyOptional({ enum: LedgerEntryType, isArray: true, description: 'Repeatable.' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value) ? (value as unknown[]) : [value],
  )
  @IsEnum(LedgerEntryType, { each: true })
  type?: LedgerEntryType[];

  @ApiPropertyOptional({ format: 'date-time', description: 'Recorded at or after.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'Recorded before.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_STATEMENT_LIMIT, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_STATEMENT_LIMIT)
  limit = 20;
}

export class OriginResponse {
  @ApiProperty({ enum: LedgerOrigin })
  type!: LedgerOrigin;

  @ApiProperty({ description: 'The purchase, the redemption or the Idempotency-Key.' })
  id!: string;
}

export class EntryResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: LedgerEntryType })
  type!: LedgerEntryType;

  @ApiProperty({ description: 'Signed: credits and reversals positive, debits negative.' })
  points!: number;

  @ApiProperty()
  balanceAfter!: number;

  @ApiProperty({ type: OriginResponse })
  origin!: OriginResponse;

  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'null: the default.' })
  ruleId!: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 100, description: '100 is 1×.' })
  multiplierHundredths!: number | null;

  @ApiProperty({ type: String, nullable: true })
  reason!: string | null;

  @ApiProperty({ format: 'date-time' })
  occurredAt!: string;

  @ApiProperty({ format: 'date-time' })
  recordedAt!: string;
}

export function entryResponse(entry: LedgerEntry): EntryResponse {
  return {
    id: entry.id,
    type: entry.type,
    points: entry.points,
    balanceAfter: entry.balanceAfter,
    origin: { type: entry.origin.type, id: entry.origin.id },
    ruleId: entry.rule?.ruleId ?? null,
    multiplierHundredths: entry.rule?.multiplierHundredths ?? null,
    reason: entry.reason,
    occurredAt: entry.occurredAt.toISOString(),
    recordedAt: entry.recordedAt.toISOString(),
  };
}

export class StatementResponse {
  @ApiProperty({ type: [EntryResponse] })
  items!: EntryResponse[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export function statementResponse(page: StatementPage): StatementResponse {
  return { items: page.items.map(entryResponse), nextCursor: page.nextCursor };
}

export class AdjustmentRequest {
  @ApiProperty({ example: -200, description: 'Signed, not zero.' })
  @IsInt()
  points!: number;

  @ApiProperty({ maxLength: 500, example: 'Purchase credited twice' })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class RuleRequest {
  @ApiProperty({ enum: STORE_CATEGORIES })
  @IsIn(STORE_CATEGORIES)
  category!: string;

  @ApiProperty({ minimum: 1, maximum: 1_000, example: 200, description: '100 is 1×.' })
  @IsInt()
  multiplierHundredths!: number;

  @ApiProperty({ format: 'date-time', description: 'Now or later.' })
  @IsISO8601({ strict: true })
  validFrom!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Excluded; null: open-ended.',
  })
  @ValidateIf((_request, value) => value !== null && value !== undefined)
  @IsISO8601({ strict: true })
  validUntil?: string | null;
}

export class RuleChangeRequest {
  @ApiPropertyOptional({ minimum: 1, maximum: 1_000 })
  @IsOptional()
  @IsInt()
  multiplierHundredths?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  validFrom?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @ValidateIf((_request, value) => value !== null && value !== undefined)
  @IsISO8601({ strict: true })
  validUntil?: string | null;
}

export class RulesQuery {
  @ApiPropertyOptional({ enum: STORE_CATEGORIES })
  @IsOptional()
  @IsIn(STORE_CATEGORIES)
  category?: string;
}

export class RuleResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: STORE_CATEGORIES })
  category!: string;

  @ApiProperty()
  multiplierHundredths!: number;

  @ApiProperty({ format: 'date-time' })
  validFrom!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  validUntil!: string | null;
}

export function ruleResponse(rule: EarningRule): RuleResponse {
  return {
    id: rule.id,
    category: rule.category,
    multiplierHundredths: rule.multiplierHundredths,
    validFrom: rule.validFrom.toISOString(),
    validUntil: rule.validUntil?.toISOString() ?? null,
  };
}

export function dateOf(value: string | undefined): Date | null {
  return value === undefined ? null : new Date(value);
}
