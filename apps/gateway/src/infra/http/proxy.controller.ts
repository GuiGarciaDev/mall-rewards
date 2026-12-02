import { All, Controller, Req, Res } from '@nestjs/common';
import { currentCorrelationId } from '@mall/logger';
import type { Request, Response } from 'express';
import { ForwardRequest } from '../../application/forward-request';
import { clientResponseHeaders, upstreamRequestHeaders } from './headers';

@Controller()
export class ProxyController {
  constructor(private readonly forwardRequest: ForwardRequest) {}

  @All(['api/*path', '.well-known/jwks.json'])
  async forward(@Req() request: Request, @Res() response: Response): Promise<void> {
    const clientIp = request.socket.remoteAddress ?? 'unknown';
    const queryStart = request.originalUrl.indexOf('?');

    const upstream = await this.forwardRequest.execute({
      method: request.method,
      path: request.path,
      query: queryStart === -1 ? '' : request.originalUrl.slice(queryStart),
      headers: upstreamRequestHeaders(request.headers, {
        correlationId: currentCorrelationId() ?? '',
        clientIp,
        host: request.headers.host,
        protocol: request.protocol,
      }),
      body: Buffer.isBuffer(request.body) ? request.body : undefined,
      clientIp,
    });

    response
      .status(upstream.status)
      .set(clientResponseHeaders(upstream.headers))
      .end(upstream.body);
  }
}
