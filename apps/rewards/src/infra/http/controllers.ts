import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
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
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Authenticated, type AuthenticatedUser, CurrentUser } from '@mall/auth';
import type { Logger } from '@mall/logger';
import { isUUID } from 'class-validator';
import type { Response } from 'express';
import QRCode from 'qrcode';
import {
  AdjustRewardStock,
  BrowseCatalog,
  ChangeReward,
  CreateReward,
  GetCatalogReward,
  GetReward,
  ListRewards,
} from '../../application/catalog';
import { GetRedemption, RequestRedemption } from '../../application/redemptions';
import { GetMyVoucher, ListMyVouchers, UseVoucher } from '../../application/vouchers';
import {
  CatalogQuery,
  catalogFilters,
  dateOrNull,
  RedemptionRequest,
  RedemptionResponse,
  redemptionResponse,
  RewardChangeRequest,
  RewardPageResponse,
  rewardPageResponse,
  RewardRequest,
  RewardResponse,
  rewardResponse,
  StockAdjustmentRequest,
  VoucherPageResponse,
  VoucherResponse,
  voucherResponse,
  VouchersQuery,
  VoucherUseRequest,
} from './dtos';

export const LOGGER = Symbol('LOGGER');

const CUSTOMER = 'CUSTOMER';
const ADMIN = 'ADMIN';

@ApiTags('catalog')
@Controller('rewards/catalog')
@Authenticated(CUSTOMER, ADMIN)
export class CatalogController {
  constructor(
    private readonly browse: BrowseCatalog,
    private readonly getReward: GetCatalogReward,
  ) {}

  @Get()
  @ApiOperation({ summary: 'The rewards redeemable now, cheapest first (FR-RW03)' })
  @ApiOkResponse({ type: RewardPageResponse })
  @ApiBadRequestResponse({ description: 'Invalid filter or page.' })
  async list(@Query() query: CatalogQuery): Promise<RewardPageResponse> {
    return rewardPageResponse(await this.browse.execute(catalogFilters(query)), query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One reward of the catalog (FR-RW03)' })
  @ApiOkResponse({ type: RewardResponse })
  @ApiNotFoundResponse({ description: 'Unknown, or not displayed now.' })
  async detail(@Param('id', new ParseUUIDPipe()) rewardId: string): Promise<RewardResponse> {
    return rewardResponse(await this.getReward.execute({ rewardId }));
  }
}

@ApiTags('redemptions')
@Controller('rewards/redemptions')
@Authenticated(CUSTOMER)
export class RedemptionsController {
  constructor(
    private readonly request: RequestRedemption,
    private readonly getRedemption: GetRedemption,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Redeems a reward: reserves a unit and asks the Wallet for the points (FR-RW05)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'A UUID per redemption.' })
  @ApiAcceptedResponse({ type: RedemptionResponse, description: 'Requested; follow it by id.' })
  @ApiOkResponse({ type: RedemptionResponse, description: 'Already requested with this key.' })
  @ApiBadRequestResponse({ description: 'No Idempotency-Key, or not a UUID.' })
  @ApiNotFoundResponse({ description: 'Unknown reward.' })
  @ApiConflictResponse({ description: 'Out of stock, key reused, or a request in progress.' })
  @ApiUnprocessableEntityResponse({ description: 'The reward is not available.' })
  async redeem(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: RedemptionRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RedemptionResponse> {
    if (idempotencyKey === undefined || !isUUID(idempotencyKey)) {
      throw new BadRequestException('The Idempotency-Key header must be a UUID.');
    }
    const result = await this.request.execute({
      customerId: user.id,
      rewardId: body.rewardId,
      idempotencyKey: idempotencyKey.toLowerCase(),
    });
    response.status(result.created ? HttpStatus.ACCEPTED : HttpStatus.OK);
    if (result.created) {
      this.logger.info(
        { redemptionId: result.redemption.id, rewardId: body.rewardId },
        'redemption requested',
      );
    }
    return redemptionResponse(result.redemption);
  }

  @Get(':id')
  @ApiOperation({ summary: 'A redemption of the current customer (FR-RW05–08)' })
  @ApiOkResponse({ type: RedemptionResponse })
  @ApiNotFoundResponse()
  async detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) redemptionId: string,
  ): Promise<RedemptionResponse> {
    return redemptionResponse(
      await this.getRedemption.execute({ customerId: user.id, redemptionId }),
    );
  }
}

@ApiTags('vouchers')
@Controller('rewards/vouchers')
@Authenticated(CUSTOMER)
export class VouchersController {
  constructor(
    private readonly listVouchers: ListMyVouchers,
    private readonly getVoucher: GetMyVoucher,
  ) {}

  @Get()
  @ApiOperation({ summary: 'The vouchers of the current customer, newest first (FR-RW10)' })
  @ApiOkResponse({ type: VoucherPageResponse })
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: VouchersQuery,
  ): Promise<VoucherPageResponse> {
    const { page, now } = await this.listVouchers.execute({
      customerId: user.id,
      status: query.status ?? null,
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
    });
    return {
      items: page.items.map((voucher) => voucherResponse(voucher, now)),
      page: query.page,
      pageSize: query.pageSize,
      total: page.total,
    };
  }

  @Get(':id')
  @ApiOperation({ summary: 'One voucher of the current customer (FR-RW10)' })
  @ApiOkResponse({ type: VoucherResponse })
  @ApiNotFoundResponse()
  async detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) voucherId: string,
  ): Promise<VoucherResponse> {
    const { voucher, now } = await this.getVoucher.execute({ customerId: user.id, voucherId });
    return voucherResponse(voucher, now);
  }

  @Get(':id/qr')
  @Header('Content-Type', 'image/svg+xml')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'The QR code of a voucher, as SVG (FR-RW06)' })
  @ApiProduces('image/svg+xml')
  @ApiOkResponse({ description: 'An SVG image encoding the voucher code.' })
  @ApiNotFoundResponse()
  async qr(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) voucherId: string,
  ): Promise<string> {
    const { voucher } = await this.getVoucher.execute({ customerId: user.id, voucherId });
    return QRCode.toString(voucher.code, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
  }
}

