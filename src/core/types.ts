/** A proxy node normalised into sing-box shape (without `tag` / `detour`). */
export type Protocol =
  | 'shadowsocks'
  | 'vmess'
  | 'vless'
  | 'trojan'
  | 'hysteria2'
  | 'tuic'
  | 'socks'
  | 'http'
  | 'anytls'
  | 'wireguard';

export interface ProxyNode {
  name: string;
  protocol: Protocol;
  server: string;
  port: number;
  /** Whether the protocol can carry UDP (used for warnings, QUIC handling). */
  udp: boolean;
  /** `outbound` for most protocols, `endpoint` for WireGuard (sing-box >= 1.11). */
  kind: 'outbound' | 'endpoint';
  /** sing-box outbound / endpoint object without `tag` and `detour`. */
  config: Record<string, unknown>;
}

export interface ParseResult {
  nodes: ProxyNode[];
  errors: { line: string; reason: string }[];
}

export type RelayMode = 'airport' | 'none';
export type DnsMode = 'realip' | 'fakeip';
/**
 * Overseas routing mode:
 * - `exit`: all overseas traffic goes through the selected dedicated exit (strict exit IP lock)
 * - `ai_split`: ALL overseas traffic STILL defaults to the selected dedicated exit (strict lock, no fallback),
 *               EXCEPT user-selected `airportDomains` (presets + custom domains) which go directly via the airport
 * - `airport`: all overseas traffic goes directly through the airport (exit IP lock paused)
 */
export type OverseasMode = 'exit' | 'ai_split' | 'airport';

export interface ExitNodeSpec {
  id: string;
  name?: string;
  node: ProxyNode;
  relayMode: RelayMode;
}

export interface PinnedExitRuleSpec {
  /** Domain suffixes (exact domain and subdomains) that must route through the target exit. */
  domains: string[];
  /** `'active'` = follow currently selected exit (`TAGS.exit`), or a specific `ExitNodeSpec.id`. */
  exitId: 'active' | string;
}

export interface GenerateOptions {
  /** Airport nodes used as transit hop or direct overseas proxy. */
  relayNodes: ProxyNode[];
  /** Legacy single-exit input (kept for backwards compatibility in tests/callers). */
  exit?: ProxyNode;
  /** Legacy relay mode for single `exit`. */
  relayMode?: RelayMode;
  /** Multiple configured dedicated exits. */
  exits?: ExitNodeSpec[];
  /** ID of the currently active dedicated exit in `exits`. */
  selectedExitId?: string;
  /** Overseas routing mode (defaults to `'exit'`). */
  overseasMode?: OverseasMode;
  /** Name of the relay node to pin, or `auto` for latency-based selection. */
  relaySelected?: string;
  ports: { mixed: number; probe: number; clash: number };
  clashSecret: string;
  /** Directory containing geosite-cn.srs / geoip-cn.srs / geosite-google.srs / geosite-ai.srs. */
  ruleDir: string;
  /** Directory for cache.db (fake-ip persistence). */
  dataDir: string;
  /** Extra domain suffixes that must go direct. */
  directDomains?: string[];
  /** Extra domain suffixes that must go through the currently active dedicated exit. */
  exitDomains?: string[];
  /** Per-domain rules routed through either the active exit (`'active'`) or a specific exit ID. */
  pinnedExitRules?: PinnedExitRuleSpec[];
  /** Domain suffixes explicitly selected to bypass the dedicated exit and use the airport directly in `ai_split` mode. */
  airportDomains?: string[];
  /** Allow LAN devices to use the mixed port. */
  allowLan?: boolean;
  remoteDns?: 'cloudflare' | 'google' | 'quad9';
  /** `realip` (default): resolve overseas domains via remote DoH (anti-detect). `fakeip`: local virtual IPs. */
  dnsMode?: DnsMode;
  logLevel?: 'trace' | 'debug' | 'info' | 'warn' | 'error';
  /** Start sing-box in Lockdown mode until the helper verifies the exit IP (fail-closed). */
  startInLockdown?: boolean;
}

export const TAGS = {
  tun: 'tun-in',
  mixed: 'mixed-in',
  probe: 'probe-in',
  direct: 'direct',
  exit: 'exit',
  relay: 'relay',
  relayAuto: 'relay-auto',
  dnsLocal: 'dns-local',
  dnsCn: 'dns-cn',
  dnsRemote: 'dns-remote',
  dnsRelay: 'dns-relay',
  dnsFake: 'dns-fakeip',
} as const;

export const RESERVED_TAGS = new Set<string>(Object.values(TAGS));

export function exitOutboundTag(id: string): string {
  return `exit-${id}`;
}

/** Clash API mode used to cut protected traffic when the dedicated exit cannot be verified. */
export const LOCKDOWN_MODE = 'Lockdown';
export const TUN_INTERFACE = 'utun225';
