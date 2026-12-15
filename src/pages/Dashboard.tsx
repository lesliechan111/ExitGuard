import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  Copy,
  Gauge,
  Link2,
  Lock,
  Plus,
  Shield,
  ShieldAlert,
  Trash2,
  Zap,
} from 'lucide-react';
import { describeDomainRule, normalizeRuleInput, type DomainMatchKind } from '../core/domainRule';
import { AIRPORT_PRESETS, resolveAirportDomains } from '../core/presets';
import type { OverseasMode } from '../core/types';
import { api, errMsg } from '../lib/api';
import { activeExit, allRelayNodes, checkReady, formatBytes, type PinnedDomain } from '../lib/profile';
import { useStore } from '../lib/store';
import { buildTerminalProxyCmd, cn } from '../lib/utils';
import { LiveTopologyBeam, type BeamPhase } from '../components/LiveTopologyBeam';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  Input,
  Select,
  Switch,
  Textarea,
} from '../components/ui/primitives';

function phaseOf(
  running: boolean,
  mode: OverseasMode,
  state?: string,
  lockdown?: boolean,
  hasError?: boolean,
): BeamPhase {
  if (!running) return hasError ? 'error' : 'off';
  if (state === 'checking') return 'checking';
  if (mode === 'airport') {
    return state === 'unreachable' ? 'blocked' : state === 'ok' ? 'ok' : 'checking';
  }
  if (lockdown || state === 'mismatch' || state === 'unreachable') return 'blocked';
  if (state === 'ok') return 'ok';
  return 'checking';
}

