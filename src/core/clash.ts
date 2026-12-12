import { ParseError, buildTls, buildTransport, makeNode, splitList, toPort, truthy } from './builders';
import type { ProxyNode } from './types';

type P = Record<string, any>;

function clashTransport(p: P) {
  const net = String(p.network ?? 'tcp');
  const ws = p['ws-opts'] ?? {};
  const grpc = p['grpc-opts'] ?? {};
  const h2 = p['h2-opts'] ?? {};
  const http = p['http-opts'] ?? {};
  switch (net) {
    case 'ws': {
      let path = ws.path ?? p['ws-path'] ?? '/';
      if (ws['max-early-data'] && !/ed=/.test(path)) {
        path += `${path.includes('?') ? '&' : '?'}ed=${ws['max-early-data']}`;
      }
      return buildTransport({ type: ws['v2ray-http-upgrade'] ? 'httpupgrade' : 'ws', path, host: ws.headers?.Host ?? ws.headers?.host });
    }
    case 'grpc':
      return buildTransport({ type: 'grpc', serviceName: grpc['grpc-service-name'] });
    case 'h2':
      return buildTransport({ type: 'http', host: splitList(h2.host)?.join(','), path: h2.path });
    case 'http':
      return buildTransport({
        type: 'tcp',
        headerType: 'http',
        host: splitList(http.headers?.Host)?.join(','),
        path: Array.isArray(http.path) ? http.path[0] : http.path,
      });
    default:
      return buildTransport({ type: net });
  }
}

function clashTls(p: P, defaultOn: boolean) {
  const reality = p['reality-opts'];
  return buildTls({
    enabled: p.tls === undefined ? defaultOn || !!reality : truthy(p.tls) || !!reality,
    sni: p.servername ?? p.sni,
    insecure: truthy(p['skip-cert-verify']),
    alpn: splitList(p.alpn),
    fingerprint: p['client-fingerprint'],
    realityPublicKey: reality?.['public-key'],
    realityShortId: reality?.['short-id'],
  });
}

function ssPlugin(p: P) {
  if (!p.plugin) return {};
  const o = p['plugin-opts'] ?? {};
  if (p.plugin === 'obfs') {
    return { plugin: 'obfs-local', plugin_opts: [`obfs=${o.mode ?? 'http'}`, o.host && `obfs-host=${o.host}`].filter(Boolean).join(';') };
  }
  if (p.plugin === 'v2ray-plugin') {
    const opts = [`mode=${o.mode ?? 'websocket'}`, o.tls && 'tls', o.host && `host=${o.host}`, o.path && `path=${o.path}`];
    return { plugin: 'v2ray-plugin', plugin_opts: opts.filter(Boolean).join(';') };
  }
  throw new ParseError(`不支持的 SS 插件: ${p.plugin}`);
}

export function fromClashProxy(p: P): ProxyNode {
  const name = String(p.name ?? '');
  const server = String(p.server ?? '');
  const type = String(p.type ?? '').toLowerCase();
  const port = () => toPort(p.port);
  switch (type) {
    case 'ss':
      return makeNode('shadowsocks', name, server, port(), {
        method: p.cipher,
        password: String(p.password ?? ''),
        ...ssPlugin(p),
        udp_over_tcp: p['udp-over-tcp'] ? true : undefined,
      });
    case 'vmess':
      return makeNode('vmess', name, server, port(), {
        uuid: p.uuid,
        security: p.cipher ?? 'auto',
        alter_id: Number(p.alterId ?? 0),
        tls: clashTls(p, false),
        transport: clashTransport(p),
        packet_encoding: 'xudp',
      });
    case 'vless':
      return makeNode('vless', name, server, port(), {
        uuid: p.uuid,
        flow: p.flow || undefined,
        tls: clashTls(p, false),
        transport: clashTransport(p),
        packet_encoding: p['packet-encoding'] ?? 'xudp',
      });
    case 'trojan':
      return makeNode('trojan', name, server, port(), {
        password: String(p.password ?? ''),
        tls: clashTls(p, true),
        transport: clashTransport(p),
      });
    case 'hysteria2':
    case 'hy2':
      return makeNode('hysteria2', name, server, port(), {
        server_ports: p.ports ? splitList(String(p.ports).replace(/\//g, ','))!.map((r) => r.replace('-', ':')) : undefined,
        password: String(p.password ?? p.auth ?? ''),
        up_mbps: parseInt(String(p.up ?? ''), 10) || undefined,
        down_mbps: parseInt(String(p.down ?? ''), 10) || undefined,
        obfs: p.obfs ? { type: p.obfs, password: p['obfs-password'] } : undefined,
        tls: buildTls({ enabled: true, sni: p.sni, insecure: truthy(p['skip-cert-verify']), alpn: splitList(p.alpn) }),
      });
    case 'tuic':
      return makeNode('tuic', name, server, port(), {
        uuid: p.uuid,
        password: String(p.password ?? ''),
        congestion_control: p['congestion-controller'] ?? 'bbr',
        udp_relay_mode: p['udp-relay-mode'],
        tls: buildTls({
          enabled: true,
          sni: p.sni,
          insecure: truthy(p['skip-cert-verify']),
          alpn: splitList(p.alpn) ?? ['h3'],
        }),
      });
    case 'socks5':
      return makeNode('socks', name, server, port(), {
        version: '5',
        username: p.username,
        password: p.password != null ? String(p.password) : undefined,
      });
    case 'http':
      return makeNode('http', name, server, port(), {
        username: p.username,
        password: p.password != null ? String(p.password) : undefined,
        tls: buildTls({ enabled: truthy(p.tls), sni: p.sni, insecure: truthy(p['skip-cert-verify']) }),
      });
    case 'anytls':
      return makeNode('anytls', name, server, port(), {
        password: String(p.password ?? ''),
        tls: buildTls({
          enabled: true,
          sni: p.sni,
          insecure: truthy(p['skip-cert-verify']),
          fingerprint: p['client-fingerprint'],
          alpn: splitList(p.alpn),
        }),
      });
    case 'wireguard': {
      const address = [p.ip && (String(p.ip).includes('/') ? p.ip : `${p.ip}/32`), p.ipv6 && (String(p.ipv6).includes('/') ? p.ipv6 : `${p.ipv6}/128`)].filter(Boolean);
      return makeNode('wireguard', name, server, port(), {
        address,
        private_key: p['private-key'],
        mtu: p.mtu,
        peers: [
          {
            address: server,
            port: port(),
            public_key: p['public-key'],
            pre_shared_key: p['pre-shared-key'],
            allowed_ips: p['allowed-ips'] ?? ['0.0.0.0/0', '::/0'],
            reserved: p.reserved,
          },
        ],
      });
    }
    default:
      throw new ParseError(`不支持的 Clash 节点类型: ${type || '(空)'}`);
  }
}
