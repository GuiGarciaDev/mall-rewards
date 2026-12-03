import { BlockList, isIP } from 'node:net';

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const PROTOCOLS = new Set(['http', 'https']);

/**
 * Who the client is when the gateway runs behind proxies. `X-Forwarded-For` is a list each proxy
 * appends to, so only its right end, written by proxies the gateway trusts, can be believed: the
 * client is the first address, reading from the right, that is not a trusted proxy.
 */
export class TrustedProxies {
  private readonly trusted = new BlockList();

  /** @param proxies addresses or CIDR ranges, IPv4 or IPv6, already validated */
  constructor(proxies: readonly string[]) {
    for (const proxy of proxies) {
      const [address = '', prefix] = proxy.split('/');
      const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
      if (prefix === undefined) {
        this.trusted.addAddress(address, family);
      } else {
        this.trusted.addSubnet(address, Number(prefix), family);
      }
    }
  }

  clientIp(socketAddress: string | undefined, forwardedFor: string | string[] | undefined): string {
    if (socketAddress === undefined) {
      return 'unknown';
    }
    let client = normalize(socketAddress);
    if (!this.isTrusted(client)) {
      return client;
    }
    const hops = headerValues(forwardedFor).reverse();
    for (const hop of hops) {
      const address = normalize(hop);
      // Nothing left of a malformed entry was written by a proxy that can be named, so the
      // last trusted hop is the best known client.
      if (isIP(address) === 0) {
        return client;
      }
      client = address;
      if (!this.isTrusted(address)) {
        return address;
      }
    }
    return client;
  }

  protocol(
    socketAddress: string | undefined,
    forwardedProto: string | string[] | undefined,
    connectionProtocol: string,
  ): string {
    if (socketAddress === undefined || !this.isTrusted(normalize(socketAddress))) {
      return connectionProtocol;
    }
    const claimed = headerValues(forwardedProto).at(-1)?.toLowerCase();
    return claimed !== undefined && PROTOCOLS.has(claimed) ? claimed : connectionProtocol;
  }

  private isTrusted(address: string): boolean {
    const family = isIP(address);
    return family !== 0 && this.trusted.check(address, family === 6 ? 'ipv6' : 'ipv4');
  }
}

function normalize(address: string): string {
  const trimmed = address.trim();
  return IPV4_MAPPED.exec(trimmed)?.[1] ?? trimmed;
}

function headerValues(header: string | string[] | undefined): string[] {
  if (header === undefined) {
    return [];
  }
  return (Array.isArray(header) ? header : [header]).join(',').split(',');
}
