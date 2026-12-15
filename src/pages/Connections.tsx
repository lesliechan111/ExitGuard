import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Eraser,
  Pause,
  Play,
  Search,
  SlidersHorizontal,
  Unplug,
} from 'lucide-react';
import { normalizeRuleInput } from '../core/domainRule';
import { activeExit, formatBytes, type PinnedDomain } from '../lib/profile';
import { useStore } from '../lib/store';
import { cn } from '../lib/utils';
import {
  Badge,
  Button,
  Card,
  Input,
  Select,
  Sheet,
} from '../components/ui/primitives';

type RouteCategory = 'all' | 'exit' | 'airport' | 'direct';

interface RawClashConn {
  id: string;
  upload?: number;
  download?: number;
  start?: string;
  chains?: string[];
  rule?: string;
  rulePayload?: string;
  metadata?: {
    network?: string;
    type?: string;
    sourceIP?: string;
    sourcePort?: string;
    destinationIP?: string;
    destinationPort?: string;
    host?: string;
    sniffHost?: string;
    process?: string;
    processPath?: string;
  };
}

interface TrackedConn {
  id: string;
  host: string;
  isDomain: boolean;
  dstIp: string;
  dstPort: string;
  network: string;
  proc: string;
  procPath: string;
  chains: string[];
  rule: string;
  upload: number;
  download: number;
  active: boolean;
  lastSeen: number;
}

function baseName(path?: string): string {
  if (!path) return '';
  const parts = path.split('/');
  return parts[parts.length - 1] || '';
}

function classifyChains(
  chains: string[],
  exitNameById: Map<string, string>,
): { kind: Exclude<RouteCategory, 'all'>; label: string; variant: 'success' | 'info' | 'secondary' | 'warning' } {
  if (chains.includes('direct')) {
    return { kind: 'direct', label: '国内直连', variant: 'secondary' };
  }
  const exitTag = chains.find((c) => c.startsWith('exit-'));
  if (exitTag || chains.includes('exit')) {
    const id = exitTag ? exitTag.slice('exit-'.length) : '';
    const name = id ? exitNameById.get(id) : undefined;
    return { kind: 'exit', label: name ? `独享 · ${name}` : '独享出口', variant: 'success' };
  }
  if (chains.includes('relay')) {
    const leaf = chains[0];
    const shortLeaf = leaf && leaf !== 'relay' && leaf !== 'relay-auto' ? leaf : '';
    return { kind: 'airport', label: shortLeaf ? `机场 · ${shortLeaf}` : '机场直出', variant: 'info' };
  }
  return { kind: 'exit', label: chains[0] || '代理', variant: 'warning' };
}

