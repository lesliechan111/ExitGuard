import YAML from 'yaml';
import { b64decode, looksLikeBase64, makeNode } from './builders';
import { fromClashProxy } from './clash';
import { parseUri } from './uri';
import type { ParseResult, Protocol, ProxyNode } from './types';

const SING_BOX_TYPES: Record<string, Protocol> = {
  shadowsocks: 'shadowsocks',
  vmess: 'vmess',
  vless: 'vless',
  trojan: 'trojan',
  hysteria2: 'hysteria2',
  tuic: 'tuic',
  socks: 'socks',
  http: 'http',
  anytls: 'anytls',
  wireguard: 'wireguard',
};

/** Airport info nodes like "剩余流量: 100G" / "到期时间" that are not real servers. */
const INFO_NODE = /(剩余|流量|到期|过期|官网|套餐|expire|traffic|重置|公告|群组|订阅)/i;

function fromSingBox(json: any): ParseResult {
  const res: ParseResult = { nodes: [], errors: [] };
  const items = [...(json.outbounds ?? []), ...(json.endpoints ?? [])];
  for (const o of items) {
    const proto = SING_BOX_TYPES[o?.type];
    if (!proto) continue; // selector / urltest / direct / block etc.
    try {
      const { tag, detour, type: _t, server, server_port, ...rest } = o;
      res.nodes.push(
        makeNode(proto, String(tag ?? ''), String(server ?? o.peers?.[0]?.address ?? ''), Number(server_port ?? o.peers?.[0]?.port ?? 0), rest),
      );
    } catch (e) {
      res.errors.push({ line: String(o?.tag ?? o?.type), reason: (e as Error).message });
    }
  }
  return res;
}

function fromClashYaml(doc: any): ParseResult {
  const res: ParseResult = { nodes: [], errors: [] };
  for (const p of doc.proxies ?? []) {
    try {
      res.nodes.push(fromClashProxy(p));
    } catch (e) {
      res.errors.push({ line: String(p?.name ?? p?.type), reason: (e as Error).message });
    }
  }
  return res;
}

function fromLines(text: string): ParseResult {
  const res: ParseResult = { nodes: [], errors: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    try {
      res.nodes.push(parseUri(line));
    } catch (e) {
      res.errors.push({ line: line.slice(0, 80), reason: (e as Error).message });
    }
  }
  return res;
}

/** Ensure node names are unique, so they can be used as sing-box tags. */
export function dedupeNames(nodes: ProxyNode[]): ProxyNode[] {
  const seen = new Map<string, number>();
  return nodes.map((n) => {
    const base = n.name || `${n.protocol}-${n.server}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? { ...n, name: base } : { ...n, name: `${base} ${count + 1}` };
  });
}

/**
 * Parse any subscription payload: sing-box JSON, Clash/Mihomo YAML,
 * base64-encoded URI list, or plain URI list.
 */
export function parseSubscription(input: string, opts: { dropInfoNodes?: boolean } = {}): ParseResult {
  const text = input.replace(/^\uFEFF/, '').trim();
  let res: ParseResult | null = null;

  if (text.startsWith('{')) {
    try {
      res = fromSingBox(JSON.parse(text));
    } catch {
      /* fall through */
    }
  }
  if (!res && /^\s*(proxies|proxy-groups|port|mixed-port|rules)\s*:/m.test(text)) {
    try {
      res = fromClashYaml(YAML.parse(text));
    } catch {
      /* fall through */
    }
  }
  if (!res && !text.includes('://') && looksLikeBase64(text)) {
    try {
      const decoded = b64decode(text);
      if (decoded.includes('://')) res = fromLines(decoded);
    } catch {
      /* fall through */
    }
  }
  if (!res) res = fromLines(text);

  if (opts.dropInfoNodes !== false) {
    res.nodes = res.nodes.filter((n) => !INFO_NODE.test(n.name));
  }
  res.nodes = dedupeNames(res.nodes);
  return res;
}
