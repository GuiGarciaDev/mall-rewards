import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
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
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Authenticated, type AuthenticatedUser, CurrentUser } from '@mall/auth';
import type { Logger } from '@mall/logger';
import { isUUID } from 'class-validator';
import type { Response } from 'express';
import { AdjustBalance } from '../../application/ledger-operations';
import { GetBalance, GetStatement, GetWallet } from '../../application/queries';
import {
  ChangeEarningRule,
  CreateEarningRule,
  DeleteEarningRule,
  GetEarningRule,
  ListEarningRules,
} from '../../application/rules';
import {
  AdjustmentRequest,
  BalanceResponse,
  balanceResponse,
  dateOf,
  EntryResponse,
  entryResponse,
  RuleChangeRequest,
  RuleRequest,
  RuleResponse,
  ruleResponse,
  RulesQuery,
  StatementQuery,
  StatementResponse,
  statementResponse,
} from './dtos';

export const LOGGER = Symbol('LOGGER');

const CUSTOMER = 'CUSTOMER';
const ADMIN = 'ADMIN';

function statementInput(customerId: string, query: StatementQuery, walletMustExist: boolean) {
  return {
    customerId,
    walletMustExist,
    cursor: query.cursor ?? null,
    types: query.type ?? [],
    from: dateOf(query.from),
    to: dateOf(query.to),
    limit: query.limit,
  };
}

@ApiTags('wallet')
@Controller('wallet/me')
@Authenticated(CUSTOMER)
@ApiForbiddenResponse({ description: 'Only customers have a wallet.' })
export class WalletController {
  constructor(
    private readonly getBalance: GetBalance,
    private readonly getStatement: GetStatement,
  ) {}

  @Get()
  @ApiOperation({ summary: 'The balance of the current customer (FR-WA08, NFR-WA04)' })
  @ApiOkResponse({ type: BalanceResponse })
  async balance(@CurrentUser() user: AuthenticatedUser): Promise<BalanceResponse> {
    return balanceResponse(await this.getBalance.execute({ customerId: user.id }));
  }

  @Get('statement')
  @ApiOperation({ summary: 'The statement of the current customer, newest first (FR-WA08)' })
  @ApiOkResponse({ type: StatementResponse })
  @ApiBadRequestResponse({ description: 'Invalid filter or cursor.' })
  async statement(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: StatementQuery,
  ): Promise<StatementResponse> {
    return statementResponse(
      await this.getStatement.execute(statementInput(user.id, query, false)),
    );
  }
}

@ApiTags('admin: wallets')
@Controller('wallet/admin/wallets')
@Authenticated(ADMIN)
@ApiForbiddenResponse({ description: 'Admins only.' })
export class AdminWalletsController {
  constructor(
    private readonly getWallet: GetWallet,
    private readonly getStatement: GetStatement,
    private readonly adjustBalance: AdjustBalance,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Get(':customerId')
  @ApiOperation({ summary: 'Any wallet, read from the database (FR-WA09)' })
  @ApiOkResponse({ type: BalanceResponse })
  @ApiNotFoundResponse()
  async wallet(
    @Param('customerId', new ParseUUIDPipe()) customerId: string,
  ): Promise<BalanceResponse> {
    return balanceResponse(await this.getWallet.execute({ customerId }));
  }

  @Get(':customerId/statement')
  @ApiOperation({ summary: 'The statement of any wallet (FR-WA08, FR-WA09)' })
  @ApiOkResponse({ type: StatementResponse })
  @ApiNotFoundResponse()
  async statement(
    @Param('customerId', new ParseUUIDPipe()) customerId: string,
    @Query() query: StatementQuery,
  ): Promise<StatementResponse> {
    return statementResponse(
      await this.getStatement.execute(statementInput(customerId, query, true)),
    );
  }

  @Post(':customerId/adjustments')
  @ApiOperation({ summary: 'A manual adjustment with a reason, once per key (FR-WA09)' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'A UUID per adjustment.' })
  @ApiCreatedResponse({ type: EntryResponse, description: 'Made.' })
  @ApiOkResponse({ type: EntryResponse, description: 'Already made with this key.' })
  @ApiBadRequestResponse({ description: 'No Idempotency-Key, or not a UUID.' })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'The key was used for a different adjustment.' })
  @ApiUnprocessableEntityResponse({ description: 'Zero points, no reason, or a negative balance.' })
  async adjust(
    @CurrentUser() user: AuthenticatedUser,
    @Param('customerId', new ParseUUIDPipe()) customerId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: AdjustmentRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<EntryResponse> {
    if (idempotencyKey === undefined || !isUUID(idempotencyKey)) {
      throw new BadRequestException('The Idempotency-Key header must be a UUID.');
    }
    const result = await this.adjustBalance.execute({
      customerId,
      points: body.points,
      reason: body.reason,
      actorId: user.id,
      idempotencyKey: idempotencyKey.toLowerCase(),
    });
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    if (result.created) {
      this.logger.info(
        { customerId, entryId: result.entry.id, points: result.entry.points },
        'wallet adjusted',
      );
    }
    return entryResponse(result.entry);
  }
}

