import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { CatalogFilters, CatalogItem } from '../../application/catalog';
import type { Page } from '../../application/ports';
import { FAILURE_REASONS, type Redemption, REDEMPTION_STATUSES } from '../../domain/redemption';
import {
  FUNDERS,
  type FundedBy,
  LIMITS,
  REWARD_TYPES,
  type RewardDetails,
  type RewardType,
} from '../../domain/reward';
import {
  formatVoucherCode,
  type Voucher,
  VOUCHER_STATUSES,
  type VoucherStatus,
} from '../../domain/voucher';

export const MAX_PAGE_SIZE = 50;

export class PageQuery {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize = 20;
}

export class CatalogQuery extends PageQuery {
  @ApiPropertyOptional({ enum: REWARD_TYPES, isArray: true, description: 'Repeatable.' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value) ? (value as unknown[]) : [value],
  )
  @IsIn(REWARD_TYPES, { each: true })
  type?: RewardType[];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  storeId?: string;

  @ApiPropertyOptional({ enum: FUNDERS })
  @IsOptional()
  @IsIn(FUNDERS)
  fundedBy?: FundedBy;

  @ApiPropertyOptional({ minimum: 1, description: 'Only rewards that cost at most this.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(LIMITS.maxPointsCost)
  maxPointsCost?: number;
}

export function catalogFilters(query: CatalogQuery): CatalogFilters {
  return {
    types: query.type ?? [],
    storeId: query.storeId ?? null,
    fundedBy: query.fundedBy ?? null,
    maxPointsCost: query.maxPointsCost ?? null,
    offset: (query.page - 1) * query.pageSize,
    limit: query.pageSize,
  };
}

/** The fields of each type: only those of the reward's type may be sent (FR-RW01). */
class DetailFields {
  @ApiPropertyOptional({ minimum: 1, maximum: LIMITS.maxHours, description: 'PARKING only.' })
  @IsOptional()
  @IsInt()
  hours?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: LIMITS.maxTickets, description: 'CINEMA only.' })
  @IsOptional()
  @IsInt()
  tickets?: number;

  @ApiPropertyOptional({ format: 'uuid', description: 'STORE_DISCOUNT only.' })
  @IsOptional()
  @IsUUID()
  storeId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, description: 'STORE_DISCOUNT only.' })
  @IsOptional()
  @IsInt()
  percentOff?: number;
}

export class RewardRequest extends DetailFields {
  @ApiProperty({ enum: REWARD_TYPES })
  @IsIn(REWARD_TYPES)
  type!: RewardType;

  @ApiProperty({ maxLength: LIMITS.titleLength, example: '2 hours of parking' })
  @IsString()
  @MaxLength(LIMITS.titleLength)
  title!: string;

  @ApiPropertyOptional({ maxLength: LIMITS.descriptionLength })
  @IsOptional()
  @IsString()
  @MaxLength(LIMITS.descriptionLength)
  description?: string;

  @ApiProperty({ minimum: 1, example: 300 })
  @IsInt()
  pointsCost!: number;

  @ApiProperty({ minimum: 0, example: 100 })
  @IsInt()
  stock!: number;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  displayFrom!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Excluded; null: open-ended.',
  })
  @ValidateIf((_request, value) => value !== null && value !== undefined)
  @IsISO8601({ strict: true })
  displayUntil?: string | null;

  @ApiProperty({ enum: FUNDERS, description: 'STORE only for a store discount.' })
  @IsIn(FUNDERS)
  fundedBy!: FundedBy;
}

export class RewardChangeRequest extends DetailFields {
  @ApiPropertyOptional({ maxLength: LIMITS.titleLength })
  @IsOptional()
  @IsString()
  @MaxLength(LIMITS.titleLength)
  title?: string;

  @ApiPropertyOptional({ maxLength: LIMITS.descriptionLength })
  @IsOptional()
  @IsString()
  @MaxLength(LIMITS.descriptionLength)
  description?: string;

  @ApiPropertyOptional({ minimum: 1, description: 'Applies to new redemptions only.' })
  @IsOptional()
  @IsInt()
  pointsCost?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  displayFrom?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @ValidateIf((_request, value) => value !== null && value !== undefined)
  @IsISO8601({ strict: true })
  displayUntil?: string | null;

  @ApiPropertyOptional({ enum: FUNDERS })
  @IsOptional()
  @IsIn(FUNDERS)
  fundedBy?: FundedBy;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class StockAdjustmentRequest {
  @ApiProperty({ example: 50, description: 'Units to add, or to remove when negative; not zero.' })
  @IsInt()
  delta!: number;
}

export class RedemptionRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  rewardId!: string;
}

export class VoucherUseRequest {
  @ApiProperty({ example: 'ABCD-EFGH-JKMN', description: 'Case, spaces and hyphens ignored.' })
  @IsString()
  @MaxLength(40)
  code!: string;
}

