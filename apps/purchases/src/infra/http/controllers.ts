import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Authenticated, type AuthenticatedUser, CurrentUser } from '@mall/auth';
import type { Logger } from '@mall/logger';
import type { Response } from 'express';
import { ReprocessValidationDeadLetters } from '../../application/operations';
import { ListReviewQueue, ResolveReview } from '../../application/review';
import { GetStore, ListStores, RegisterStore, UpdateStore } from '../../application/stores';
import {
  GetCustomerPurchase,
  ListCustomerPurchases,
  SubmitPurchase,
} from '../../application/submission';
import {
  DeadLettersResponse,
  PageQuery,
  pageResponse,
  PurchasePageResponse,
  PurchaseResponse,
  purchaseResponse,
  PurchasesQuery,
  RegisterStoreRequest,
  ReprocessRequest,
  ReprocessResponse,
  ReviewRequest,
  StorePageResponse,
  StoreResponse,
  storeResponse,
  SubmitPurchaseRequest,
  UpdateStoreRequest,
} from './dtos';

export const LOGGER = Symbol('LOGGER');

const CUSTOMER = 'CUSTOMER';
const ADMIN = 'ADMIN';
const DEFAULT_REPROCESS_LIMIT = 100;

@ApiTags('purchases')
@Controller('purchases')
@Authenticated(CUSTOMER)
@ApiForbiddenResponse({ description: 'Only customers have purchases.' })
export class PurchasesController {
  constructor(
    private readonly submitPurchase: SubmitPurchase,
    private readonly listPurchases: ListCustomerPurchases,
    private readonly getPurchase: GetCustomerPurchase,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Submits an invoice (FR-PU03, FR-PU11, FR-PU12)' })
  @ApiAcceptedResponse({ type: PurchaseResponse, description: 'New: validation pending.' })
  @ApiOkResponse({ type: PurchaseResponse, description: 'Already submitted by this customer.' })
  @ApiConflictResponse({ description: 'Already submitted by another customer.' })
  @ApiUnprocessableEntityResponse({ description: 'Invalid access key or QR code.' })
  @ApiTooManyRequestsResponse({ description: 'Daily limit reached: wait the Retry-After seconds.' })
  async submit(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SubmitPurchaseRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PurchaseResponse> {
    const result = await this.submitPurchase.execute({
      customerId: user.id,
      invoice: body.invoice,
    });
    response.status(result.created ? HttpStatus.ACCEPTED : HttpStatus.OK);
    if (result.created) {
      this.logger.info({ purchaseId: result.purchase.id }, 'purchase submitted');
    }
    return purchaseResponse(result.purchase);
  }

  @Get()
  @ApiOperation({ summary: 'Purchases of the current customer, newest first (FR-PU10)' })
  @ApiOkResponse({ type: PurchasePageResponse })
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PurchasesQuery,
  ): Promise<PurchasePageResponse> {
    const page = await this.listPurchases.execute({
      customerId: user.id,
      status: query.status ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
    return pageResponse(page, query, purchaseResponse);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One purchase of the current customer (FR-PU10)' })
  @ApiOkResponse({ type: PurchaseResponse })
  @ApiNotFoundResponse({ description: 'No such purchase of this customer.' })
  async detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) purchaseId: string,
  ): Promise<PurchaseResponse> {
    return purchaseResponse(await this.getPurchase.execute({ customerId: user.id, purchaseId }));
  }
}

@ApiTags('admin: stores')
@Controller('purchases/admin/stores')
@Authenticated(ADMIN)
@ApiForbiddenResponse({ description: 'Admins only.' })
export class StoresController {
  constructor(
    private readonly registerStore: RegisterStore,
    private readonly updateStore: UpdateStore,
    private readonly getStore: GetStore,
    private readonly listStores: ListStores,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Registers a store (FR-PU01, FR-PU02)' })
  @ApiCreatedResponse({ type: StoreResponse })
  @ApiConflictResponse({ description: 'CNPJ already registered.' })
  @ApiUnprocessableEntityResponse({ description: 'Invalid name, CNPJ or category.' })
  async register(@Body() body: RegisterStoreRequest): Promise<StoreResponse> {
    return storeResponse(await this.registerStore.execute(body));
  }

  @Get()
  @ApiOperation({ summary: 'Stores by name (FR-PU01)' })
  @ApiOkResponse({ type: StorePageResponse })
  async list(@Query() query: PageQuery): Promise<StorePageResponse> {
    return pageResponse(await this.listStores.execute(query), query, storeResponse);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One store (FR-PU01)' })
  @ApiOkResponse({ type: StoreResponse })
  @ApiNotFoundResponse()
  async detail(@Param('id', new ParseUUIDPipe()) storeId: string): Promise<StoreResponse> {
    return storeResponse(await this.getStore.execute({ storeId }));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edits, deactivates or reactivates a store (FR-PU01, FR-PU02)' })
  @ApiOkResponse({ type: StoreResponse })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Changed by someone else meanwhile.' })
  @ApiUnprocessableEntityResponse({ description: 'Invalid name or category.' })
  async update(
    @Param('id', new ParseUUIDPipe()) storeId: string,
    @Body() body: UpdateStoreRequest,
  ): Promise<StoreResponse> {
    return storeResponse(await this.updateStore.execute({ storeId, changes: body }));
  }
}

@ApiTags('admin: review')
@Controller('purchases/admin')
@Authenticated(ADMIN)
@ApiForbiddenResponse({ description: 'Admins only.' })
export class ReviewController {
  constructor(
    private readonly reviewQueue: ListReviewQueue,
    private readonly resolveReview: ResolveReview,
    private readonly deadLetters: ReprocessValidationDeadLetters,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Get('review-queue')
  @ApiOperation({ summary: 'Purchases in review, oldest first (FR-PU09)' })
  @ApiOkResponse({ type: PurchasePageResponse })
  async queue(@Query() query: PageQuery): Promise<PurchasePageResponse> {
    return pageResponse(await this.reviewQueue.execute(query), query, purchaseResponse);
  }

  @Post('purchases/:id/review')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approves or rejects a purchase in review (FR-PU09)' })
  @ApiOkResponse({ type: PurchaseResponse })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'The purchase is not in review.' })
  @ApiUnprocessableEntityResponse({
    description: 'No reason, or an approval without a registered store or an amount.',
  })
  async review(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) purchaseId: string,
    @Body() body: ReviewRequest,
  ): Promise<PurchaseResponse> {
    const purchase = await this.resolveReview.execute({
      purchaseId,
      reviewerId: user.id,
      approved: body.decision === 'APPROVE',
      reason: body.reason,
      amountCents: body.amountCents ?? null,
    });
    this.logger.info({ purchaseId, decision: body.decision }, 'purchase reviewed');
    return purchaseResponse(purchase);
  }

  @Get('validation-dlq')
  @ApiOperation({ summary: 'Validation messages given up on (FR-PU15)' })
  @ApiOkResponse({ type: DeadLettersResponse })
  @ApiServiceUnavailableResponse({ description: 'The broker is unavailable.' })
  async deadLetterCount(): Promise<DeadLettersResponse> {
    return { messages: await this.deadLetters.count() };
  }

  @Post('validation-dlq/reprocess')
  @HttpCode(200)
  @ApiOperation({ summary: 'Moves validation messages back from the DLQ (FR-PU15)' })
  @ApiOkResponse({ type: ReprocessResponse })
  @ApiServiceUnavailableResponse({ description: 'The broker is unavailable.' })
  async reprocess(@Body() body: ReprocessRequest): Promise<ReprocessResponse> {
    const reprocessed = await this.deadLetters.reprocess(body.limit ?? DEFAULT_REPROCESS_LIMIT);
    this.logger.info({ reprocessed }, 'validation dead letters reprocessed');
    return { reprocessed };
  }
}