@ApiTags('admin: earning rules')
@Controller('wallet/admin/earning-rules')
@Authenticated(ADMIN)
@ApiForbiddenResponse({ description: 'Admins only.' })
export class EarningRulesController {
  constructor(
    private readonly createRule: CreateEarningRule,
    private readonly changeRule: ChangeEarningRule,
    private readonly deleteRule: DeleteEarningRule,
    private readonly listRules: ListEarningRules,
    private readonly getRule: GetEarningRule,
  ) {}

  @Post()
  @ApiOperation({ summary: 'A multiplier for a category over a period (FR-WA03)' })
  @ApiCreatedResponse({ type: RuleResponse })
  @ApiConflictResponse({ description: 'Overlaps another rule of the category.' })
  @ApiUnprocessableEntityResponse({ description: 'Invalid multiplier or period.' })
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RuleRequest,
  ): Promise<RuleResponse> {
    const rule = await this.createRule.execute({
      category: body.category,
      multiplierHundredths: body.multiplierHundredths,
      validFrom: new Date(body.validFrom),
      validUntil:
        body.validUntil === undefined || body.validUntil === null
          ? null
          : new Date(body.validUntil),
      createdBy: user.id,
    });
    return ruleResponse(rule);
  }

  @Get()
  @ApiOperation({ summary: 'The rules, by category then start (FR-WA03)' })
  @ApiOkResponse({ type: [RuleResponse] })
  async list(@Query() query: RulesQuery): Promise<RuleResponse[]> {
    return (await this.listRules.execute({ category: query.category ?? null })).map(ruleResponse);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One rule (FR-WA03)' })
  @ApiOkResponse({ type: RuleResponse })
  @ApiNotFoundResponse()
  async detail(@Param('id', new ParseUUIDPipe()) ruleId: string): Promise<RuleResponse> {
    return ruleResponse(await this.getRule.execute({ ruleId }));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Changes a rule within what it may still change (FR-WA03)' })
  @ApiOkResponse({ type: RuleResponse })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Started or ended, or overlapping another rule.' })
  @ApiUnprocessableEntityResponse({ description: 'Invalid multiplier or period.' })
  async change(
    @Param('id', new ParseUUIDPipe()) ruleId: string,
    @Body() body: RuleChangeRequest,
  ): Promise<RuleResponse> {
    const rule = await this.changeRule.execute({
      ruleId,
      changes: {
        ...(body.multiplierHundredths === undefined
          ? {}
          : { multiplierHundredths: body.multiplierHundredths }),
        ...(body.validFrom === undefined ? {} : { validFrom: new Date(body.validFrom) }),
        ...(body.validUntil === undefined
          ? {}
          : { validUntil: body.validUntil === null ? null : new Date(body.validUntil) }),
      },
    });
    return ruleResponse(rule);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Deletes a rule that has not started (FR-WA03)' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'The rule has started; end it instead.' })
  async remove(@Param('id', new ParseUUIDPipe()) ruleId: string): Promise<void> {
    await this.deleteRule.execute({ ruleId });
  }
}
