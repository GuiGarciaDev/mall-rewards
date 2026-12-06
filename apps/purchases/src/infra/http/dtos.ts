import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { Page } from '../../application/ports';
import type { Purchase } from '../../domain/purchase';
import { PurchaseStatus } from '../../domain/purchase';
import { type Store, StoreCategory } from '../../domain/store';

export const MAX_PAGE_SIZE = 100;

export class PageQuery {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize = 20;
}

export class PurchasesQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PurchaseStatus })
  @IsOptional()
  @IsEnum(PurchaseStatus)
  status?: PurchaseStatus;
}

export class SubmitPurchaseRequest {
  @ApiProperty({
    description: 'The 44-digit access key, or the content of the QR code of the DANFE.',
    example: '35261211222333000181650010000001231123456783',
    maxLength: 1000,
  })
  @IsString()
  @MaxLength(1000)
  invoice!: string;
}

export class ReviewResponse {
  @ApiProperty({ format: 'uuid' })
  reviewerId!: string;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ format: 'date-time' })
  reviewedAt!: string;
}

export class PurchaseResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  customerId!: string;

  @ApiProperty({ example: '35261211222333000181650010000001231123456783' })
  invoiceKey!: string;

  @ApiProperty({ enum: PurchaseStatus })
  status!: PurchaseStatus;

  @ApiProperty({ type: String, nullable: true, example: 'SEFAZ_UNAVAILABLE' })
  statusReason!: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  storeId!: string | null;

  @ApiProperty({ type: Number, nullable: true, description: 'In cents.', example: 15990 })
  amountCents!: number | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  issuedAt!: string | null;

  @ApiProperty({ type: ReviewResponse, nullable: true })
  review!: ReviewResponse | null;

  @ApiProperty({ format: 'date-time' })
  submittedAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PurchasePageResponse {
  @ApiProperty({ type: PurchaseResponse, isArray: true })
  items!: PurchaseResponse[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  page!: number;

  @ApiProperty()
  pageSize!: number;
}

export class RegisterStoreRequest {
  @ApiProperty({ example: 'Demo Store', maxLength: 120 })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: '11.222.333/0001-81', description: 'With or without the mask.' })
  @IsString()
  @MaxLength(18)
  cnpj!: string;

  @ApiProperty({ enum: StoreCategory })
  @IsString()
  @MaxLength(40)
  category!: string;
}

export class UpdateStoreRequest {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: StoreCategory })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  category?: string;

  @ApiPropertyOptional({ description: 'False deactivates the store, true reactivates it.' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class StoreResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: '11222333000181' })
  cnpj!: string;

  @ApiProperty({ enum: StoreCategory })
  category!: StoreCategory;

  @ApiProperty()
  active!: boolean;

  @ApiProperty()
  revision!: number;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class StorePageResponse {
  @ApiProperty({ type: StoreResponse, isArray: true })
  items!: StoreResponse[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  page!: number;

  @ApiProperty()
  pageSize!: number;
}

export const REVIEW_DECISIONS = ['APPROVE', 'REJECT'] as const;

export class ReviewRequest {
  @ApiProperty({ enum: REVIEW_DECISIONS })
  @IsIn(REVIEW_DECISIONS)
  decision!: (typeof REVIEW_DECISIONS)[number];

  @ApiProperty({ maxLength: 500, example: 'Store confirmed with the mall office' })
  @IsString()
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    description: 'In cents, for an approval when SEFAZ reported no amount.',
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  amountCents?: number;
}

export class DeadLettersResponse {
  @ApiProperty({ description: 'Validation messages waiting in the DLQ.' })
  messages!: number;
}

export class ReprocessRequest {
  @ApiPropertyOptional({ minimum: 1, maximum: 1000, default: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;
}

export class ReprocessResponse {
  @ApiProperty({ description: 'Messages moved back to the validation queue.' })
  reprocessed!: number;
}

export function purchaseResponse(purchase: Purchase): PurchaseResponse {
  const props = purchase.toProps();
  return {
    id: props.id,
    customerId: props.customerId,
    invoiceKey: props.reference.key.value,
    status: props.status,
    statusReason: props.statusReason,
    storeId: props.storeId,
    amountCents: props.amount?.cents ?? null,
    issuedAt: props.issuedAt?.toISOString() ?? null,
    review:
      props.review === null
        ? null
        : {
            reviewerId: props.review.reviewerId,
            reason: props.review.reason,
            reviewedAt: props.review.reviewedAt.toISOString(),
          },
    submittedAt: props.submittedAt.toISOString(),
    updatedAt: props.updatedAt.toISOString(),
  };
}

export function storeResponse(store: Store): StoreResponse {
  return {
    id: store.id,
    name: store.name,
    cnpj: store.cnpj.value,
    category: store.category,
    active: store.active,
    revision: store.revision,
    createdAt: store.createdAt.toISOString(),
    updatedAt: store.updatedAt.toISOString(),
  };
}

export function pageResponse<T, R>(
  page: Page<T>,
  query: PageQuery,
  map: (item: T) => R,
): { items: R[]; total: number; page: number; pageSize: number } {
  return {
    items: page.items.map(map),
    total: page.total,
    page: query.page,
    pageSize: query.pageSize,
  };
}
