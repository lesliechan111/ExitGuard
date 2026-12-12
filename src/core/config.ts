import { clean } from './builders';
import {
  exitOutboundTag,
  LOCKDOWN_MODE,
  RESERVED_TAGS,
  TAGS,
  TUN_INTERFACE,
  type ExitNodeSpec,
  type GenerateOptions,
  type OverseasMode,
  type ProxyNode,
} from './types';

const REMOTE_DNS: Record<NonNullable<GenerateOptions['remoteDns']>, string> = {
  cloudflare: '1.1.1.1',
  google: '8.8.8.8',
  quad9: '9.9.9.9',
};

/** Bundled rule-sets. */
export const AI_RULE_SET = 'geosite-ai';
export const FORCED_EXIT_RULE_SETS = [AI_RULE_SET, 'geosite-google'];
export const BUNDLED_RULE_SETS = [...FORCED_EXIT_RULE_SETS, 'geosite-cn', 'geoip-cn'];

/** Explicit AI domain safety net in addition to `geosite-ai.srs`. */
export const AI_SAFETY_DOMAINS = [
  'claude.ai',
  'anthropic.com',
  'claudeusercontent.com',
  'chatgpt.com',
  'openai.com',
  'oaistatic.com',
  'oaiusercontent.com',
  'cursor.com',
  'cursor.sh',
  'cursorapi.com',
  'perplexity.ai',
  'poe.com',
  'x.ai',
  'grok.com',
  'openrouter.ai',
  'gemini.google.com',
  'aistudio.google.com',
  'notebooklm.google.com',
  'generativelanguage.googleapis.com',
];

export interface GenerateResult {
  config: Record<string, unknown>;
  warnings: string[];
  relayTags: string[];
  exitTags: string[];
}

function relayTag(name: string): string {
  return RESERVED_TAGS.has(name) || name.startsWith('exit-') ? `${name} (节点)` : name;
}

function withTag(node: ProxyNode, tag: string, detour?: string) {
  return { ...node.config, tag, ...(detour ? { detour } : {}) };
}

function suffixes(list?: string[]): string[] | undefined {
  const out = (list ?? []).map((d) => d.trim().replace(/^\*?\./, '')).filter(Boolean);
  return out.length ? Array.from(new Set(out)) : undefined;
}

/**
 * Build a sing-box (>= 1.12, tested against 1.14) config supporting:
 *  - Multiple dedicated exits in a manual `selector` (zero auto-fallback, hot-switchable)
 *  - Three overseas modes:
 *      1. `exit`:     CN -> direct; all overseas -> selected dedicated exit (strict lock)
 *      2. `ai_split`: CN -> direct; user-selected `airportDomains` -> airport relay directly;
 *                     ALL OTHER OVERSEAS (incl. AI, OAuth, unknown sites) -> dedicated exit (strict lock)
 *      3. `airport`:  CN -> direct; all overseas -> airport relay directly (lock paused)
 */
