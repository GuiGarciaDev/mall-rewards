import { All, Controller, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { currentCorrelationId } from '@mall/logger';
import type { Request, Response } from 'express';
import { ForwardRequest } from '../../application/forward-request';
import { clientResponseHeaders, upstreamRequestHeaders } from './headers';
import { ProxyOverhead } from './proxy-overhead';
import { TrustedProxies } from './trusted-proxies';

@ApiExcludeController()
@Controller()
export class ProxyController {
  constructor(
    private readonly forwardRequest: ForwardRequest,
    private readonly trustedProxies: TrustedProxies,
    private readonly overhead: ProxyOverhead,
  ) {}

  @All(['api/*path', '.well-known/jwks.json'])
  async forward(@Req() request: Request, @Res() response: Response): Promise<void> {
    const socketAddress = request.socket.remoteAddress;
    const clientIp = this.trustedProxies.clientIp(
      socketAddress,
      request.headers['x-forwarded-for'],
    );
    const queryStart = request.originalUrl.indexOf('?');

    const upstream = await this.forwardRequest.execute({
      method: request.method,
      path: request.path,
      query: queryStart === -1 ? '' : request.originalUrl.slice(queryStart),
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
      body: Buffer.isBuffer(request.body) ? request.body : undefined,
      clientIp,
    });

    response
      .status(upstream.status)
      .set(clientResponseHeaders(upstream.headers))
      .end(upstream.body);
    this.overhead.record(response, upstream.elapsedMs);
  }
}
