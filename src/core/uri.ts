import {
  ParseError,
  b64decode,
  buildTls,
  buildTransport,
  clean,
  looksLikeBase64,
  makeNode,
  splitList,
  toPort,
  truthy,
} from './builders';
import type { ProxyNode } from './types';

function decodeName(hash: string): string {
  const raw = hash.replace(/^#/, '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function dec(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Parse `scheme://...` using WHATWG URL; non-special schemes keep host/port/userinfo. */
function parseUrl(uri: string): URL {
  try {
    return new URL(uri);
  } catch {
    throw new ParseError('链接格式错误');
  }
}

function hostOf(u: URL): string {
  return u.hostname.replace(/^\[|\]$/g, '');
}

function q(u: URL, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = u.searchParams.get(k);
    if (v != null && v !== '') return v;
  }
  return undefined;
}

// ---------------------------------------------------------------- shadowsocks

function parsePlugin(plugin: string | undefined) {
  if (!plugin) return {};
  const [name, ...opts] = plugin.split(';');
  const map: Record<string, string> = {
    'obfs-local': 'obfs-local',
    'simple-obfs': 'obfs-local',
    obfs: 'obfs-local',
    'v2ray-plugin': 'v2ray-plugin',
  };
  const p = map[name];
  if (!p) throw new ParseError(`不支持的 SS 插件: ${name}`);
  return { plugin: p, plugin_opts: opts.join(';') };
}

function parseSS(uri: string): ProxyNode {
  const hashIdx = uri.indexOf('#');
  const name = hashIdx >= 0 ? decodeName(uri.slice(hashIdx)) : '';
  let body = (hashIdx >= 0 ? uri.slice(0, hashIdx) : uri).slice('ss://'.length);

  // Legacy: ss://base64(method:password@host:port)
  const qIdx = body.indexOf('?');
  const query = qIdx >= 0 ? body.slice(qIdx + 1) : '';
  body = qIdx >= 0 ? body.slice(0, qIdx) : body;
  body = body.replace(/\/$/, '');
  if (!body.includes('@') && looksLikeBase64(body)) body = b64decode(body);

  const at = body.lastIndexOf('@');
  if (at < 0) throw new ParseError('SS 链接缺少 @');
  let userinfo = dec(body.slice(0, at));
  const hostport = body.slice(at + 1);
  if (!userinfo.includes(':') && looksLikeBase64(userinfo)) userinfo = b64decode(userinfo);
  const ci = userinfo.indexOf(':');
  if (ci < 0) throw new ParseError('SS 链接缺少加密方式或密码');
  const method = userinfo.slice(0, ci);
  const password = userinfo.slice(ci + 1);

  const hp = hostport.match(/^\[?([^\]]+?)\]?:(\d+)$/);
  if (!hp) throw new ParseError('SS 链接地址格式错误');
  const params = new URLSearchParams(query);
  return makeNode('shadowsocks', name, hp[1], toPort(hp[2]), {
    method,
    password,
    ...parsePlugin(params.get('plugin') ?? undefined),
  });
}