export class VouchersQuery extends PageQuery {
  @ApiPropertyOptional({ enum: VOUCHER_STATUSES })
  @IsOptional()
  @IsIn(VOUCHER_STATUSES)
  status?: VoucherStatus;
}

class DetailsResponse {
  @ApiProperty({ type: Number, nullable: true })
  hours!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  tickets!: number | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  storeId!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  percentOff!: number | null;
}

function detailsResponse(
  details: RewardDetails,
): Pick<DetailsResponse, 'hours' | 'tickets' | 'storeId' | 'percentOff'> {
  return {
    hours: details.type === 'PARKING' ? details.hours : null,
    tickets: details.type === 'CINEMA' ? details.tickets : null,
    storeId: details.type === 'STORE_DISCOUNT' ? details.storeId : null,
    percentOff: details.type === 'STORE_DISCOUNT' ? details.percentOff : null,
  };
}

export class RewardResponse extends DetailsResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: REWARD_TYPES })
  type!: RewardType;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty()
  pointsCost!: number;

  @ApiProperty()
  stock!: number;

  @ApiProperty({ type: String, nullable: true, description: 'From the local copy of the store.' })
  storeName!: string | null;

  @ApiProperty({ enum: FUNDERS })
  fundedBy!: FundedBy;

  @ApiProperty({ format: 'date-time' })
  displayFrom!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  displayUntil!: string | null;

  @ApiProperty()
  active!: boolean;
}

export function rewardResponse(item: CatalogItem): RewardResponse {
  const props = item.reward.toProps();
  return {
    id: props.id,
    type: props.details.type,
    title: props.title,
    description: props.description,
    pointsCost: props.pointsCost,
    stock: props.stock,
    ...detailsResponse(props.details),
    storeName: item.store?.name ?? null,
    fundedBy: props.fundedBy,
    displayFrom: props.displayFrom.toISOString(),
    displayUntil: props.displayUntil?.toISOString() ?? null,
    active: props.active,
  };
}

export class RewardPageResponse {
  @ApiProperty({ type: [RewardResponse] })
  items!: RewardResponse[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  pageSize!: number;

  @ApiProperty()
  total!: number;
}

export function rewardPageResponse(page: Page<CatalogItem>, query: PageQuery): RewardPageResponse {
  return {
    items: page.items.map(rewardResponse),
    page: query.page,
    pageSize: query.pageSize,
    total: page.total,
  };
}

export class RedemptionResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  rewardId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  pointsCost!: number;

  @ApiProperty({ enum: REDEMPTION_STATUSES })
  status!: string;

  @ApiProperty({ enum: FAILURE_REASONS, nullable: true })
  failureReason!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  voucherId!: string | null;

  @ApiProperty({ format: 'date-time' })
  requestedAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  settledAt!: string | null;
}

export function redemptionResponse(redemption: Redemption): RedemptionResponse {
  const props = redemption.toProps();
  return {
    id: props.id,
    rewardId: props.reward.rewardId,
    title: props.reward.title,
    pointsCost: props.reward.pointsCost,
    status: props.status,
    failureReason: props.failureReason,
    voucherId: props.voucherId,
    requestedAt: props.requestedAt.toISOString(),
    settledAt: props.settledAt?.toISOString() ?? null,
  };
}

export class VoucherResponse extends DetailsResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'ABCD-EFGH-JKMN' })
  code!: string;

  @ApiProperty({ enum: VOUCHER_STATUSES })
  status!: VoucherStatus;

  @ApiProperty({ format: 'uuid' })
  redemptionId!: string;

  @ApiProperty({ format: 'uuid' })
  rewardId!: string;

  @ApiProperty({ enum: REWARD_TYPES })
  type!: RewardType;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: FUNDERS })
  fundedBy!: FundedBy;

  @ApiProperty({ format: 'date-time' })
  issuedAt!: string;

  @ApiProperty({ format: 'date-time', description: 'Excluded: expired from this instant.' })
  expiresAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  usedAt!: string | null;
}

export function voucherResponse(voucher: Voucher, now: Date): VoucherResponse {
  const props = voucher.toProps();
  return {
    id: props.id,
    code: formatVoucherCode(props.code),
    status: voucher.statusAt(now),
    redemptionId: props.redemptionId,
    rewardId: props.reward.rewardId,
    type: props.reward.details.type,
    title: props.reward.title,
    ...detailsResponse(props.reward.details),
    fundedBy: props.reward.fundedBy,
    issuedAt: props.issuedAt.toISOString(),
    expiresAt: props.expiresAt.toISOString(),
    usedAt: props.usedAt?.toISOString() ?? null,
  };
}

export class VoucherPageResponse {
  @ApiProperty({ type: [VoucherResponse] })
  items!: VoucherResponse[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  pageSize!: number;

  @ApiProperty()
  total!: number;
}

export function dateOrNull(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value === null ? null : new Date(value);
}
