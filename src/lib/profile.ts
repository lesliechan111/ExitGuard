import { generateConfig } from '../core/config';
import { normalizeRuleInput } from '../core/domainRule';
import { HELPER_DATA_DIR, HELPER_RULE_DIR } from '../core/paths';
import { resolveAirportDomains } from '../core/presets';
import { dedupeNames } from '../core/subscription';
import type { DnsMode, OverseasMode, PinnedExitRuleSpec, ProxyNode, RelayMode } from '../core/types';

export interface SubUserInfo {
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
}

export interface Subscription {
  id: string;
  name: string;
  url?: string;
  nodes: ProxyNode[];
  updatedAt: number;
  userinfo?: SubUserInfo;
  errors?: number;
}

export interface ExitConfig {
  input: string;
  plainAs: 'socks' | 'http';
  node?: ProxyNode;
  expectedIp: string;
}

export interface ExitItem {
  id: string;
  name: string;
  input: string;
  plainAs: 'socks' | 'http';
  node: ProxyNode;
  /** Pinned egress IP for this specific exit. Empty = auto-pin on first check. */
  expectedIp: string;
  /** Whether this exit connects via the airport relay or directly from local network. */
  relayMode: RelayMode;
}

export interface PinnedDomain {
  /** Domain or suffix (e.g. `api.weixin.qq.com`). */
  domain: string;
  /** `'active'` = follow currently selected dedicated exit; `<exitId>` = pin to a specific exit. */
  exitId: 'active' | string;
}

export type UiThemeMode = 'dark' | 'light' | 'system';
export type UiThemePreset = 'emerald' | 'linear' | 'claude';

export interface Profile {
  version: 2;
  subscriptions: Subscription[];
  exits: ExitItem[];
  selectedExitId: string;
  overseasMode: OverseasMode;
  /** Default relayMode for newly created exits (and legacy fallback). */
  relayMode: RelayMode;
  relaySelected: string;
  ports: { mixed: number; probe: number; clash: number };
  clashSecret: string;
  directDomains: string[];
  exitDomains: string[];
  /** Domains forced through the active exit or pinned to a specific dedicated exit (incl. CN domains like `api.weixin.qq.com`). */
  pinnedDomains: PinnedDomain[];
  /** Selected preset IDs (from `AIRPORT_PRESETS`) that go via airport in `ai_split` mode. */
  airportPresets: string[];
  /** Custom domain suffixes that go via airport in `ai_split` mode. */
  airportDomains: string[];
  allowLan: boolean;
  remoteDns: 'cloudflare' | 'google' | 'quad9';
  dnsMode: DnsMode;
  checkInterval: number;
  /** Auto-refresh interval in hours for airport URL subscriptions (`0` = disabled). */
  subAutoUpdateHours: number;
  /** Send macOS Notification Center alerts when exit is blocked / IP drifts. */
  notifyOnBlock: boolean;
  /** Light / Dark / Follow macOS appearance. */
  uiTheme: UiThemeMode;
  /** TweakCN color palette preset. */
  uiPreset: UiThemePreset;
  /** Collapsible AppSidebar state (⌘B). */
  sidebarCollapsed: boolean;
  /** Menu-bar-only mode (hide Dock icon on macOS). */
  hideDockIcon: boolean;
  onboarded: boolean;
}