// ---------------------------------------------------------------- Shadowrocket base64 vmess/vless
// Shadowrocket exports `vless://` and `vmess://` as:
//   scheme://<base64([cipher:]uuid@host:port)>?remarks=...&obfs=websocket&path=/ws&obfsParam=host&tls=1&peer=sni&xtls=2&pbk=...&sid=...
function tryParseShadowrocketV2(scheme: 'vless' | 'vmess', uri: string): ProxyNode | null {
  const withoutScheme = uri.slice(`${scheme}://`.length);
  const hashIdx = withoutScheme.indexOf('#');
  const hash = hashIdx >= 0 ? withoutScheme.slice(hashIdx) : '';
  const beforeHash = hashIdx >= 0 ? withoutScheme.slice(0, hashIdx) : withoutScheme;
  const qIdx = beforeHash.indexOf('?');
  const rawAuth = (qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash).replace(/\/$/, '');
  const query = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '';

  if (!rawAuth || rawAuth.includes('@') || !looksLikeBase64(rawAuth)) return null;
  let decoded: string;
  try {
    decoded = b64decode(rawAuth).trim();
  } catch {
    return null;
  }
  // If `decoded` is JSON, let standard v2rayN `vmess://base64(json)` handle it.
  if (decoded.startsWith('{')) return null;

  const at = decoded.lastIndexOf('@');
  if (at < 0) return null;
  const userPart = decoded.slice(0, at);
  const hostPort = decoded.slice(at + 1);
  const hp = hostPort.match(/^\[?([^\]]+?)\]?:(\d+)$/);
  if (!hp) return null;

  const colon = userPart.indexOf(':');
  const rawCipher = colon >= 0 ? userPart.slice(0, colon) : 'auto';
  const uuid = dec(colon >= 0 ? userPart.slice(colon + 1) : userPart);
  if (!uuid) return null;

  const params = new URLSearchParams(query);
  const gp = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = params.get(k);
      if (v != null && v !== '') return v;
    }
    return undefined;
  };

  const name = gp('remarks', 'remark') ? dec(gp('remarks', 'remark')!) : hash ? decodeName(hash) : '';
  const rawObfs = (gp('obfs', 'type', 'network') ?? 'tcp').toLowerCase();
  const netType =
    rawObfs === 'websocket' || rawObfs === 'ws'
      ? 'ws'
      : rawObfs === 'h2'
        ? 'http'
        : rawObfs === 'grpc'
          ? 'grpc'
          : 'tcp';
  const hostHeader = gp('obfsParam', 'obfs-host', 'host');
  const path = gp('path');
  const pbk = gp('pbk', 'publicKey');
  const sid = gp('sid', 'shortId');
  const xtls = gp('xtls');
  const secParam = (gp('security') ?? '').toLowerCase();
  const tlsEnabled =
    truthy(gp('tls')) || !!xtls || !!pbk || ['tls', 'xtls', 'reality'].includes(secParam);

  const tls = buildTls({
    enabled: tlsEnabled,
    sni: gp('peer', 'sni', 'servername') || hostHeader,
    insecure: truthy(gp('allowInsecure', 'insecure', 'skip-cert-verify')),
    alpn: splitList(gp('alpn')),
    fingerprint: gp('fp', 'fingerprint'),
    realityPublicKey: pbk,
    realityShortId: sid,
  });
  const transport = buildTransport({
    type: netType,
    host: hostHeader,
    path,
    serviceName: gp('serviceName', 'service_name') ?? path,
    headerType: rawObfs === 'http' ? 'http' : gp('headerType'),
  });

  if (scheme === 'vless') {
    const rawFlow = gp('flow') ?? (xtls === '2' ? 'xtls-rprx-vision' : undefined);
    return makeNode('vless', name, hp[1], toPort(hp[2]), {
      uuid,
      flow: rawFlow && rawFlow !== 'none' ? rawFlow.replace(/-udp443$/, '') : undefined,
      tls,
      transport,
      packet_encoding: gp('packetEncoding') ?? 'xudp',
    });
  }

  const normCipher =
    rawCipher.toLowerCase() === 'chacha20-ietf-poly1305'
      ? 'chacha20-poly1305'
      : rawCipher || 'auto';
  const allowedVmessCiphers = new Set(['auto', 'none', 'zero', 'aes-128-gcm', 'chacha20-poly1305']);
  return makeNode('vmess', name, hp[1], toPort(hp[2]), {
    uuid,
    security: allowedVmessCiphers.has(normCipher) ? normCipher : 'auto',
    alter_id: parseInt(gp('aid', 'alterId') ?? '0', 10) || 0,
    tls,
    transport,
    packet_encoding: 'xudp',
  });
}

// ---------------------------------------------------------------- vmess

