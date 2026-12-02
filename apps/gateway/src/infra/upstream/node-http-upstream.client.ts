import http from 'node:http';
import https from 'node:https';
import { UpstreamTimeoutError, UpstreamUnreachableError } from '../../application/errors';
import type { UpstreamClient, UpstreamRequest, UpstreamResponse } from '../../application/ports';

export class NodeHttpUpstreamClient implements UpstreamClient {
  private readonly agents = new Map<string, http.Agent>();

  send(request: UpstreamRequest, timeoutMs: number): Promise<UpstreamResponse> {
    // Concatenated rather than resolved with new URL(path, base): a path starting with // would
    // otherwise replace the upstream host.
    const url = new URL(`${request.baseUrl}${request.pathAndQuery}`);
    const transport = url.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      const settle = (outcome: () => void) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          outcome();
        }
      };
      const fail = (error: Error) => {
        settle(() => {
          reject(
            timedOut
              ? new UpstreamTimeoutError(request.service)
              : new UpstreamUnreachableError(request.service, { cause: error }),
          );
        });
      };

      const outgoing = transport.request(
        url,
        {
          method: request.method,
          headers: request.headers as http.OutgoingHttpHeaders,
          agent: this.agentFor(url),
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
          incoming.on('error', fail);
          incoming.on('end', () => {
            settle(() => {
              resolve({
                status: incoming.statusCode ?? 502,
                headers: incoming.headers,
                body: Buffer.concat(chunks),
              });
            });
          });
        },
      );

      // Covers the whole exchange, body included: a response that starts in time but stalls
      // still ends in a timeout.
      const timer = setTimeout(() => {
        timedOut = true;
        outgoing.destroy(new Error(`no complete response within ${String(timeoutMs)}ms`));
      }, timeoutMs);

      outgoing.on('error', fail);
      outgoing.end(request.body);
    });
  }

  close(): void {
    for (const agent of this.agents.values()) {
      agent.destroy();
    }
    this.agents.clear();
  }

  private agentFor(url: URL): http.Agent {
    let agent = this.agents.get(url.origin);
    if (agent === undefined) {
      agent =
        url.protocol === 'https:'
          ? new https.Agent({ keepAlive: true })
          : new http.Agent({ keepAlive: true });
      this.agents.set(url.origin, agent);
    }
    return agent;
  }
}