function randomSecret(): string {
  const a = new Uint8Array(18);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function defaultProfile(): Profile {
  return {
    version: 2,
    subscriptions: [],
    exits: [],
    selectedExitId: '',
    overseasMode: 'exit',
    relayMode: 'airport',
    relaySelected: 'auto',
    ports: { mixed: 7890, probe: 17891, clash: 19090 },
    clashSecret: randomSecret(),
    directDomains: [],
    exitDomains: [],
    pinnedDomains: [],
    airportPresets: [],
    airportDomains: [],
    allowLan: false,
    remoteDns: 'cloudflare',
    dnsMode: 'realip',
    checkInterval: 30,
    subAutoUpdateHours: 24,
    notifyOnBlock: true,
    uiTheme: 'dark',
    uiPreset: 'emerald',
    sidebarCollapsed: false,
    hideDockIcon: false,
    onboarded: false,
  };
}

export function parseProfile(raw: string | null): Profile {
  const base = defaultProfile();
  if (!raw) return base;
  try {
    const p = JSON.parse(raw);
    let exits: ExitItem[] = Array.isArray(p.exits) ? p.exits.filter((e: any) => e && e.node) : [];
    // Seamless migration from v1 single-exit profile.json
    if (exits.length === 0 && p.exit?.node) {
      const id = 'default';
      const n: ProxyNode = p.exit.node;
      const customName =
        n.name && n.name !== '独享出口' ? n.name : `独享出口 (${n.server})`;
      exits = [
        {
          id,
          name: customName,
          input: String(p.exit.input ?? ''),
          plainAs: p.exit.plainAs === 'http' ? 'http' : 'socks',
          node: n,
          expectedIp: String(p.exit.expectedIp ?? ''),
          relayMode: p.relayMode === 'none' ? 'none' : 'airport',
        },
      ];
    }
    const selectedExitId =
      exits.some((e) => e.id === p.selectedExitId)
        ? p.selectedExitId
        : exits[0]?.id ?? '';
    const overseasMode: OverseasMode =
      p.overseasMode === 'airport' || p.overseasMode === 'ai_split' || p.overseasMode === 'exit'
        ? p.overseasMode
        : 'exit';
    const seenPinned = new Set<string>();
    const pinnedDomains: PinnedDomain[] = [];
    if (Array.isArray(p.pinnedDomains)) {
      for (const item of p.pinnedDomains) {
        const d = normalizeRuleInput(String(item?.domain ?? ''));
        if (!d || seenPinned.has(d)) continue;
        seenPinned.add(d);
        pinnedDomains.push({ domain: d, exitId: String(item?.exitId || 'active') });
      }
    }
    if (Array.isArray(p.exitDomains)) {
      for (const rawD of p.exitDomains) {
        const d = normalizeRuleInput(String(rawD ?? ''));
        if (!d || seenPinned.has(d)) continue;
        seenPinned.add(d);
        pinnedDomains.push({ domain: d, exitId: 'active' });
      }
    }
    const directDomains = Array.isArray(p.directDomains)
      ? Array.from(new Set(p.directDomains.map((d: any) => normalizeRuleInput(String(d ?? ''))).filter(Boolean)))
      : [];
    const airportDomains = Array.isArray(p.airportDomains)
      ? Array.from(new Set(p.airportDomains.map((d: any) => normalizeRuleInput(String(d ?? ''))).filter(Boolean)))
      : [];
    return {
      ...base,
      ...p,
      version: 2,
      exits,
      selectedExitId,
      overseasMode,
      directDomains,
      pinnedDomains,
      exitDomains: pinnedDomains.map((x) => x.domain),
      airportPresets: Array.isArray(p.airportPresets) ? p.airportPresets : [],
      airportDomains,
      subAutoUpdateHours:
        typeof p.subAutoUpdateHours === 'number' && Number.isFinite(p.subAutoUpdateHours)
          ? Math.max(0, p.subAutoUpdateHours)
          : 24,
      notifyOnBlock: typeof p.notifyOnBlock === 'boolean' ? p.notifyOnBlock : true,
      uiTheme:
        p.uiTheme === 'light' || p.uiTheme === 'system' || p.uiTheme === 'dark'
          ? p.uiTheme
          : 'dark',
      uiPreset:
        p.uiPreset === 'linear' || p.uiPreset === 'claude' || p.uiPreset === 'emerald'
          ? p.uiPreset
          : 'emerald',
      sidebarCollapsed: typeof p.sidebarCollapsed === 'boolean' ? p.sidebarCollapsed : false,
      hideDockIcon: typeof p.hideDockIcon === 'boolean' ? p.hideDockIcon : false,
      ports: { ...base.ports, ...p.ports },
    };
  } catch {
    return base;
  }
}

export function allRelayNodes(p: Profile): ProxyNode[] {
  return dedupeNames(p.subscriptions.flatMap((s) => s.nodes));
}

export function activeExit(p: Profile): ExitItem | undefined {
  return p.exits.find((e) => e.id === p.selectedExitId) ?? p.exits[0];
}

export function checkReady(p: Profile): { ok: boolean; label?: string; target?: 'exit' | 'nodes' } {
  const relays = allRelayNodes(p);
  const curExit = activeExit(p);
  if (p.overseasMode === 'airport') {
    if (relays.length === 0) return { ok: false, label: '添加机场订阅', target: 'nodes' };
    return { ok: true };
  }
  if (!curExit) return { ok: false, label: '添加独享出口', target: 'exit' };
  if ((p.overseasMode === 'ai_split' || curExit.relayMode === 'airport') && relays.length === 0) {
    return { ok: false, label: '添加机场订阅', target: 'nodes' };
  }
  return { ok: true };
}

export function buildConfig(p: Profile, opts?: { standalone?: boolean }) {
  const relays = allRelayNodes(p);
  const curExit = activeExit(p);
  if (p.overseasMode !== 'airport' && !curExit) {
    throw new Error('请先在「出口 IP」页添加至少一个独享出口，或切换为「直连机场」模式');
  }
  const enforceLock = p.overseasMode !== 'airport';
  const grouped = new Map<string, string[]>();
  for (const item of p.pinnedDomains ?? []) {
    const d = normalizeRuleInput(item.domain);
    if (!d) continue;
    const key = item.exitId || 'active';
    const arr = grouped.get(key) ?? [];
    arr.push(d);
    grouped.set(key, arr);
  }
  const pinnedExitRules: PinnedExitRuleSpec[] = Array.from(grouped.entries()).map(([exitId, domains]) => ({
    exitId,
    domains,
  }));
  return generateConfig({
    relayNodes: relays,
    exits: p.exits.map((e) => ({ id: e.id, name: e.name, node: e.node, relayMode: e.relayMode })),
    selectedExitId: curExit?.id,
    overseasMode: p.overseasMode,
    relaySelected: p.relaySelected,
    ports: p.ports,
    clashSecret: p.clashSecret,
    ruleDir: HELPER_RULE_DIR,
    dataDir: HELPER_DATA_DIR,
    directDomains: p.directDomains,
    pinnedExitRules,
    airportDomains: resolveAirportDomains(p.airportPresets, p.airportDomains),
    allowLan: p.allowLan,
    remoteDns: p.remoteDns,
    dnsMode: p.dnsMode ?? 'realip',
    startInLockdown: enforceLock && !opts?.standalone,
  });
}

export function parseUserInfo(header?: string | null): SubUserInfo | undefined {
  if (!header) return undefined;
  const out: SubUserInfo = {};
  for (const part of header.split(';')) {
    const [k, v] = part.split('=').map((s) => s.trim());
    const n = Number(v);
    if (k && Number.isFinite(n)) (out as any)[k] = n;
  }
  return out;
}

export function formatBytes(n?: number): string {
  if (n == null || !Number.isFinite(n)) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}