function parseVmess(uri: string): ProxyNode {
  const sr = tryParseShadowrocketV2('vmess', uri);
  if (sr) return sr;
  const body = uri.slice('vmess://'.length).split('#')[0];
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(b64decode(body));
  } catch {
    // Some clients emit vless-style vmess URLs.
    const u = parseUrl(uri);
    return makeNode('vmess', decodeName(u.hash), hostOf(u), toPort(u.port), {
      uuid: dec(u.username),
      security: q(u, 'encryption', 'scy') ?? 'auto',
      alter_id: parseInt(q(u, 'aid', 'alterId') ?? '0', 10),
      tls: buildTls(tlsFromQuery(u)),
      transport: buildTransport(transportFromQuery(u)),
    });
  }
  const tlsOn = ['tls', 'reality'].includes(String(j.tls ?? '').toLowerCase());
  return makeNode('vmess', String(j.ps ?? ''), String(j.add ?? ''), toPort(j.port), {
    uuid: String(j.id ?? ''),
    security: String(j.scy || 'auto'),
    alter_id: parseInt(String(j.aid ?? '0'), 10) || 0,
    tls: buildTls({
      enabled: tlsOn,
      sni: (j.sni as string) || (j.host as string) || undefined,
      alpn: splitList(j.alpn),
      fingerprint: (j.fp as string) || undefined,
      insecure: truthy(j.allowInsecure ?? j.skip_cert_verify),
      realityPublicKey: (j.pbk as string) || undefined,
      realityShortId: (j.sid as string) || undefined,
    }),
    transport: buildTransport({
      type: String(j.net ?? 'tcp'),
      host: (j.host as string) || undefined,
      path: (j.path as string) || undefined,
      serviceName: (j.path as string) || undefined,
      headerType: (j.type as string) || undefined,
    }),
    packet_encoding: 'xudp',
  });
}

// ---------------------------------------------------------------- vless / trojan shared

function tlsFromQuery(u: URL, defaultOn = false) {
  const security = (q(u, 'security') ?? (defaultOn ? 'tls' : 'none')).toLowerCase();
  const reality = security === 'reality';
  return {
    enabled: security === 'tls' || security === 'xtls' || reality,
    sni: q(u, 'sni', 'peer', 'servername'),
    insecure: truthy(q(u, 'allowInsecure', 'insecure', 'skip-cert-verify')),
    alpn: splitList(q(u, 'alpn')),
    fingerprint: q(u, 'fp', 'fingerprint'),
    realityPublicKey: reality ? q(u, 'pbk', 'publicKey') : undefined,
    realityShortId: reality ? q(u, 'sid', 'shortId') : undefined,
  };
}

function transportFromQuery(u: URL) {
  return {
    type: q(u, 'type', 'network') ?? 'tcp',
    host: q(u, 'host'),
    path: q(u, 'path'),
    serviceName: q(u, 'serviceName', 'service_name'),
    headerType: q(u, 'headerType'),
  };
}

function parseVless(uri: string): ProxyNode {
  const sr = tryParseShadowrocketV2('vless', uri);
  if (sr) return sr;
  const u = parseUrl(uri);
  const flow = q(u, 'flow');
  return makeNode('vless', decodeName(u.hash), hostOf(u), toPort(u.port), {
    uuid: dec(u.username),
    flow: flow && flow !== 'none' ? flow.replace(/-udp443$/, '') : undefined,
    tls: buildTls(tlsFromQuery(u)),
    transport: buildTransport(transportFromQuery(u)),
    packet_encoding: q(u, 'packetEncoding') ?? 'xudp',
  });
}

function parseTrojan(uri: string): ProxyNode {
  const u = parseUrl(uri);
  const tls = tlsFromQuery(u, true);
  if ((q(u, 'security') ?? '').toLowerCase() === 'none') tls.enabled = false;
  return makeNode('trojan', decodeName(u.hash), hostOf(u), toPort(u.port || '443'), {
    password: dec(u.username),
    tls: buildTls(tls),
    transport: buildTransport(transportFromQuery(u)),
  });
}

// ---------------------------------------------------------------- hysteria2 / tuic

