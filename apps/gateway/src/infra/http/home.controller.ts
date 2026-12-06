import { Controller, Get, Header, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { currentCorrelationId } from '@mall/logger';
import type { Request } from 'express';
import { ComposeHome, type Home } from '../../application/compose-home';
import { upstreamRequestHeaders } from './headers';
import { TrustedProxies } from './trusted-proxies';

const SECTION_SCHEMA = {
  type: 'object',
  required: ['available'],
  properties: {
    available: { type: 'boolean' },
    data: { description: "The service's answer for the section, only when available." },
  },
};

const SECTION_DESCRIPTION =
  '`available: false` when the service behind the section failed or did not answer in time.';

@ApiTags('bff')
@ApiBearerAuth()
@Controller('api/me')
export class HomeController {
  constructor(
    private readonly composeHome: ComposeHome,
    private readonly trustedProxies: TrustedProxies,
  ) {}

  @Get('home')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'The customer home: balance, last 5 purchases, featured rewards (FR-GW05, FR-GW06)',
    description: SECTION_DESCRIPTION,
  })
  @ApiOkResponse({
    description: 'Always 200 once authenticated; each section says whether it is available.',
    schema: {
      type: 'object',
      properties: {
        balance: SECTION_SCHEMA,
        recentPurchases: SECTION_SCHEMA,
        featuredRewards: SECTION_SCHEMA,
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'Missing, invalid, expired or revoked access token.' })
  @ApiForbiddenResponse({ description: 'Only customers have a home.' })
  @ApiTooManyRequestsResponse({ description: 'Rate limit reached: wait the Retry-After seconds.' })
  home(@Req() request: Request): Promise<Home> {
    const socketAddress = request.socket.remoteAddress;
    const clientIp = this.trustedProxies.clientIp(
      socketAddress,
      request.headers['x-forwarded-for'],
    );
    return this.composeHome.execute({
      method: request.method,
      path: request.path,
      clientIp,
      headers: upstreamRequestHeaders(request.headers, {
        correlationId: currentCorrelationId() ?? '',
        clientIp,
        host: request.headers.host,
        protocol: this.trustedProxies.protocol(
          socketAddress,
          request.headers['x-forwarded-proto'],
          request.protocol,
        ),
      }),
    });
  }
}