@ApiTags('admin: rewards')
@Controller('rewards/admin/rewards')
@Authenticated(ADMIN)
export class AdminRewardsController {
  constructor(
    private readonly createReward: CreateReward,
    private readonly changeReward: ChangeReward,
    private readonly adjustStock: AdjustRewardStock,
    private readonly getReward: GetReward,
    private readonly listRewards: ListRewards,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Adds a reward to the catalog (FR-RW01)' })
  @ApiCreatedResponse({ type: RewardResponse })
  @ApiUnprocessableEntityResponse({
    description: 'Fields of another type, values out of range, or an unknown store.',
  })
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RewardRequest,
  ): Promise<RewardResponse> {
    const item = await this.createReward.execute({
      title: body.title,
      description: body.description ?? '',
      details: {
        type: body.type,
        hours: body.hours,
        tickets: body.tickets,
        storeId: body.storeId,
        percentOff: body.percentOff,
      },
      pointsCost: body.pointsCost,
      stock: body.stock,
      displayFrom: new Date(body.displayFrom),
      displayUntil: dateOrNull(body.displayUntil) ?? null,
      fundedBy: body.fundedBy,
      createdBy: user.id,
    });
    this.logger.info({ rewardId: item.reward.id, type: item.reward.type }, 'reward created');
    return rewardResponse(item);
  }

  @Get()
  @ApiOperation({ summary: 'Every reward, displayed or not, cheapest first (FR-RW01)' })
  @ApiOkResponse({ type: RewardPageResponse })
  async list(@Query() query: CatalogQuery): Promise<RewardPageResponse> {
    return rewardPageResponse(await this.listRewards.execute(catalogFilters(query)), query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One reward (FR-RW01)' })
  @ApiOkResponse({ type: RewardResponse })
  @ApiNotFoundResponse()
  async detail(@Param('id', new ParseUUIDPipe()) rewardId: string): Promise<RewardResponse> {
    return rewardResponse(await this.getReward.execute({ rewardId }));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Changes a reward; its type and stock are not changed here (FR-RW01)' })
  @ApiOkResponse({ type: RewardResponse })
  @ApiNotFoundResponse()
  @ApiUnprocessableEntityResponse({ description: 'Fields of another type or out of range.' })
  async change(
    @Param('id', new ParseUUIDPipe()) rewardId: string,
    @Body() body: RewardChangeRequest,
  ): Promise<RewardResponse> {
    const details = {
      hours: body.hours,
      tickets: body.tickets,
      storeId: body.storeId,
      percentOff: body.percentOff,
    };
    const displayUntil = dateOrNull(body.displayUntil);
    return rewardResponse(
      await this.changeReward.execute({
        rewardId,
        changes: {
          ...(body.title === undefined ? {} : { title: body.title }),
          ...(body.description === undefined ? {} : { description: body.description }),
          ...(body.pointsCost === undefined ? {} : { pointsCost: body.pointsCost }),
          ...(body.displayFrom === undefined ? {} : { displayFrom: new Date(body.displayFrom) }),
          ...(displayUntil === undefined ? {} : { displayUntil }),
          ...(body.fundedBy === undefined ? {} : { fundedBy: body.fundedBy }),
          ...(body.active === undefined ? {} : { active: body.active }),
          ...(Object.values(details).some((value) => value !== undefined) ? { details } : {}),
        },
      }),
    );
  }

  @Post(':id/stock-adjustments')
  @HttpCode(200)
  @ApiOperation({ summary: 'Adds or removes units of stock (FR-RW01, NFR-RW03)' })
  @ApiOkResponse({ type: RewardResponse })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'The stock would go below zero or above the maximum.' })
  @ApiUnprocessableEntityResponse({ description: 'Zero, or not a whole number.' })
  async adjust(
    @Param('id', new ParseUUIDPipe()) rewardId: string,
    @Body() body: StockAdjustmentRequest,
  ): Promise<RewardResponse> {
    const item = await this.adjustStock.execute({ rewardId, delta: body.delta });
    this.logger.info({ rewardId, delta: body.delta, stock: item.reward.stock }, 'stock adjusted');
    return rewardResponse(item);
  }
}

@ApiTags('admin: vouchers')
@Controller('rewards/admin/vouchers')
@Authenticated(ADMIN)
export class AdminVouchersController {
  constructor(
    private readonly useVoucher: UseVoucher,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Post('validate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Validates a voucher at the counter, once (FR-RW09, FR-RW11)' })
  @ApiOkResponse({ type: VoucherResponse, description: 'Valid; now used.' })
  @ApiNotFoundResponse({ description: 'No voucher with this code.' })
  @ApiConflictResponse({ description: 'Already used.' })
  @ApiUnprocessableEntityResponse({ description: 'Expired.' })
  async validate(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoucherUseRequest,
  ): Promise<VoucherResponse> {
    const { voucher, now } = await this.useVoucher.execute({ code: body.code, actorId: user.id });
    this.logger.info({ voucherId: voucher.id }, 'voucher used');
    return voucherResponse(voucher, now);
  }
}