function parseHysteria2(uri: string): ProxyNode {
  const u = parseUrl(uri.replace(/^hy2:\/\//, 'hysteria2://'));
  const auth = u.password ? `${dec(u.username)}:${dec(u.password)}` : dec(u.username);
  const mport = q(u, 'mport', 'ports');
  const obfs = q(u, 'obfs');
  return makeNode('hysteria2', decodeName(u.hash), hostOf(u), toPort(u.port || '443'), {
    server_ports: mport ? splitList(mport)!.map((r) => r.replace('-', ':')) : undefined,
    password: auth,
    obfs: obfs && obfs !== 'none' ? { type: obfs, password: q(u, 'obfs-password', 'obfsParam') } : undefined,
    tls: buildTls({
      enabled: true,
      sni: q(u, 'sni', 'peer'),
      insecure: truthy(q(u, 'insecure', 'allowInsecure')),
      alpn: splitList(q(u, 'alpn')),
    }),
  });
}

function parseTuic(uri: string): ProxyNode {
  const u = parseUrl(uri);
  return makeNode('tuic', decodeName(u.hash), hostOf(u), toPort(u.port), {
    uuid: dec(u.username),
    password: dec(u.password),
    congestion_control: q(u, 'congestion_control', 'congestion-control') ?? 'bbr',
    udp_relay_mode: q(u, 'udp_relay_mode', 'udp-relay-mode'),
    tls: buildTls({
      enabled: true,
      sni: q(u, 'sni'),
      insecure: truthy(q(u, 'allow_insecure', 'insecure', 'allowInsecure')),
      alpn: splitList(q(u, 'alpn')) ?? ['h3'],
    }),
  });
}

// ---------------------------------------------------------------- socks / http / anytls

function userPass(u: URL): { username?: string; password?: string } {
  let user = dec(u.username);
  let pass = dec(u.password);
  // v2rayN style: socks://base64(user:pass)@host:port
  if (user && !pass && looksLikeBase64(user)) {
    try {
      const d = b64decode(user);
      if (d.includes(':')) [user, pass] = [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1)];
    } catch {
      /* keep raw */
    }
  }
  return { username: user || undefined, password: pass || undefined };
}

function parseSocks(uri: string): ProxyNode {
  const u = parseUrl(uri.replace(/^socks5?h?:\/\//, 'socks://'));
  return makeNode('socks', decodeName(u.hash), hostOf(u), toPort(u.port || '1080'), {
    version: '5',
    ...userPass(u),
  });
}

const ALLOWED_HTTP_PROXY_PARAMS = new Set([
  'sni',
  'peer',
  'servername',
  'insecure',
  'allowinsecure',
  'skip-cert-verify',
]);

/**
 * True only for genuine HTTP(S) CONNECT proxy URIs like `http://1.2.3.4:3128` or
 * `https://user:pass@proxy.example.com:8443`. Subscription links and ordinary webpages
 * (with non-root paths like `/api/v1/client/subscribe`, query tokens like `?token=...`,
 * or bare `https://host` without port/auth) return false.
 */
export function isLikelyHttpProxyUri(uri: string): boolean {
  const s = uri.trim();
  if (!/^https?:\/\/\S+$/i.test(s)) return false;
  let u: URL;
  try {
    u = new URL(s.replace(/^https?:\/\//i, 'proxy://'));
  } catch {
    return false;
  }
  if (!u.hostname) return false;
  if (u.pathname && u.pathname !== '/') return false;
  for (const k of u.searchParams.keys()) {
    if (!ALLOWED_HTTP_PROXY_PARAMS.has(k.toLowerCase())) return false;
  }
  if (!u.port && !u.username && !u.password) return false;
  return true;
}

export function isSubscriptionOrWebUrl(line: string): boolean {
  const s = line.trim();
  return /^https?:\/\/\S+$/i.test(s) && !isLikelyHttpProxyUri(s);
}

function parseHttp(uri: string): ProxyNode {
  if (!isLikelyHttpProxyUri(uri)) {
    throw new ParseError('检测到订阅或网页链接，不是 HTTP 代理节点（HTTP 代理格式为 http(s)://[用户:密码@]主机:端口）');
  }
  const secure = /^https:\/\//i.test(uri);
  // `new URL` treats http(s) as special and drops default ports; parse via a neutral scheme.
  const u = parseUrl(uri.replace(/^https?:\/\//i, 'proxy://'));
  return makeNode('http', decodeName(u.hash), hostOf(u), toPort(u.port || (secure ? '443' : '80')), {
    ...userPass(u),
    tls: buildTls({
      enabled: secure,
      sni: q(u, 'sni', 'peer', 'servername'),
      insecure: truthy(q(u, 'insecure', 'allowInsecure', 'skip-cert-verify')),
    }),
  });
}

function parseAnyTLS(uri: string): ProxyNode {
  const u = parseUrl(uri);
  return makeNode('anytls', decodeName(u.hash), hostOf(u), toPort(u.port || '443'), {
    password: dec(u.username),
    tls: buildTls({
      enabled: true,
      sni: q(u, 'sni', 'peer'),
      insecure: truthy(q(u, 'insecure', 'allowInsecure')),
      fingerprint: q(u, 'fp'),
      alpn: splitList(q(u, 'alpn')),
    }),
  });
}

// ---------------------------------------------------------------- wireguard

function parseWireGuard(uri: string): ProxyNode {
  const u = parseUrl(uri.replace(/^wg:\/\//, 'wireguard://'));
  const reserved = splitList(q(u, 'reserved'))?.map((x) => parseInt(x, 10));
  return makeNode('wireguard', decodeName(u.hash), hostOf(u), toPort(u.port), {
    address: splitList(q(u, 'address', 'ip')) ?? ['172.16.0.2/32'],
    private_key: dec(u.username),
    mtu: q(u, 'mtu') ? parseInt(q(u, 'mtu')!, 10) : undefined,
    peers: [
      clean({
        address: hostOf(u),
        port: toPort(u.port),
        public_key: q(u, 'publickey', 'public_key', 'peer_public_key'),
        pre_shared_key: q(u, 'presharedkey', 'pre_shared_key', 'psk'),
        allowed_ips: ['0.0.0.0/0', '::/0'],
        reserved,
      }),
    ],
  });
}

// ---------------------------------------------------------------- plain "ip:port:user:pass"

/**
 * Residential / static IP vendors usually hand out `host:port:user:pass` or `user:pass@host:port`.
 * We treat those as SOCKS5 unless told otherwise.
 */
export function parsePlainProxy(line: string, protocol: 'socks' | 'http' = 'socks'): ProxyNode | null {
  const s = line.trim();
  let m = s.match(/^([^:@\s]+):(\d{1,5}):([^:\s]+):(\S+)$/);
  if (m) {
    return makeNode(protocol, '', m[1], toPort(m[2]), {
      ...(protocol === 'socks' ? { version: '5' } : {}),
      username: m[3],
      password: m[4],
    });
  }
  m = s.match(/^([^:@\s]+):([^@\s]+)@([^:@\s]+):(\d{1,5})$/);
  if (m) {
    return makeNode(protocol, '', m[3], toPort(m[4]), {
      ...(protocol === 'socks' ? { version: '5' } : {}),
      username: m[1],
      password: m[2],
    });
  }
  m = s.match(/^([^:@\s]+):(\d{1,5})$/);
  if (m) {
    return makeNode(protocol, '', m[1], toPort(m[2]), protocol === 'socks' ? { version: '5' } : {});
  }
  return null;
}

// ---------------------------------------------------------------- dispatcher

const PARSERS: [RegExp, (uri: string) => ProxyNode][] = [
  [/^ss:\/\//i, parseSS],
  [/^vmess:\/\//i, parseVmess],
  [/^vless:\/\//i, parseVless],
  [/^trojan:\/\//i, parseTrojan],
  [/^(hysteria2|hy2):\/\//i, parseHysteria2],
  [/^tuic:\/\//i, parseTuic],
  [/^socks5?h?:\/\//i, parseSocks],
  [/^https?:\/\//i, parseHttp],
  [/^anytls:\/\//i, parseAnyTLS],
  [/^(wireguard|wg):\/\//i, parseWireGuard],
];

export const SUPPORTED_SCHEMES = [
  'ss', 'vmess', 'vless', 'trojan', 'hysteria2/hy2', 'tuic', 'socks5', 'http(s)', 'anytls', 'wireguard',
];

export function parseUri(uri: string): ProxyNode {
  const s = uri.trim();
  for (const [re, fn] of PARSERS) if (re.test(s)) return fn(s);
  const plain = parsePlainProxy(s);
  if (plain) return plain;
  const scheme = s.match(/^([a-z0-9+-]+):\/\//i)?.[1];
  throw new ParseError(scheme ? `不支持的协议: ${scheme}` : '无法识别的节点格式');
}