export function generateConfig(o: GenerateOptions): GenerateResult {
  const mode: OverseasMode = o.overseasMode ?? 'exit';
  const warnings: string[] = [];
  const outbounds: Record<string, unknown>[] = [];
  const endpoints: Record<string, unknown>[] = [];
  const relayTags: string[] = [];
  const exitTags: string[] = [];

  const push = (obj: Record<string, unknown>, node: ProxyNode) =>
    (node.kind === 'endpoint' ? endpoints : outbounds).push(obj);

  // ---- normalise exit list
  const useMultiSelector = Array.isArray(o.exits);
  const rawExits: ExitNodeSpec[] = useMultiSelector
    ? o.exits!
    : o.exit
      ? [{ id: 'default', name: o.exit.name, node: o.exit, relayMode: o.relayMode ?? 'airport' }]
      : [];

  const needRelayOutbound =
    mode === 'airport' ||
    mode === 'ai_split' ||
    rawExits.some((e) => e.relayMode === 'airport');

  // ---- relay hop (airport)
  const hasRelay = o.relayNodes.length > 0 && needRelayOutbound;
  if ((mode === 'airport' || mode === 'ai_split') && o.relayNodes.length === 0) {
    throw new Error('当前模式需要至少一个机场节点');
  }
  if (hasRelay) {
    for (const n of o.relayNodes) {
      const tag = relayTag(n.name);
      relayTags.push(tag);
      push(withTag(n, tag), n);
    }
    outbounds.push({
      type: 'urltest',
      tag: TAGS.relayAuto,
      outbounds: relayTags,
      url: 'https://cp.cloudflare.com/generate_204',
      interval: '3m',
      tolerance: 80,
    });
    const selected =
      o.relaySelected && o.relaySelected !== 'auto' && relayTags.includes(o.relaySelected)
        ? o.relaySelected
        : TAGS.relayAuto;
    outbounds.push({
      type: 'selector',
      tag: TAGS.relay,
      outbounds: [TAGS.relayAuto, ...relayTags],
      default: selected,
      interrupt_exist_connections: true,
    });
  }

  // ---- exit hop(s)
  const usableExits: ExitNodeSpec[] = [];
  for (const e of rawExits) {
    if (e.relayMode === 'airport' && !hasRelay) {
      if (mode !== 'airport' && (rawExits.length === 1 || e.id === o.selectedExitId)) {
        throw new Error('链式模式需要至少一个机场节点');
      }
      warnings.push(`出口「${e.name || e.id}」需要机场中转但当前无机场节点，已跳过。`);
      continue;
    }
    usableExits.push(e);
  }

  if (mode !== 'airport' && usableExits.length === 0) {
    throw new Error('请先配置至少一个可用的独享出口 IP');
  }

  let anyExitIsEndpoint = false;
  if (usableExits.length > 0) {
    const active =
      usableExits.find((e) => e.id === o.selectedExitId) ?? usableExits[0];
    if (useMultiSelector) {
      for (const e of usableExits) {
        const tag = exitOutboundTag(e.id);
        const detour = e.relayMode === 'airport' ? TAGS.relay : undefined;
        exitTags.push(tag);
        push(withTag(e.node, tag, detour), e.node);
        if (e.node.kind === 'endpoint') anyExitIsEndpoint = true;
      }
      outbounds.push({
        type: 'selector',
        tag: TAGS.exit,
        outbounds: exitTags,
        default: exitOutboundTag(active.id),
        interrupt_exist_connections: true,
      });
    } else {
      const only = usableExits[0];
      const detour = only.relayMode === 'airport' ? TAGS.relay : undefined;
      exitTags.push(TAGS.exit);
      push(withTag(only.node, TAGS.exit, detour), only.node);
      if (only.node.kind === 'endpoint') anyExitIsEndpoint = true;
    }

    if (
      active.relayMode === 'airport' &&
      (active.node.protocol === 'hysteria2' ||
        active.node.protocol === 'tuic' ||
        active.node.protocol === 'wireguard')
    ) {
      warnings.push(`出口使用 ${active.node.protocol}（基于 UDP），需要机场节点支持 UDP 转发，否则无法连通。`);
    }
    if (!active.node.udp && mode !== 'airport') {
      warnings.push('当前出口协议不支持 UDP：走独享出口的 UDP 流量将被阻断，不会泄漏。');
    }
  }

  outbounds.push({ type: 'direct', tag: TAGS.direct });

  const ruleSet = (tag: string) => ({
    type: 'local',
    tag,
    format: 'binary',
    path: `${o.ruleDir.replace(/\/$/, '')}/${tag}.srs`,
  });

  const directDomains = suffixes(o.directDomains);

  // Build resolved pinned-exit domain groups (supporting both `pinnedExitRules` and legacy `exitDomains`).
  const usableById = new Map(usableExits.map((e) => [e.id, e]));
  const activeSpec = usableExits.find((e) => e.id === o.selectedExitId) ?? usableExits[0];
  const rawPinned = [...(o.pinnedExitRules ?? [])];
  if (o.exitDomains?.length) {
    rawPinned.push({ exitId: 'active', domains: o.exitDomains });
  }

  interface ResolvedPinnedGroup {
    domains: string[];
    outboundTag: string;
    dnsTag: string;
    isEndpoint: boolean;
    lockProtected: boolean;
  }
  const allPinnedDomainsSet = new Set<string>();
  const pinnedGroups: ResolvedPinnedGroup[] = [];
  const extraExitDnsServers: { tag: string; detour: string }[] = [];
  const ensureExitDns = (outboundTag: string, mainRemoteDetour: string): string => {
    if (outboundTag === mainRemoteDetour) return TAGS.dnsRemote;
    const tag = `dns-via-${outboundTag}`;
    if (!extraExitDnsServers.some((s) => s.tag === tag)) {
      extraExitDnsServers.push({ tag, detour: outboundTag });
    }
    return tag;
  };

  const mainRemoteDetour = mode === 'airport' ? TAGS.relay : TAGS.exit;

  for (const rule of rawPinned) {
    const doms = (suffixes(rule.domains) ?? []).filter((d) => !allPinnedDomainsSet.has(d));
    if (doms.length === 0) continue;
    doms.forEach((d) => allPinnedDomainsSet.add(d));

    if (rule.exitId !== 'active' && usableById.has(rule.exitId)) {
      const spec = usableById.get(rule.exitId)!;
      const outboundTag = useMultiSelector ? exitOutboundTag(spec.id) : TAGS.exit;
      pinnedGroups.push({
        domains: doms,
        outboundTag,
        dnsTag: ensureExitDns(outboundTag, mainRemoteDetour),
        isEndpoint: spec.node.kind === 'endpoint',
        lockProtected: mode !== 'airport' && activeSpec?.id === spec.id,
      });
    } else if (usableExits.length > 0) {
      pinnedGroups.push({
        domains: doms,
        outboundTag: TAGS.exit,
        dnsTag: ensureExitDns(TAGS.exit, mainRemoteDetour),
        isEndpoint: anyExitIsEndpoint,
        lockProtected: mode !== 'airport',
      });
    } else {
      // Pure airport mode with 0 dedicated exits configured: route via airport relay.
      pinnedGroups.push({
        domains: doms,
        outboundTag: TAGS.relay,
        dnsTag: TAGS.dnsRemote,
        isEndpoint: false,
        lockProtected: false,
      });
    }
  }

  const airportDomains =
    mode === 'ai_split'
      ? suffixes((o.airportDomains ?? []).filter((d) => !allPinnedDomainsSet.has(d.trim().replace(/^\*?\./, ''))))
      : undefined;
  const airportSet = new Set(airportDomains ?? []);
  const remoteDns = REMOTE_DNS[o.remoteDns ?? 'cloudflare'];
  const useFakeIp = o.dnsMode === 'fakeip';

  // ---- DNS servers & rules
  const dnsServers: Record<string, unknown>[] = [
    { type: 'https', tag: TAGS.dnsLocal, server: '223.5.5.5' },
    { type: 'https', tag: TAGS.dnsRemote, server: remoteDns, detour: mainRemoteDetour },
  ];
  if (mode === 'ai_split' && airportDomains) {
    dnsServers.push({ type: 'https', tag: TAGS.dnsRelay, server: remoteDns, detour: TAGS.relay });
  }
  for (const extra of extraExitDnsServers) {
    dnsServers.push({ type: 'https', tag: extra.tag, server: remoteDns, detour: extra.detour });
  }
  if (useFakeIp) {
    dnsServers.push({ type: 'fakeip', tag: TAGS.dnsFake, inet4_range: '198.18.0.0/15', inet6_range: 'fc00::/18' });
  }
  const dnsFinal: string = TAGS.dnsRemote;

  const safetyAi = suffixes(AI_SAFETY_DOMAINS.filter((d) => !airportSet.has(d)));
  const forcedExitMatchers: Record<string, unknown>[] = [
    { rule_set: FORCED_EXIT_RULE_SETS },
    ...(safetyAi ? [{ domain_suffix: safetyAi }] : []),
  ];

  const dnsRules: Record<string, unknown>[] = [];
  const pushDnsOverseas = (m: Record<string, unknown>, serverTag: string) => {
    dnsRules.push({ ...m, query_type: ['HTTPS', 'SVCB'], action: 'predefined', rcode: 'NOERROR' });
    if (useFakeIp) {
      dnsRules.push({ ...m, query_type: ['A', 'AAAA'], server: TAGS.dnsFake });
    }
    dnsRules.push({ ...m, server: serverTag });
  };

  for (const g of pinnedGroups) {
    pushDnsOverseas({ domain_suffix: g.domains }, g.dnsTag);
  }
  if (directDomains) {
    dnsRules.push({ domain_suffix: directDomains, server: TAGS.dnsLocal });
  }
  if (mode === 'ai_split' && airportDomains) {
    pushDnsOverseas({ domain_suffix: airportDomains }, TAGS.dnsRelay);
  }
  for (const m of forcedExitMatchers) {
    pushDnsOverseas(m, TAGS.dnsRemote);
  }

  dnsRules.push(
    { rule_set: 'geosite-cn', server: TAGS.dnsLocal },
    { query_type: ['HTTPS', 'SVCB'], action: 'predefined', rcode: 'NOERROR' },
  );
  if (useFakeIp) {
    dnsRules.push({ query_type: ['A', 'AAAA'], server: TAGS.dnsFake });
  }

  // ---- Route rules
  // In both `exit` and `ai_split` modes, the default overseas target is `TAGS.exit` (dedicated exit IP).
  const probeTarget = mode === 'airport' ? TAGS.relay : TAGS.exit;
  const finalTarget = mode === 'airport' ? TAGS.relay : TAGS.exit;

  const routeRules: Record<string, unknown>[] = [
    { action: 'sniff' },
    { protocol: 'dns', action: 'hijack-dns' },
    // Probe inbound bypasses Lockdown and always hits the monitored egress target.
    { inbound: TAGS.probe, outbound: probeTarget },
  ];
  if (!useFakeIp) {
    routeRules.push({ ip_cidr: ['198.18.0.0/15'], action: 'reject' });
  }
  routeRules.push(
    { ip_is_private: true, outbound: TAGS.direct },
    { ip_version: 6, action: 'reject' },
  );

  const pushProtectedExit = (m: Record<string, unknown>) => {
    routeRules.push(
      { ...m, clash_mode: LOCKDOWN_MODE, action: 'reject' },
      { ...m, network: 'udp', port: 443, action: 'reject' },
    );
    if (anyExitIsEndpoint) {
      routeRules.push({ ...m, action: 'resolve', server: TAGS.dnsRemote, strategy: 'ipv4_only' });
    }
    routeRules.push({ ...m, outbound: TAGS.exit });
  };

  const pushPinnedGroup = (g: ResolvedPinnedGroup) => {
    const m = { domain_suffix: g.domains };
    if (g.lockProtected) {
      routeRules.push({ ...m, clash_mode: LOCKDOWN_MODE, action: 'reject' });
    }
    if (g.outboundTag !== TAGS.relay) {
      routeRules.push({ ...m, network: 'udp', port: 443, action: 'reject' });
    }
    if (g.isEndpoint) {
      routeRules.push({ ...m, action: 'resolve', server: g.dnsTag, strategy: 'ipv4_only' });
    }
    routeRules.push({ ...m, outbound: g.outboundTag });
  };

  if (mode === 'airport') {
    for (const g of pinnedGroups) pushPinnedGroup(g);
    if (directDomains) routeRules.push({ domain_suffix: directDomains, outbound: TAGS.direct });
    for (const m of forcedExitMatchers) {
      routeRules.push({ ...m, outbound: TAGS.relay });
    }
    routeRules.push(
      { rule_set: ['geosite-cn', 'geoip-cn'], outbound: TAGS.direct },
      { clash_mode: 'Rule', outbound: TAGS.relay },
    );
  } else {
    // Both `exit` and `ai_split` default all overseas traffic to `TAGS.exit` with strict Lockdown!
    // Pinned domains come first (highest priority, overriding geosite-cn/geoip-cn and airportDomains).
    for (const g of pinnedGroups) pushPinnedGroup(g);
    if (directDomains) routeRules.push({ domain_suffix: directDomains, outbound: TAGS.direct });
    if (mode === 'ai_split' && airportDomains) {
      routeRules.push({ domain_suffix: airportDomains, outbound: TAGS.relay });
    }
    for (const m of forcedExitMatchers) pushProtectedExit(m);
    routeRules.push(
      { rule_set: ['geosite-cn', 'geoip-cn'], outbound: TAGS.direct },
      { clash_mode: LOCKDOWN_MODE, action: 'reject' },
      { network: 'udp', port: 443, action: 'reject' },
    );
    if (anyExitIsEndpoint) {
      routeRules.push({ action: 'resolve', server: TAGS.dnsRemote, strategy: 'ipv4_only' });
    }
    routeRules.push({ clash_mode: 'Rule', outbound: TAGS.exit });
  }

  const startLocked = mode !== 'airport' && !!o.startInLockdown;

  const config = {
    log: { level: o.logLevel ?? 'info', timestamp: true },
    dns: {
      servers: dnsServers,
      rules: dnsRules,
      final: dnsFinal,
      strategy: 'ipv4_only',
    },
    inbounds: [
      {
        type: 'tun',
        tag: TAGS.tun,
        interface_name: TUN_INTERFACE,
        address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
        mtu: 9000,
        auto_route: true,
        strict_route: true,
        stack: 'system',
      },
      {
        type: 'mixed',
        tag: TAGS.mixed,
        listen: o.allowLan ? '0.0.0.0' : '127.0.0.1',
        listen_port: o.ports.mixed,
      },
      { type: 'mixed', tag: TAGS.probe, listen: '127.0.0.1', listen_port: o.ports.probe },
    ],
    outbounds,
    endpoints: endpoints.length ? endpoints : undefined,
    route: {
      rules: routeRules,
      rule_set: BUNDLED_RULE_SETS.map(ruleSet),
      final: finalTarget,
      auto_detect_interface: true,
      default_domain_resolver: { server: TAGS.dnsLocal },
    },
    experimental: {
      cache_file: {
        enabled: true,
        path: `${o.dataDir.replace(/\/$/, '')}/cache.db`,
        store_fakeip: useFakeIp || undefined,
      },
      clash_api: {
        external_controller: `127.0.0.1:${o.ports.clash}`,
        secret: o.clashSecret,
        default_mode: startLocked ? LOCKDOWN_MODE : 'Rule',
      },
    },
  };

  return { config: clean(config), warnings, relayTags, exitTags };
}
