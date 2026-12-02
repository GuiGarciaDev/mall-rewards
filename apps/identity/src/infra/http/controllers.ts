import { Body, Controller, Get, Header, HttpCode, Inject, Post } from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Authenticated, type AuthenticatedUser, CurrentUser } from '@mall/auth';
import type { Clock } from '@mall/kernel';
import type { Logger } from '@mall/logger';
import type { JSONWebKeySet } from 'jose';
import { RefreshTokenReusedError } from '../../application/errors';
import type { TokenPair } from '../../application/session-tokens';
import {
  GetMe,
  Login,
  Logout,
  LogoutAll,
  RefreshUserSession,
  RegisterCustomer,
} from '../../application/use-cases';
import {
  LoginRequest,
  MeResponse,
  RefreshTokenRequest,
  RegisterCustomerRequest,
  RegisterCustomerResponse,
  TokenResponse,
} from './dtos';

export const CLOCK = Symbol('CLOCK');
export const LOGGER = Symbol('LOGGER');
export const JWKS = Symbol('JWKS');

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly registerCustomer: RegisterCustomer,
    private readonly login: Login,
    private readonly refreshSession: RefreshUserSession,
    private readonly logout: Logout,
    private readonly logoutAll: LogoutAll,
    private readonly getMe: GetMe,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Post('register')
  @ApiOperation({ summary: 'Registers a customer (FR-ID01, FR-ID02)' })
  @ApiCreatedResponse({ type: RegisterCustomerResponse })
  @ApiConflictResponse({ description: 'Email or CPF already registered.' })
  @ApiUnprocessableEntityResponse({ description: 'Invalid email, CPF, name or weak password.' })
  async register(@Body() body: RegisterCustomerRequest): Promise<RegisterCustomerResponse> {
    const result = await this.registerCustomer.execute(body);
    this.logger.info({ userId: result.id }, 'customer registered');
    return result;
  }

  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Exchanges credentials for a token pair (FR-ID03, FR-ID11)' })
  @ApiOkResponse({ type: TokenResponse })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials or locked account.' })
  async signIn(@Body() body: LoginRequest): Promise<TokenResponse> {
    return this.toResponse(await this.login.execute(body));
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotates the refresh token (FR-ID04, FR-ID05)' })
  @ApiOkResponse({ type: TokenResponse })
  @ApiUnauthorizedResponse({ description: 'Invalid, expired or reused refresh token.' })
  async refresh(@Body() body: RefreshTokenRequest): Promise<TokenResponse> {
    try {
      return this.toResponse(await this.refreshSession.execute(body));
    } catch (error) {
      if (error instanceof RefreshTokenReusedError) {
        this.logger.warn('refresh token reuse detected; session family revoked');
      }
      throw error;
    }
  }

  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ summary: 'Ends the session of the given refresh token (FR-ID06)' })
  @ApiNoContentResponse()
  async signOut(@Body() body: RefreshTokenRequest): Promise<void> {
    await this.logout.execute(body);
  }

  @Post('logout-all')
  @HttpCode(204)
  @Authenticated()
  @ApiOperation({ summary: 'Ends every session of the current user (FR-ID06)' })
  @ApiNoContentResponse()
  async signOutEverywhere(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.logoutAll.execute({ userId: user.id });
  }

  @Get('me')
  @Authenticated()
  @ApiOperation({ summary: 'Profile of the current user (FR-ID09)' })
  @ApiOkResponse({ type: MeResponse })
  async me(@CurrentUser() user: AuthenticatedUser): Promise<MeResponse> {
    const view = await this.getMe.execute({ userId: user.id });
    return { ...view, createdAt: view.createdAt.toISOString() };
  }

  private toResponse(pair: TokenPair): TokenResponse {
    const now = this.clock.now().getTime();
    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      tokenType: 'Bearer',
      // JWT expiries are whole seconds counted from the truncated issue time, so the time left is
      // up to a second short of the TTL; rounding up reports the lifetime the token was issued with.
      expiresIn: Math.ceil((pair.accessTokenExpiresAt.getTime() - now) / 1000),
      refreshExpiresIn: Math.ceil((pair.refreshTokenExpiresAt.getTime() - now) / 1000),
    };
  }
}

@ApiTags('keys')
@Controller('.well-known')
export class JwksController {
  constructor(@Inject(JWKS) private readonly jwks: JSONWebKeySet) {}

  @Get('jwks.json')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Public keys that verify the access tokens (FR-ID10)' })
  @ApiOkResponse({ description: 'JSON Web Key Set (RFC 7517).' })
  keys(): JSONWebKeySet {
    return this.jwks;
  }
}