export function Toggle({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return <Switch checked={checked} onChange={onChange} disabled={disabled} />;
}

export default function Dashboard({ go }: { go: (page: string) => void }) {
  const {
    profile,
    update,
    status,
    info,
    busy,
    connectWith,
    disconnect,
    selectExit,
    setOverseasMode,
    setKillSwitch,
    clash,
    toast,
  } = useStore();

  const running = !!status?.running;
  const exit = status?.exit;
  const mode = profile.overseasMode;
  const curExit = activeExit(profile);
  const phase = phaseOf(running, mode, exit?.state, exit?.lockdown, !!status?.last_error);
  const nodes = allRelayNodes(profile);
  const ready = checkReady(profile);
  const usesRelay = mode === 'airport' || mode === 'ai_split' || curExit?.relayMode !== 'none';

  const [traffic, setTraffic] = useState<{ up: number; down: number; conns: number } | null>(null);
  const [rate, setRate] = useState<{ up: number; down: number } | null>(null);
  const lastSample = useRef<{ up: number; down: number; t: number } | null>(null);
  const [relayNow, setRelayNow] = useState<string | null>(null);
  const [delays, setDelays] = useState<Record<string, number>>({});
  const [testingDelays, setTestingDelays] = useState(false);
  const [conflicts, setConflicts] = useState<string[]>([]);

  const [relayDialogOpen, setRelayDialogOpen] = useState(false);
  const [pinnedDialogOpen, setPinnedDialogOpen] = useState(false);
  const [showCustomAirport, setShowCustomAirport] = useState(false);
  const [customAirportText, setCustomAirportText] = useState(() => (profile.airportDomains ?? []).join('\n'));
  const [splitDirty, setSplitDirty] = useState(false);

  const [newPinnedDomain, setNewPinnedDomain] = useState('');
  const [newPinnedMatch, setNewPinnedMatch] = useState<'suffix' | 'exact' | 'keyword'>('exact');
  const [newPinnedTarget, setNewPinnedTarget] = useState<string>('active');

  useEffect(() => {
    setCustomAirportText((profile.airportDomains ?? []).join('\n'));
  }, [profile.airportDomains]);

  useEffect(() => {
    const check = () => api.conflicts().then(setConflicts).catch(() => {});
    check();
    const t = window.setInterval(check, 8000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!running) {
      setTraffic(null);
      setRate(null);
      lastSample.current = null;
      setRelayNow(null);
      return;
    }
    let alive = true;
    const tick = async () => {
      try {
        const c = await clash<any>('GET', '/connections');
        if (alive) {
          const up = c.uploadTotal ?? 0;
          const down = c.downloadTotal ?? 0;
          const now = performance.now();
          const prev = lastSample.current;
          if (prev && now > prev.t) {
            const dt = (now - prev.t) / 1000;
            setRate({
              up: Math.max(0, (up - prev.up) / dt),
              down: Math.max(0, (down - prev.down) / dt),
            });
          }
          lastSample.current = { up, down, t: now };
          setTraffic({
            up,
            down,
            conns: c.connections?.length ?? 0,
          });
        }
        if (usesRelay && nodes.length > 0) {
          const r = await clash<any>('GET', '/proxies/relay');
          const auto = r.now === 'relay-auto' ? (await clash<any>('GET', '/proxies/relay-auto')).now : null;
          if (alive) setRelayNow(auto ? `自动 · ${auto}` : r.now);
        } else if (alive) {
          setRelayNow(null);
        }
      } catch {
        /* core starting */
      }
    };
    tick();
    const t = window.setInterval(tick, 1500);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [running, clash, usesRelay, nodes.length]);

  const helperOk = !!info?.reachable;
  const helperOutdated = !!(info?.reachable && info.version && info.version !== info.bundled_version);

  const selectRelay = async (name: string) => {
    update((p) => ({ ...p, relaySelected: name }));
    if (running && usesRelay) {
      try {
        await clash('PUT', '/proxies/relay', { name: name === 'auto' ? 'relay-auto' : name });
        toast(mode === 'airport' ? '已切换机场出口节点' : '已切换前置跳板节点');
      } catch (e) {
        toast(errMsg(e));
      }
    }
  };

  const testDelays = async () => {
    if (!running) return toast('请先启动连接后再测速');
    setTestingDelays(true);
    try {
      const results: Record<string, number> = {};
      await Promise.all(
        nodes.slice(0, 60).map(async (n) => {
          try {
            const r = await clash<any>(
              'GET',
              `/proxies/${encodeURIComponent(n.name)}/delay?url=${encodeURIComponent('https://cp.cloudflare.com/generate_204')}&timeout=5000`,
            );
            results[n.name] = r.delay;
          } catch {
            results[n.name] = -1;
          }
        }),
      );
      setDelays(results);
    } finally {
      setTestingDelays(false);
    }
  };

  const pinCurrentIp = async () => {
    if (!curExit) return;
    try {
      await api.helper({ cmd: 'pin_exit', ip: exit?.observed ?? null });
      const newIp = exit?.observed ?? curExit.expectedIp;
      update((p) => ({
        ...p,
        exits: p.exits.map((e) => (e.id === curExit.id ? { ...e, expectedIp: newIp } : e)),
      }));
      toast(`已将 ${newIp} 绑定到「${curExit.name}」`);
    } catch (e) {
      toast(errMsg(e));
    }
  };

  const copyEnv = async () => {
    await navigator.clipboard.writeText(buildTerminalProxyCmd(profile.ports.mixed));
    toast(`已复制终端代理命令 (127.0.0.1:${profile.ports.mixed})`);
  };

  const relayLabel = relayNow ?? (profile.relaySelected === 'auto' ? '自动选择最快' : profile.relaySelected);
  const activePresets = new Set(profile.airportPresets ?? []);
  const totalBypassDomains = resolveAirportDomains(profile.airportPresets, profile.airportDomains);
  const selectedPresetLabels = AIRPORT_PRESETS.filter((p) => activePresets.has(p.id)).map((p) => p.shortLabel);
  if ((profile.airportDomains?.length ?? 0) > 0) {
    selectedPresetLabels.push(`+${profile.airportDomains.length} 自定义`);
  }
  const splitSummary = selectedPresetLabels.length
    ? `${selectedPresetLabels.join(' · ')}（共 ${totalBypassDomains.length} 条）`
    : '未勾选分流项';

  const togglePreset = async (id: string) => {
    const next = activePresets.has(id)
      ? (profile.airportPresets ?? []).filter((x) => x !== id)
      : [...(profile.airportPresets ?? []), id];
    const nextProfile = { ...profile, airportPresets: next };
    update(() => nextProfile);
    if (running && mode === 'ai_split') {
      await connectWith(nextProfile);
    }
  };

  const applyCustomSplit = async () => {
    const customList = Array.from(
      new Set(
        customAirportText
          .split(/[\n,]/)
          .map((s) => normalizeRuleInput(s))
          .filter(Boolean),
      ),
    );
    const nextProfile = { ...profile, airportDomains: customList };
    update(() => nextProfile);
    setSplitDirty(false);
    if (running) {
      await connectWith(nextProfile);
      toast('机场直出分流已更新并实时生效');
    } else {
      toast('分流配置已保存');
    }
  };

  const pinnedList: PinnedDomain[] = profile.pinnedDomains ?? [];

  const applyPinnedList = async (nextList: PinnedDomain[], msg: string) => {
    const nextProfile = {
      ...profile,
      pinnedDomains: nextList,
      exitDomains: nextList.map((x) => x.domain),
    };
    update(() => nextProfile);
    if (running) {
      await connectWith(nextProfile);
      toast(`${msg}（已实时生效）`);
    } else {
      toast(msg);
    }
  };

  const addPinnedDomains = async () => {
    const items = newPinnedDomain
      .split(/[\s,;\n]+/)
      .map((raw) => {
        const t = raw.trim();
        if (!t) return '';
        if (/^(?:=|full:|domain:|keyword:|suffix:)/i.test(t) || t.includes('*')) {
          return normalizeRuleInput(t);
        }
        if (newPinnedMatch === 'exact') return normalizeRuleInput(`=${t}`);
        if (newPinnedMatch === 'keyword') return normalizeRuleInput(`*${t}*`);
        return normalizeRuleInput(t);
      })
      .filter(Boolean);
    if (items.length === 0) return toast('请输入域名，例如 api.weixin.qq.com');
    const map = new Map(pinnedList.map((x) => [x.domain.toLowerCase(), x]));
    for (const domain of items) {
      map.set(domain.toLowerCase(), { domain, exitId: newPinnedTarget });
    }
    setNewPinnedDomain('');
    await applyPinnedList(Array.from(map.values()), `已添加 ${items.length} 条白名单锁定规则`);
  };

  const changePinnedMatch = async (oldDomain: string, nextKind: DomainMatchKind) => {
    const baseHost = oldDomain.replace(/^=/, '').replace(/^\*+|\*+$/g, '');
    if (!baseHost) return;
    const updated =
      nextKind === 'exact'
        ? normalizeRuleInput(`=${baseHost}`)
        : nextKind === 'keyword'
          ? normalizeRuleInput(`*${baseHost}*`)
          : normalizeRuleInput(baseHost);
    if (!updated || updated === oldDomain) return;
    const seen = new Set<string>();
    const next: PinnedDomain[] = [];
    for (const item of pinnedList) {
      const dom = item.domain === oldDomain ? updated : item.domain;
      if (seen.has(dom)) continue;
      seen.add(dom);
      next.push({ ...item, domain: dom });
    }
    await applyPinnedList(next, `已切换为${describeDomainRule(updated).label}`);
  };

  const changePinnedTarget = async (domain: string, exitId: string) => {
    const next = pinnedList.map((x) => (x.domain === domain ? { ...x, exitId } : x));
    await applyPinnedList(next, `已更新 ${domain} 的出口绑定`);
  };

  const removePinnedDomain = async (domain: string) => {
    const next = pinnedList.filter((x) => x.domain !== domain);
    await applyPinnedList(next, `已移除 ${domain}`);
  };

  const displayExitIp =
    mode === 'airport'
      ? exit?.observed || '机场动态出网'
      : exit?.observed || curExit?.expectedIp || curExit?.node.server || '未配置';

  return (
    <div className="space-y-4">
      {/* System Alerts */}
      {!running && !ready.ok && ready.target && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5 text-xs text-foreground flex items-center justify-between gap-3">
          <span>
            连接准备：当前模式下还需先 <b>{ready.label}</b>，完成后即可点击右上角「一键保护」启动隧道。
          </span>
          <Button variant="default" size="xs" onClick={() => go(ready.target!)}>
            去{ready.label}
          </Button>
        </div>
      )}

      {!running && (status?.kill_switch_active || status?.dns_override) && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-400 flex items-center justify-between gap-3">
          <span>
            内核意外退出，连接期断网防泄漏仍在拦截非隧道流量以防裸连。可点击右上角重新连接，或解除阻断恢复直连网络。
          </span>
          <Button variant="outline" size="xs" disabled={busy} onClick={disconnect}>
            恢复直连网络
          </Button>
        </div>
      )}

      {helperOutdated && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-500 flex items-center justify-between gap-3">
          <span>
            系统守护服务有重要安全更新（v{info?.version} → v{info?.bundled_version}：修复 macOS 系统升级/重启设置助理卡 Wi-Fi 并增强开机 DNS 自愈），请覆盖安装。
          </span>
          <Button variant="default" size="xs" onClick={() => go('settings')}>
            去覆盖安装
          </Button>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-500 flex items-center gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            检测到 <b>{conflicts.join('、')}</b> 正在运行。多个 VPN/TUN 同时开启会争抢路由与 DNS，请先关闭它们的连接。
          </span>
        </div>
      )}

      {(phase === 'blocked' || phase === 'error') && (exit?.message || status?.last_error) && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-400 flex items-start gap-2.5">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1 flex-1 min-w-0">
            <div className="font-semibold">
              {phase === 'error' ? '内核异常退出（防泄漏保护持续生效）' : '零回落阻断保护已触发'}
            </div>
            <div className="text-rose-300/90 break-words">{exit?.message || status?.last_error}</div>
          </div>
        </div>
      )}

      {/* ---- ROW 1: shadcn-admin 4-Column KPI Metric Cards ---- */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{mode === 'airport' ? '当前机场出网 IP' : '锁定独享出口 IP'}</span>
            {phase === 'ok' ? (
              <Badge variant="success">{mode === 'airport' ? '已连通' : '已锁定'}</Badge>
            ) : phase === 'blocked' || phase === 'error' ? (
              <Badge variant="destructive">已阻断</Badge>
            ) : phase === 'checking' ? (
              <Badge variant="warning">核验中</Badge>
            ) : (
              <Badge variant="secondary">未连接</Badge>
            )}
          </div>
          <div className="text-lg font-bold font-mono tabular-nums truncate">{displayExitIp}</div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="truncate">
              {mode === 'airport' ? '直连机场（不锁定 IP）' : curExit?.name || '点击添加独享出口'}
            </span>
            {mode !== 'airport' && running && exit?.observed && (
              <button
                type="button"
                onClick={pinCurrentIp}
                className="text-primary hover:underline cursor-pointer shrink-0 ml-1"
              >
                重锁此 IP
              </button>
            )}
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>前置跳板与中转</span>
            <Zap className="h-3.5 w-3.5 text-blue-500" />
          </div>
          <div className="text-base font-bold truncate">
            {!usesRelay ? '直连落地（无跳板）' : nodes.length === 0 ? '未导入订阅' : relayLabel}
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{usesRelay ? `共 ${nodes.length} 个可用跳板` : `协议 ${curExit?.node.protocol ?? '-'}`}</span>
            {usesRelay && nodes.length > 0 && (
              <button
                type="button"
                onClick={() => setRelayDialogOpen(true)}
                className="text-primary hover:underline cursor-pointer"
              >
                切换 / 测速
              </button>
            )}
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>系统防泄漏与 DNS</span>
            <Lock className="h-3.5 w-3.5 text-primary" />
          </div>
          <div className="text-base font-bold">
            {profile.dnsMode === 'fakeip' ? 'Fake-IP 极速模式' : '真实远端 DoH'}
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              pf 断网保护：{status?.kill_switch_active ? '已挂载生效' : status?.kill_switch ? '随连接启动' : '未开启'}
            </span>
            <button
              type="button"
              onClick={() => go('diagnostics')}
              className="text-primary hover:underline cursor-pointer"
            >
              一键体检 ›
            </button>
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>实时速率与连接</span>
            <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
          </div>
          <div className="flex items-baseline gap-3 font-mono tabular-nums">
            <span className="text-lg font-bold text-primary">↓ {running ? `${formatBytes(rate?.down ?? 0)}/s` : '-'}</span>
            <span className="text-sm font-semibold text-blue-500">↑ {running ? `${formatBytes(rate?.up ?? 0)}/s` : '-'}</span>
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground font-mono">
            <span className="truncate">
              累计 ↓{formatBytes(traffic?.down)} ↑{formatBytes(traffic?.up)} · {traffic?.conns ?? 0} 连接
            </span>
            <button
              type="button"
              onClick={() => go('connections')}
              className="text-primary hover:underline cursor-pointer font-sans"
            >
              连接明细 ›
            </button>
          </div>
        </Card>
      </div>

      {/* ---- ROW 2: SVG AnimatedBeam Live Multi-Branch Topology Canvas ---- */}
      <LiveTopologyBeam
        running={running}
        phase={phase}
        mode={mode}
        usesRelay={usesRelay}
        relayLabel={nodes.length === 0 ? '点击添加机场订阅' : relayLabel}
        relayDelayMs={exit?.relay_delay_ms}
        exitName={curExit?.name ?? '独享出口'}
        exitIp={displayExitIp}
        exitProto={curExit?.node.protocol}
        fault={exit?.fault}
        pinnedCount={pinnedList.length}
        firstPinnedDomain={pinnedList[0]?.domain}
        splitActiveCount={selectedPresetLabels.length}
        splitSummary={splitSummary}
        onClickRelay={() => (nodes.length > 0 ? setRelayDialogOpen(true) : go('nodes'))}
        onClickExit={() => go('exit')}
        onClickPinned={() => setPinnedDialogOpen(true)}
        onClickSplit={() => {
          if (mode !== 'ai_split') void setOverseasMode('ai_split');
        }}
      />

      {/* ---- ROW 3: Widescreen 7:5 Control Matrix ---- */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left 7 Cols: Mode/Exit Quick Switch + Conditional Split Bypass Matrix */}
        <div className="lg:col-span-7 flex flex-col gap-4">
          {mode === 'ai_split' && (
            <Card>
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <span>按需走「机场直出」的大流量服务</span>
                    <Badge variant="info">蓝色流光支路</Badge>
                  </CardTitle>
                  <p className="text-xs text-muted-foreground mt-1">
                    未点亮的所有海外服务（Claude、ChatGPT、Google 账号、未知新站）默认全部锁死独享出口 IP
                  </p>
                </div>
                <Button variant="outline" size="xs" onClick={() => setShowCustomAirport((v) => !v)}>
                  {showCustomAirport
                    ? '收起自定义'
                    : `自定义域名${profile.airportDomains?.length ? ` (${profile.airportDomains.length})` : ''}`}
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {AIRPORT_PRESETS.map((p) => {
                    const on = activePresets.has(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        disabled={busy}
                        onClick={() => togglePreset(p.id)}
                        className={cn(
                          'rounded-lg border p-2.5 text-left transition-all cursor-pointer flex items-start gap-2.5',
                          on
                            ? 'border-primary/60 bg-primary/8 text-foreground'
                            : 'border-border bg-background hover:bg-accent/50 text-muted-foreground',
                        )}
                      >
                        <span
                          className={cn(
                            'mt-0.5 h-4 w-4 rounded flex items-center justify-center border shrink-0',
                            on ? 'bg-primary border-primary text-primary-foreground' : 'border-input',
                          )}
                        >
                          {on && <Check className="h-3 w-3 stroke-[2.5]" />}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-foreground truncate">{p.label}</div>
                          <div className="text-[11px] text-muted-foreground leading-snug mt-0.5 line-clamp-1">
                            {p.hint}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {showCustomAirport && (
                  <div className="space-y-2 pt-2 border-t border-border">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">
                        每行一个（支持 <code>mega.nz</code> 含子域、<code>=exact.com</code> 精确、<code>*speedtest*</code> 模糊）：
                      </span>
                      {splitDirty && (
                        <Button variant="default" size="xs" disabled={busy} onClick={applyCustomSplit}>
                          {running ? '保存并实时生效' : '保存'}
                        </Button>
                      )}
                    </div>
                    <Textarea
                      rows={3}
                      className="font-mono text-xs"
                      placeholder={'youtube.com\n*speedtest*'}
                      value={customAirportText}
                      onChange={(e) => {
                        setCustomAirportText(e.target.value);
                        setSplitDirty(true);
                      }}
                    />
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Dedicated Exits Quick Switch List (stretches to match the right column height) */}
          <Card className="flex-1 flex flex-col">
            <CardHeader>
              <div>
                <CardTitle>独享出口快速切换</CardTitle>
                <p className="text-xs text-muted-foreground mt-1">
                  每条出口独立记忆锁定 IP，仅手动点选时断流重验，掉线绝不自动乱跳
                </p>
              </div>
              <Button variant="outline" size="xs" onClick={() => go('exit')}>
                <Plus className="h-3.5 w-3.5" />
                管理 / 新增
              </Button>
            </CardHeader>
            <CardContent className="flex-1 flex flex-col gap-3">
              {profile.exits.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-5 text-center space-y-2">
                  <p className="text-xs text-muted-foreground">
                    尚未添加独享出口（若仅需使用机场节点，可在右上角切换为「直连机场」模式）。
                  </p>
                  <Button variant="default" size="sm" onClick={() => go('exit')}>
                    <Plus className="h-3.5 w-3.5" />
                    添加第一条独享出口
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {profile.exits.map((item) => {
                    const active = curExit?.id === item.id && mode !== 'airport';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          await selectExit(item.id);
                          if (mode === 'airport') await setOverseasMode('exit');
                        }}
                        className={cn(
                          'rounded-lg border p-3 text-left transition-all cursor-pointer flex items-center justify-between gap-2',
                          active
                            ? 'border-primary bg-primary/8 shadow-2xs'
                            : 'border-border bg-background hover:bg-accent/50',
                        )}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                'h-2 w-2 rounded-full shrink-0',
                                active ? 'bg-primary' : 'bg-muted-foreground/40',
                              )}
                            />
                            <span className="text-xs font-semibold truncate">{item.name}</span>
                          </div>
                          <div className="font-mono text-[11.5px] text-muted-foreground truncate pl-3.5">
                            {item.expectedIp || item.node.server}
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <Badge variant={active ? 'success' : 'secondary'}>{item.node.protocol}</Badge>
                          <span className="text-[10.5px] text-muted-foreground">
                            {item.relayMode === 'airport' ? '经跳板' : '直连'}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Live exit health strip: fills remaining height with useful telemetry instead of blank space */}
              {profile.exits.length > 0 && (
                <div className="mt-auto pt-3 border-t border-border space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-foreground">出口实时体征</span>
                    <span className="text-muted-foreground">
                      {mode === 'airport'
                        ? '直连机场模式 · 不校验独享 IP'
                        : running
                          ? `每 ${profile.checkInterval}s 自动校验落地 IP`
                          : '连接后开始校验'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      {
                        k: '锁定 IP',
                        v: mode === 'airport' ? '-' : curExit?.expectedIp || exit?.expected || '首次连接自动锁定',
                        mono: true,
                      },
                      {
                        k: '实际落地',
                        v: running ? exit?.observed || '探测中…' : '-',
                        mono: true,
                        tone:
                          running && exit?.observed
                            ? exit.state === 'ok'
                              ? 'text-primary'
                              : exit.state === 'mismatch'
                                ? 'text-rose-400'
                                : ''
                            : '',
                      },
                      {
                        k: '跳板延迟',
                        v: !usesRelay ? '直连' : exit?.relay_delay_ms ? `${exit.relay_delay_ms} ms` : '-',
                        mono: true,
                      },
                      {
                        k: '上次校验',
                        v: exit?.last_check
                          ? new Date(
                              exit.last_check > 1e12 ? exit.last_check : exit.last_check * 1000,
                            ).toLocaleTimeString('zh-CN', { hour12: false })
                          : '-',
                        mono: true,
                      },
                    ].map((s) => (
                      <div key={s.k} className="rounded-lg border border-border bg-background px-2.5 py-2 min-w-0">
                        <div className="text-[11px] text-muted-foreground">{s.k}</div>
                        <div
                          className={cn(
                            'text-xs font-semibold truncate mt-0.5',
                            s.mono && 'font-mono tabular-nums',
                            (s as { tone?: string }).tone,
                          )}
                          title={String(s.v)}
                        >
                          {s.v}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
                    <span className="truncate">
                      {mode === 'exit'
                        ? '当前：全部海外流量锁死选中出口，出口异常即阻断、绝不回落共享 IP'
                        : mode === 'ai_split'
                          ? '当前：默认海外走独享，仅勾选的大流量服务走机场'
                          : '当前：全部海外走机场，点选任一出口即可切回独享模式'}
                    </span>
                    {mode !== 'airport' && running && exit?.observed && exit.observed !== curExit?.expectedIp && (
                      <button
                        type="button"
                        onClick={pinCurrentIp}
                        className="text-primary hover:underline cursor-pointer shrink-0"
                      >
                        重锁此 IP
                      </button>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right 5 Cols: Security Switches + Pinned Whitelist Rules */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          <Card className="divide-y divide-border overflow-hidden">
            <div className="px-4 py-3 flex items-center justify-between">
              <span className="text-[13.5px] font-semibold flex items-center gap-2">
                <Shield className="h-4 w-4 text-primary" />
                <span>系统级防线状态</span>
              </span>
              <Button variant="ghost" size="xs" onClick={copyEnv}>
                <Copy className="h-3 w-3" />
                复制终端代理
              </Button>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-medium flex items-center gap-1.5">
                  <span>macOS pf 防火墙断网保护 (Kill Switch)</span>
                  {status?.kill_switch_active ? (
                    <Badge variant="success">已挂载</Badge>
                  ) : status?.kill_switch ? (
                    <Badge variant="secondary">随连接启用</Badge>
                  ) : null}
                </div>
                <div className="text-[11.5px] text-muted-foreground">
                  连接期间生效（内核崩溃仍锁死防裸连）；主动断开或系统更新重启时自动放行 Wi-Fi
                </div>
              </div>
              <Switch checked={!!status?.kill_switch} disabled={!helperOk} onChange={setKillSwitch} />
            </div>

            <div className="px-4 py-2.5 flex items-center justify-between text-xs">
              <span className="text-muted-foreground">系统 DNS 与国内加速</span>
              <span className="font-medium text-primary">
                {status?.dns_override
                  ? profile.dnsMode === 'fakeip'
                    ? '已接管 · Fake-IP + DNSPod'
                    : '已接管 · 真实 DoH + DNSPod'
                  : '待机中'}
              </span>
            </div>

            <div className="px-4 py-2.5 flex items-center justify-between text-xs">
              <span className="text-muted-foreground">公网 IPv6 / 海外 QUIC</span>
              <span className="font-medium">
                {running ? (mode === 'airport' ? 'IPv6 已封堵 · QUIC 随节点' : '已全局封堵防泄漏') : '-'}
              </span>
            </div>
          </Card>

          {/* Pinned Whitelist Domains Card */}
          <Card className="flex-1">
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Link2 className="h-4 w-4 text-purple-400" />
                  <span>白名单域名强制锁出口</span>
                  {pinnedList.length > 0 && <Badge variant="violet">{pinnedList.length}</Badge>}
                </CardTitle>
                <p className="text-xs text-muted-foreground mt-1">
                  支持 <code>=api.weixin.qq.com</code> 精确锁定固定出口，不影响微信图片国内直连
                </p>
              </div>
              <Button variant="outline" size="xs" onClick={() => setPinnedDialogOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                管理
              </Button>
            </CardHeader>
            <CardContent className="space-y-2">
              {pinnedList.length === 0 ? (
                <button
                  type="button"
                  onClick={() => setPinnedDialogOpen(true)}
                  className="w-full rounded-lg border border-dashed border-border py-3 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground cursor-pointer"
                >
                  + 添加需要强制走固定独享出口的白名单域名…
                </button>
              ) : (
                <div className="space-y-1.5">
                  {pinnedList.slice(0, 4).map((item) => {
                    const desc = describeDomainRule(item.domain);
                    const targetExit = profile.exits.find((e) => e.id === item.exitId);
                    return (
                      <div
                        key={item.domain}
                        className="rounded-lg border border-border bg-background px-2.5 py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex items-center gap-1.5">
                          <code className="font-mono font-semibold truncate">{desc.display}</code>
                          <Badge variant={desc.kind === 'exact' ? 'violet' : 'secondary'}>
                            {desc.label}
                          </Badge>
                        </div>
                        <span className="text-muted-foreground truncate shrink-0 max-w-[130px]">
                          {targetExit ? `固定: ${targetExit.name}` : '跟随主出口'}
                        </span>
                      </div>
                    );
                  })}
                  {pinnedList.length > 4 && (
                    <button
                      type="button"
                      onClick={() => setPinnedDialogOpen(true)}
                      className="text-xs text-primary hover:underline cursor-pointer"
                    >
                      查看全部 {pinnedList.length} 条白名单规则 ›
                    </button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* ---- DIALOG 1: Airport Relay Quick Selector & Speedtest ---- */}
      <Dialog
        open={relayDialogOpen}
        onClose={() => setRelayDialogOpen(false)}
        title={mode === 'airport' ? '选择机场出口节点' : '选择前置机场跳板'}
        description="默认自动选择延迟最低的可用节点；手动固定单个节点也可秒级热切换。"
        maxWidth="max-w-xl"
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">共 {nodes.length} 个已导入节点</span>
            <Button variant="secondary" size="xs" disabled={!running || testingDelays} onClick={testDelays}>
              <Gauge className="h-3.5 w-3.5" />
              {testingDelays ? '并发测速中…' : '并发测速'}
            </Button>
          </div>
          <div className="max-h-80 overflow-y-auto space-y-1 pr-1">
            <button
              type="button"
              onClick={() => selectRelay('auto')}
              className={cn(
                'w-full rounded-lg border px-3 py-2 text-left text-xs flex items-center justify-between cursor-pointer',
                profile.relaySelected === 'auto'
                  ? 'border-primary bg-primary/10 font-semibold'
                  : 'border-border bg-background hover:bg-accent/50',
              )}
            >
              <span>自动选择（实时最低延迟容灾）</span>
              <Badge variant="success">推荐</Badge>
            </button>
            {nodes.map((n) => {
              const d = delays[n.name];
              const active = profile.relaySelected === n.name;
              return (
                <button
                  key={n.name}
                  type="button"
                  onClick={() => selectRelay(n.name)}
                  className={cn(
                    'w-full rounded-lg border px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer',
                    active
                      ? 'border-primary bg-primary/10 font-semibold'
                      : 'border-border bg-background hover:bg-accent/50',
                  )}
                >
                  <span className="truncate">{n.name}</span>
                  <span className="flex items-center gap-2 shrink-0">
                    <Badge variant="secondary">{n.protocol}</Badge>
                    {d !== undefined && (
                      <span
                        className={cn(
                          'font-mono text-xs tabular-nums',
                          d < 0 ? 'text-rose-500' : d < 260 ? 'text-emerald-500' : 'text-amber-500',
                        )}
                      >
                        {d < 0 ? '超时' : `${d}ms`}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </Dialog>

      {/* ---- DIALOG 2: Pinned Whitelist Domain Rules Manager ---- */}
      <Dialog
        open={pinnedDialogOpen}
        onClose={() => setPinnedDialogOpen(false)}
        title="指定域名强制走独享出口"
        description="优先级高于国内外常规分流。选「仅精确域名」只锁定该主机本身（如 api.weixin.qq.com），绝不拖慢同级微信图片域名。"
        maxWidth="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <Select
              value={newPinnedMatch}
              onChange={(e) => setNewPinnedMatch(e.target.value as 'suffix' | 'exact' | 'keyword')}
              className="w-32 shrink-0"
            >
              <option value="exact">仅精确域名 (=)</option>
              <option value="suffix">含所有子域名</option>
              <option value="keyword">关键词模糊 (*)</option>
            </Select>
            <Input
              className="font-mono flex-1"
              placeholder={
                newPinnedMatch === 'exact'
                  ? '如 api.weixin.qq.com（不影响 mp.weixin.qq.com）'
                  : '输入域名，回车立即添加'
              }
              value={newPinnedDomain}
              onChange={(e) => setNewPinnedDomain(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void addPinnedDomains();
              }}
            />
            <Select
              value={newPinnedTarget}
              onChange={(e) => setNewPinnedTarget(e.target.value)}
              className="w-48 shrink-0"
            >
              <option value="active">跟随当前主出口</option>
              {profile.exits.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  固定: {ex.name}
                </option>
              ))}
            </Select>
            <Button
              variant="default"
              disabled={busy || profile.exits.length === 0}
              onClick={addPinnedDomains}
            >
              {running ? '添加并生效' : '添加'}
            </Button>
          </div>

          {pinnedList.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground">
              暂无锁定域名规则
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-border rounded-lg border border-border">
              {pinnedList.map((item) => {
                const desc = describeDomainRule(item.domain);
                const missingTarget =
                  item.exitId !== 'active' && !profile.exits.some((e) => e.id === item.exitId);
                return (
                  <div
                    key={item.domain}
                    className="px-3 py-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs bg-background"
                  >
                    <code className="font-mono font-semibold flex-1 min-w-[140px] truncate">
                      {desc.display}
                    </code>
                    <Select
                      value={desc.kind}
                      disabled={busy}
                      onChange={(e) => changePinnedMatch(item.domain, e.target.value as DomainMatchKind)}
                      className="h-7 text-xs w-32"
                    >
                      <option value="exact">仅精确域名</option>
                      <option value="suffix">含子域名</option>
                      <option value="keyword">关键词模糊</option>
                      {desc.kind === 'regex' && (
                        <option value="regex" disabled>
                          通配符模糊
                        </option>
                      )}
                    </Select>
                    <Select
                      value={missingTarget ? 'active' : item.exitId}
                      disabled={busy}
                      onChange={(e) => changePinnedTarget(item.domain, e.target.value)}
                      className="h-7 text-xs w-44"
                    >
                      <option value="active">跟随当前主出口</option>
                      {profile.exits.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          固定: {ex.name} ({ex.expectedIp || ex.node.server})
                        </option>
                      ))}
                    </Select>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() => removePinnedDomain(item.domain)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