export default function Connections() {
  const { profile, update, status, busy, connectWith, clash, toast } = useStore();
  const running = !!status?.running;
  const curExit = activeExit(profile);

  const [paused, setPaused] = useState(false);
  const [grouped, setGrouped] = useState(true);
  const [category, setCategory] = useState<RouteCategory>('all');
  const [query, setQuery] = useState('');
  const [pinTarget, setPinTarget] = useState<string>('active');
  const [items, setItems] = useState<TrackedConn[]>([]);
  const [inspected, setInspected] = useState<any | null>(null);

  const historyRef = useRef<Map<string, TrackedConn>>(new Map());
  const searchRef = useRef<HTMLInputElement | null>(null);

  const exitNameById = useMemo(
    () => new Map(profile.exits.map((e) => [e.id, e.name])),
    [profile.exits],
  );

  // ⌘F focuses the Connections search box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!running || paused) return;
    let alive = true;

    const poll = async () => {
      try {
        const res = await clash<{ connections?: RawClashConn[] }>('GET', '/connections');
        if (!alive) return;
        const nowMs = Date.now();
        const liveConns = res.connections ?? [];
        const liveIds = new Set<string>();
        const map = historyRef.current;

        for (const c of liveConns) {
          const m = c.metadata ?? {};
          if (m.type?.includes('probe')) continue;
          const rawHost = (m.host || m.sniffHost || '').trim().toLowerCase();
          const dstIp = m.destinationIP || '';
          const dstPort = m.destinationPort || '';
          const displayHost = rawHost || dstIp || 'unknown';
          const isDomain = !!rawHost && !/^\d+\.\d+\.\d+\.\d+$/.test(rawHost) && !rawHost.includes(':');
          const procPath = m.processPath || m.process || '';
          liveIds.add(c.id);
          map.set(c.id, {
            id: c.id,
            host: displayHost,
            isDomain,
            dstIp,
            dstPort,
            network: (m.network || 'tcp').toUpperCase(),
            proc: baseName(procPath),
            procPath,
            chains: c.chains ?? [],
            rule: c.rule ? `${c.rule}${c.rulePayload ? ` (${c.rulePayload})` : ''}` : '',
            upload: c.upload ?? 0,
            download: c.download ?? 0,
            active: true,
            lastSeen: nowMs,
          });
        }

        for (const [id, prev] of map.entries()) {
          if (!liveIds.has(id) && prev.active) {
            map.set(id, { ...prev, active: false });
          }
        }

        if (map.size > 240) {
          const sorted = Array.from(map.values()).sort((a, b) => {
            if (a.active !== b.active) return a.active ? -1 : 1;
            return b.lastSeen - a.lastSeen;
          });
          const nextMap = new Map<string, TrackedConn>();
          for (const it of sorted.slice(0, 240)) nextMap.set(it.id, it);
          historyRef.current = nextMap;
        }

        setItems(Array.from(historyRef.current.values()));
      } catch {
        /* core starting */
      }
    };

    poll();
    const t = window.setInterval(poll, 1500);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [running, paused, clash]);

  const clearHistory = () => {
    historyRef.current.clear();
    setItems([]);
    setInspected(null);
  };

  const closeAllConnections = async () => {
    if (!running) return;
    try {
      await clash('DELETE', '/connections');
      toast('已断开所有活动连接');
    } catch {
      /* ignore */
    }
  };

  const customRuleStatus = useMemo(() => {
    const pinned = new Map<string, string>();
    for (const p of profile.pinnedDomains ?? []) {
      const clean = p.domain.replace(/^=/, '').toLowerCase();
      pinned.set(clean, p.domain.startsWith('=') ? '精确锁出口' : '含子域锁出口');
    }
    const direct = new Set((profile.directDomains ?? []).map((d) => d.replace(/^=/, '').toLowerCase()));
    const airport = new Set((profile.airportDomains ?? []).map((d) => d.replace(/^=/, '').toLowerCase()));
    return { pinned, direct, airport };
  }, [profile.pinnedDomains, profile.directDomains, profile.airportDomains]);

  const applyQuickRule = async (
    host: string,
    target: 'direct' | 'exit_exact' | 'exit_suffix' | 'airport' | 'remove',
  ) => {
    const cleanHost = normalizeRuleInput(host);
    if (!cleanHost) return;
    const bare = cleanHost.replace(/^=/, '');

    let nextDirect = (profile.directDomains ?? []).filter((d) => d.replace(/^=/, '') !== bare);
    let nextAirport = (profile.airportDomains ?? []).filter((d) => d.replace(/^=/, '') !== bare);
    let nextPinned: PinnedDomain[] = (profile.pinnedDomains ?? []).filter(
      (x) => x.domain.replace(/^=/, '') !== bare,
    );

    let msg = `已移除 ${bare} 的自定义规则`;
    if (target === 'direct') {
      nextDirect = [...nextDirect, bare];
      msg = `已将 ${bare}（含子域名）设为强制直连`;
    } else if (target === 'airport') {
      nextAirport = [...nextAirport, bare];
      msg =
        profile.overseasMode === 'ai_split'
          ? `已将 ${bare} 设为走机场直出`
          : `已加入机场分流名单（切换到「按需分流」模式生效）`;
    } else if (target === 'exit_exact') {
      const exactRule = normalizeRuleInput(`=${bare}`);
      nextPinned = [...nextPinned, { domain: exactRule, exitId: pinTarget }];
      msg = `已将 =${bare}（仅精确域名）锁定走独享出口`;
    } else if (target === 'exit_suffix') {
      nextPinned = [...nextPinned, { domain: bare, exitId: pinTarget }];
      msg = `已将 ${bare}（含子域名）锁定走独享出口`;
    }

    const nextProfile = {
      ...profile,
      directDomains: nextDirect,
      airportDomains: nextAirport,
      pinnedDomains: nextPinned,
      exitDomains: nextPinned.map((x) => x.domain),
    };
    update(() => nextProfile);
    if (running) {
      await connectWith(nextProfile);
      toast(`${msg}（已实时生效）`);
    } else {
      toast(msg);
    }
  };

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const enriched = items.map((it) => ({
      ...it,
      route: classifyChains(it.chains, exitNameById),
    }));

    const filtered = enriched.filter((it) => {
      if (category !== 'all' && it.route.kind !== category) return false;
      if (!q) return true;
      return (
        it.host.toLowerCase().includes(q) ||
        it.dstIp.toLowerCase().includes(q) ||
        it.rule.toLowerCase().includes(q) ||
        it.route.label.toLowerCase().includes(q) ||
        it.proc.toLowerCase().includes(q)
      );
    });

    if (!grouped) {
      return filtered.sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        return b.lastSeen - a.lastSeen;
      });
    }

    const byHost = new Map<string, any>();
    for (const it of filtered) {
      const key = `${it.host}|${it.route.label}`;
      const existing = byHost.get(key);
      if (!existing) {
        byHost.set(key, {
          ...it,
          count: 1,
          activeCount: it.active ? 1 : 0,
        });
      } else {
        existing.count += 1;
        if (it.active) {
          existing.active = true;
          existing.activeCount += 1;
        }
        existing.upload += it.upload;
        existing.download += it.download;
        if (it.lastSeen > existing.lastSeen) {
          existing.lastSeen = it.lastSeen;
          existing.dstIp = it.dstIp || existing.dstIp;
          existing.rule = it.rule || existing.rule;
          existing.proc = it.proc || existing.proc;
          existing.procPath = it.procPath || existing.procPath;
        }
      }
    }
    return Array.from(byHost.values()).sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      return b.lastSeen - a.lastSeen;
    });
  }, [items, exitNameById, category, query, grouped]);

  return (
    <div className="space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">实时连接监控表</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            透视本机每个域名与应用的实际分流去向；点击任意行打开右侧 Sheet 检查器一键改规则
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="xs" disabled={!running} onClick={() => setPaused((v) => !v)}>
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {paused ? '恢复刷新' : '暂停'}
          </Button>
          <Button variant="outline" size="xs" onClick={clearHistory}>
            <Eraser className="h-3.5 w-3.5" />
            清空记录
          </Button>
          {running && (
            <Button variant="outline" size="xs" onClick={closeAllConnections}>
              <Unplug className="h-3.5 w-3.5" />
              断开旧连接
            </Button>
          )}
        </div>
      </div>

      {/* Filter Toolbar + DataTable Card */}
      <Card className="overflow-hidden">
        <div className="p-3 border-b border-border flex flex-wrap items-center justify-between gap-2.5 bg-card">
          <div className="flex flex-wrap items-center gap-2">
            {/* Route Category Filter */}
            <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-xs">
              {(
                [
                  ['all', '全部'],
                  ['exit', '走独享出口'],
                  ['airport', '走机场直出'],
                  ['direct', '国内直连'],
                ] as [RouteCategory, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setCategory(id)}
                  className={cn(
                    'px-2.5 py-1 rounded-md cursor-pointer transition-colors',
                    category === id
                      ? 'bg-card text-foreground font-semibold shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Grouping Toggle */}
            <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setGrouped(true)}
                className={cn(
                  'px-2.5 py-1 rounded-md cursor-pointer',
                  grouped ? 'bg-card font-semibold shadow-2xs' : 'text-muted-foreground',
                )}
              >
                按域名聚合
              </button>
              <button
                type="button"
                onClick={() => setGrouped(false)}
                className={cn(
                  'px-2.5 py-1 rounded-md cursor-pointer',
                  !grouped ? 'bg-card font-semibold shadow-2xs' : 'text-muted-foreground',
                )}
              >
                单连接明细
              </button>
            </div>
          </div>

          {/* Search Input (⌘F) */}
          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              ref={searchRef}
              className="pl-8 text-xs h-8"
              placeholder="⌘F 搜索域名、IP、应用或规则…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        {!running ? (
          <div className="py-12 text-center text-xs text-muted-foreground">
            当前未启动连接。点击右上角「一键连接」后将在此实时展示出网流量明细。
          </div>
        ) : rows.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground">
            暂无匹配的连接记录。打开浏览器、微信或任意工具发起网络请求即可捕获。
          </div>
        ) : (
          <div className="max-h-[520px] overflow-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-secondary/95 backdrop-blur-xs text-muted-foreground border-b border-border">
                <tr>
                  <th className="py-2.5 px-3.5 font-semibold">目标主机 / IP</th>
                  <th className="py-2.5 px-3 font-semibold hidden md:table-cell">本地进程</th>
                  <th className="py-2.5 px-3 font-semibold">实际去向</th>
                  <th className="py-2.5 px-3 font-semibold hidden sm:table-cell">流量 (↓ / ↑)</th>
                  <th className="py-2.5 px-3.5 font-semibold text-right">分流操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r: any) => {
                  const bare = r.host.toLowerCase();
                  const customTag = customRuleStatus.pinned.get(bare)
                    ? customRuleStatus.pinned.get(bare)!
                    : customRuleStatus.direct.has(bare)
                      ? '已设直连'
                      : customRuleStatus.airport.has(bare)
                        ? '已设走机场'
                        : null;

                  return (
                    <tr
                      key={grouped ? `${r.host}|${r.route.label}` : r.id}
                      onClick={() => setInspected(r)}
                      className={cn(
                        'hover:bg-accent/45 transition-colors cursor-pointer',
                        !r.active && 'opacity-70',
                      )}
                    >
                      <td className="py-2.5 px-3.5 max-w-[290px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={cn(
                              'h-2 w-2 rounded-full shrink-0',
                              r.active ? 'bg-primary' : 'bg-muted-foreground/40',
                            )}
                          />
                          <span className="font-mono font-semibold truncate select-text">{r.host}</span>
                          {grouped && r.count > 1 && (
                            <Badge variant="secondary" className="font-mono">
                              ×{r.count}
                            </Badge>
                          )}
                          {customTag && <Badge variant="violet">{customTag}</Badge>}
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate pl-4 mt-0.5">
                          {r.dstIp ? `${r.dstIp}:${r.dstPort}` : `:${r.dstPort}`}
                          {r.rule ? ` · ${r.rule}` : ''}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 hidden md:table-cell">
                        {r.proc ? (
                          <Badge variant="outline" className="font-mono">
                            {r.proc}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3">
                        <Badge variant={r.route.variant}>{r.route.label}</Badge>
                      </td>

                      <td className="py-2.5 px-3 font-mono tabular-nums text-muted-foreground hidden sm:table-cell whitespace-nowrap">
                        {formatBytes(r.download)} / {formatBytes(r.upload)}
                      </td>

                      <td
                        className="py-2.5 px-3.5 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Button variant="outline" size="xs" onClick={() => setInspected(r)}>
                          <SlidersHorizontal className="h-3 w-3" />
                          分流检查
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* ---- Right-Side shadcn Sheet Connection Inspector ---- */}
      <Sheet
        open={!!inspected}
        onClose={() => setInspected(null)}
        title={inspected?.host ?? '连接检查器'}
        subtitle={inspected?.active ? '活动套接字 · 实时捕获' : '近期已完成连接'}
      >
        {inspected && (
          <div className="space-y-4 text-xs">
            <div className="rounded-xl border border-border bg-card divide-y divide-border">
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="text-muted-foreground">当前分流去向</span>
                <Badge variant={inspected.route.variant}>{inspected.route.label}</Badge>
              </div>
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="text-muted-foreground">目标地址</span>
                <span className="font-mono select-text">
                  {inspected.dstIp ? `${inspected.dstIp}:${inspected.dstPort}` : `:${inspected.dstPort}`} ({inspected.network})
                </span>
              </div>
              <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                <span className="text-muted-foreground shrink-0">发起进程</span>
                <span className="font-mono text-right break-all select-text">
                  {inspected.procPath || inspected.proc || '系统隧道 / 未知'}
                </span>
              </div>
              <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                <span className="text-muted-foreground shrink-0">命中规则</span>
                <span className="font-mono text-right break-all select-text">
                  {inspected.rule || '-'}
                </span>
              </div>
              <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                <span className="text-muted-foreground shrink-0">节点链路</span>
                <span className="font-mono text-right break-all">
                  {(inspected.chains ?? []).slice().reverse().join(' → ') || '-'}
                </span>
              </div>
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="text-muted-foreground">累计流量</span>
                <span className="font-mono">
                  ↓ {formatBytes(inspected.download)} · ↑ {formatBytes(inspected.upload)}
                </span>
              </div>
            </div>

            {inspected.isDomain ? (
              <div className="space-y-3 pt-1">
                <div className="font-semibold text-foreground">一键调整该域名分流（保存后实时热生效）</div>

                {profile.exits.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-muted-foreground">锁定到哪条独享出口：</label>
                    <Select
                      value={pinTarget}
                      onChange={(e) => setPinTarget(e.target.value)}
                      className="w-full"
                    >
                      <option value="active">
                        跟随当前主出口 ({curExit?.name ?? '独享出口'})
                      </option>
                      {profile.exits.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          永久固定：{ex.name} ({ex.expectedIp || ex.node.server})
                        </option>
                      ))}
                    </Select>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2">
                  {profile.exits.length > 0 && (
                    <>
                      <Button
                        variant="default"
                        disabled={busy}
                        className="justify-start"
                        onClick={() => applyQuickRule(inspected.host, 'exit_exact')}
                      >
                        精确锁定 ={inspected.host} 走独享出口（不影响同级其他子域）
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={busy}
                        className="justify-start"
                        onClick={() => applyQuickRule(inspected.host, 'exit_suffix')}
                      >
                        锁定 {inspected.host} 及旗下所有子域名走独享出口
                      </Button>
                    </>
                  )}
                  <Button
                    variant="outline"
                    disabled={busy}
                    className="justify-start"
                    onClick={() => applyQuickRule(inspected.host, 'direct')}
                  >
                    设为国内强制直连（跳过代理）
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    className="justify-start"
                    onClick={() => applyQuickRule(inspected.host, 'airport')}
                  >
                    加入「按需分流」走机场直出名单
                  </Button>
                  {(customRuleStatus.pinned.has(inspected.host.toLowerCase()) ||
                    customRuleStatus.direct.has(inspected.host.toLowerCase()) ||
                    customRuleStatus.airport.has(inspected.host.toLowerCase())) && (
                    <Button
                      variant="destructive"
                      disabled={busy}
                      className="justify-start"
                      onClick={() => applyQuickRule(inspected.host, 'remove')}
                    >
                      移除该域名的自定义分流规则
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-muted-foreground">
                该连接为纯 IP 套接字（未嗅探到 TLS SNI 或 HTTP Host 域名），由内置 GeoIP 规则自动路由。
              </p>
            )}
          </div>
        )}
      </Sheet>
    </div>
  );
}
