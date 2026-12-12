import type { Protocol, ProxyNode } from './types';

export class ParseError extends Error {}

export function b64decode(input: string): string {
  let s = input.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4 !== 0) s += '=';
  const bin = atob(s);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function looksLikeBase64(s: string): boolean {
  const t = s.trim().replace(/\s+/g, '');
  return t.length > 0 && /^[A-Za-z0-9+/_-]+=*$/.test(t);
}

export function toPort(v: unknown): number {
  const n = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new ParseError(`端口无效: ${String(v)}`);
  return n;
}

export function truthy(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  return ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());
}

export function splitList(v: unknown): string[] | undefined {
  if (v == null || v === '') return undefined;
  const arr = Array.isArray(v) ? v.map(String) : String(v).split(',');
  const out = arr.map((x) => x.trim()).filter(Boolean);
  return out.length ? out : undefined;
}

/** Remove `undefined` / empty-object fields recursively so generated JSON stays clean. */
export function clean<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clean) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined || v === null || v === '') continue;
      const c = clean(v);
      if (c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).length === 0) continue;
      out[k] = c;
    }
    return out as T;
  }
  return value;
}

export interface TlsSpec {
  enabled: boolean;
  sni?: string;
  insecure?: boolean;
  alpn?: string[];
  fingerprint?: string;
  realityPublicKey?: string;
  realityShortId?: string;
}

export function buildTls(spec: TlsSpec | undefined): Record<string, unknown> | undefined {
  if (!spec || !spec.enabled) return undefined;
  const reality = spec.realityPublicKey
    ? { enabled: true, public_key: spec.realityPublicKey, short_id: spec.realityShortId ?? '' }
    : undefined;
  // Reality requires uTLS on the client side.
  const fp = spec.fingerprint || (reality ? 'chrome' : undefined);
  return clean({
    enabled: true,
    server_name: spec.sni,
    insecure: spec.insecure || undefined,
    alpn: spec.alpn,
    utls: fp ? { enabled: true, fingerprint: fp } : undefined,
    reality,
  });
}

export interface TransportSpec {
  type?: string; // tcp | ws | grpc | http | h2 | httpupgrade | ...
  host?: string;
  path?: string;
  serviceName?: string;
  headerType?: string; // tcp + http obfs
}

export function buildTransport(spec: TransportSpec | undefined): Record<string, unknown> | undefined {
  if (!spec) return undefined;
  const type = (spec.type || 'tcp').toLowerCase();
  switch (type) {
    case 'tcp':
    case 'raw':
    case '':
      if (spec.headerType === 'http') {
        return clean({ type: 'http', host: splitList(spec.host), path: spec.path || '/' });
      }
      return undefined;
    case 'ws':
    case 'websocket': {
      let path = spec.path || '/';
      let early: Record<string, unknown> = {};
      const m = path.match(/[?&]ed=(\d+)/);
      if (m) {
        path = path.replace(/[?&]ed=\d+/, '') || '/';
        early = { max_early_data: parseInt(m[1], 10), early_data_header_name: 'Sec-WebSocket-Protocol' };
      }
      return clean({ type: 'ws', path, headers: spec.host ? { Host: spec.host } : undefined, ...early });
    }
    case 'grpc':
      return clean({ type: 'grpc', service_name: spec.serviceName || spec.path });
    case 'http':
    case 'h2':
      return clean({ type: 'http', host: splitList(spec.host), path: spec.path });
    case 'httpupgrade':
      return clean({ type: 'httpupgrade', host: spec.host, path: spec.path || '/' });
    default:
      throw new ParseError(`sing-box 不支持的传输方式: ${type}`);
  }
}

const UDP_CAPABLE: Record<Protocol, boolean> = {
  shadowsocks: true,
  vmess: true,
  vless: true,
  trojan: true,
  hysteria2: true,
  tuic: true,
  socks: true,
  http: false,
  anytls: true,
  wireguard: true,
};

export function makeNode(
  protocol: Protocol,
  name: string,
  server: string,
  port: number,
  config: Record<string, unknown>,
): ProxyNode {
  if (!server) throw new ParseError('缺少服务器地址');
  const host = server.replace(/^\[|\]$/g, '');
  const kind = protocol === 'wireguard' ? 'endpoint' : 'outbound';
  const base =
    kind === 'endpoint'
      ? { type: 'wireguard' }
      : { type: protocol, server: host, server_port: port };
  return {
    name: name.trim() || `${protocol}-${host}:${port}`,
    protocol,
    server: host,
    port,
    udp: UDP_CAPABLE[protocol],
    kind,
    config: clean({ ...base, ...config }),
  };
}
