import { TrustedProxies } from './trusted-proxies';

const EDGE = '172.30.0.2';
const CLIENT = '203.0.113.9';

describe('TrustedProxies', () => {
  const proxies = () => new TrustedProxies(['172.30.0.0/24', '2001:db8:ed9e::/48']);

  describe('client address', () => {
    it('NFR-GW06: uses the socket address when no proxy is trusted, whatever the header says', () => {
      const none = new TrustedProxies([]);

      expect(none.clientIp(EDGE, '6.6.6.6')).toBe(EDGE);
    });

    it('NFR-GW06: ignores the header when the connection does not come from a trusted proxy', () => {
      expect(proxies().clientIp(CLIENT, '6.6.6.6')).toBe(CLIENT);
    });

    it('NFR-GW06: uses the socket address of a trusted proxy that sent no header', () => {
      expect(proxies().clientIp(EDGE, undefined)).toBe(EDGE);
      expect(proxies().clientIp(EDGE, '')).toBe(EDGE);
    });

    it('NFR-GW06: takes the address the trusted proxy appended, not the ones the client wrote', () => {
      expect(proxies().clientIp(EDGE, `6.6.6.6, 1.2.3.4, ${CLIENT}`)).toBe(CLIENT);
    });

    it('NFR-GW06: skips every trusted hop, reading from the right', () => {
      expect(proxies().clientIp(EDGE, `6.6.6.6, ${CLIENT}, 172.30.0.7, 172.30.0.8`)).toBe(CLIENT);
    });

    it('NFR-GW06: reads a header split over several lines as one list', () => {
      expect(proxies().clientIp(EDGE, ['6.6.6.6', `${CLIENT}, 172.30.0.7`])).toBe(CLIENT);
    });

    it('NFR-GW06: keeps the leftmost address when every hop is trusted', () => {
      expect(proxies().clientIp(EDGE, '172.30.0.5, 172.30.0.6')).toBe('172.30.0.5');
    });

    it('NFR-GW06: trusts the edge of the range and not one address past it', () => {
      expect(proxies().clientIp('172.30.0.255', CLIENT)).toBe(CLIENT);
      expect(proxies().clientIp('172.30.1.0', CLIENT)).toBe('172.30.1.0');
      expect(proxies().clientIp('172.29.255.255', CLIENT)).toBe('172.29.255.255');
    });

    it('NFR-GW06: matches IPv4-mapped IPv6 socket and header addresses as IPv4', () => {
      expect(proxies().clientIp(`::ffff:${EDGE}`, `::FFFF:${CLIENT}`)).toBe(CLIENT);
      expect(proxies().clientIp(`::ffff:${CLIENT}`, '6.6.6.6')).toBe(CLIENT);
    });

    it('NFR-GW06: only unwraps an address that is entirely an IPv4-mapped IPv6 address', () => {
      expect(proxies().clientIp(EDGE, `1::ffff:${CLIENT}`)).toBe(`1::ffff:${CLIENT}`);
      expect(proxies().clientIp(EDGE, `${CLIENT}, ::ffff:${CLIENT}x`)).toBe(EDGE);
    });

    it('NFR-GW06: trusts IPv6 proxies by prefix', () => {
      expect(proxies().clientIp('2001:db8:ed9e::1', '2001:db8:1::5')).toBe('2001:db8:1::5');
      expect(proxies().clientIp('2001:db8:1::1', '2001:db8:1::5')).toBe('2001:db8:1::1');
    });

    it('NFR-GW06: stops at a malformed entry and keeps the last trusted hop', () => {
      expect(proxies().clientIp(EDGE, `${CLIENT}, not-an-ip`)).toBe(EDGE);
      expect(proxies().clientIp(EDGE, `${CLIENT}, 172.30.0.7, ${CLIENT}:443`)).toBe(EDGE);
      expect(proxies().clientIp(EDGE, `${CLIENT}, , 172.30.0.7`)).toBe('172.30.0.7');
    });

    it('NFR-GW06: accepts single addresses as well as ranges', () => {
      const single = new TrustedProxies([EDGE]);

      expect(single.clientIp(EDGE, CLIENT)).toBe(CLIENT);
      expect(single.clientIp('172.30.0.3', CLIENT)).toBe('172.30.0.3');
    });

    it('NFR-GW06: reports an unknown client when the socket has no address', () => {
      expect(proxies().clientIp(undefined, CLIENT)).toBe('unknown');
    });
  });

  describe('protocol', () => {
    it('NFR-GW06: takes X-Forwarded-Proto from a trusted proxy', () => {
      expect(proxies().protocol(EDGE, 'https', 'http')).toBe('https');
      expect(proxies().protocol(EDGE, ['HTTPS'], 'http')).toBe('https');
      expect(proxies().protocol(EDGE, 'http', 'https')).toBe('http');
    });

    it('NFR-GW06: ignores X-Forwarded-Proto from anyone else, or with an unknown value', () => {
      expect(proxies().protocol(CLIENT, 'https', 'http')).toBe('http');
      expect(proxies().protocol(EDGE, 'gopher', 'http')).toBe('http');
      expect(proxies().protocol(EDGE, undefined, 'http')).toBe('http');
    });
  });
});
