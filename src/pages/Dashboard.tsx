import { useEffect, useState } from 'react';
import { useStore } from '../lib/store';
import { activeExit, allRelayNodes, checkReady, formatBytes, type PinnedDomain } from '../lib/profile';
import { describeDomainRule, normalizeRuleInput, type DomainMatchKind } from '../core/domainRule';
import { AIRPORT_PRESETS, resolveAirportDomains } from '../core/presets';
import { api, errMsg } from '../lib/api';
import type { OverseasMode } from '../core/types';

type Phase = 'off' | 'checking' | 'ok' | 'blocked' | 'error';

function phaseOf(
  running: boolean,
  mode: OverseasMode,
  state?: string,
  lockdown?: boolean,
  hasError?: boolean,
): Phase {
  if (!running) return hasError ? 'error' : 'off';
  if (state === 'checking') return 'checking';
  if (mode === 'airport') {
    return state === 'unreachable' ? 'blocked' : state === 'ok' ? 'ok' : 'checking';
  }
  if (lockdown || state === 'mismatch' || state === 'unreachable') return 'blocked';
  if (state === 'ok') return 'ok';
  return 'checking';
}

function phaseText(phase: Phase, mode: OverseasMode, exitName?: string): { title: string; sub: string } {
  if (phase === 'error') return { title: '内核异常', sub: '断网保护与 DNS 劫持仍然生效' };
  if (mode === 'airport') {
    switch (phase) {
      case 'off':
        return { title: '未连接 · 直连机场', sub: '一键开启后：国内直连，全部海外流量直连机场节点（不经过独享出口）' };
      case 'checking':
        return { title: '正在检测机场连通性…', sub: '系统 DNS 与防泄漏保护已启动' };
      case 'ok':
        return { title: '已保护 · 直连机场', sub: '所有海外流量由机场节点直接出网（省独享出口流量，防 DNS / IPv6 泄漏生效中）' };
      case 'blocked':
        return { title: '机场节点不可达', sub: '当前选中的机场节点无法出网，请在下方切换其他机场节点' };
    }
  }
  if (mode === 'ai_split') {
    switch (phase) {
      case 'off':
        return { title: '未连接 · 按需分流', sub: '一键开启后：默认所有海外走独享出口 IP，仅你勾选的大流量服务走机场' };
      case 'checking':
        return { title: '正在校验独享出口…', sub: '确认出口 IP 无误前，默认走独享出口的海外流量暂不放行' };
      case 'ok':
        return { title: '已保护 · 按需分流', sub: `默认所有海外已锁定在「${exitName ?? '独享出口'}」，仅已勾选服务走机场直出` };
      case 'blocked':
        return { title: '默认海外流量已阻断保护', sub: '独享出口异常，所有未勾选分流的海外服务绝不回落到机场共享 IP' };
    }
  }
  switch (phase) {
    case 'off':
      return { title: '未连接 · 独享出口', sub: '一键开启后：国内直连，海外全部经由当前选中的独享出口 IP' };
    case 'checking':
      return { title: '正在校验出口…', sub: '确认出口 IP 无误前，海外流量暂不放行' };
    case 'ok':
      return { title: '已保护 · 独享出口', sub: `所有海外流量均从锁定的「${exitName ?? '独享出口'}」发出` };
    case 'blocked':
      return { title: '海外流量已阻断', sub: '独享出口异常，宁可不通也绝不回落到其他 IP' };
  }
}

const MODES: { id: OverseasMode; title: string; desc: string }[] = [
  { id: 'exit', title: '全部走独享出口', desc: '所有海外锁死在选中出口 IP' },
  { id: 'ai_split', title: '按需分流走机场', desc: '默认海外走独享 IP，仅勾选项走机场' },
  { id: 'airport', title: '直连机场', desc: '全部海外走机场，不消耗独享流量' },
];

export default function Dashboard({ go }: { go: (page: string) => void }) {
  const {
    profile,
    update,
    status,
    info,
    busy,
    connect,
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
  const hero = phaseText(phase, mode, curExit?.name);
  const nodes = allRelayNodes(profile);
  const ready = checkReady(profile);
  const usesRelay = mode === 'airport' || mode === 'ai_split' || curExit?.relayMode !== 'none';

  const [traffic, setTraffic] = useState<{ up: number; down: number; conns: number } | null>(null);
  const [relayNow, setRelayNow] = useState<string | null>(null);
  const [delays, setDelays] = useState<Record<string, number>>({});
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [showCustomAirport, setShowCustomAirport] = useState(false);
  const [customAirportText, setCustomAirportText] = useState(() => (profile.airportDomains ?? []).join('\n'));
  const [splitDirty, setSplitDirty] = useState(false);
  const [showPinnedAdder, setShowPinnedAdder] = useState(false);
  const [newPinnedDomain, setNewPinnedDomain] = useState('');
  const [newPinnedMatch, setNewPinnedMatch] = useState<'suffix' | 'exact' | 'keyword'>('suffix');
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
      setRelayNow(null);
      return;
    }
    let alive = true;
    const tick = async () => {
      try {
        const c = await clash<any>('GET', '/connections');
        if (alive) setTraffic({ up: c.uploadTotal ?? 0, down: c.downloadTotal ?? 0, conns: c.connections?.length ?? 0 });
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
    const t = window.setInterval(tick, 3000);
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
        toast(mode === 'airport' ? '已切换机场出口节点' : '已切换机场中转节点');
      } catch (e) {
        toast(errMsg(e));
      }
    }
  };

  const testDelays = async () => {
    if (!running) return toast('请先连接');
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
  };

  const pin = async () => {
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

  const relayLabel = relayNow ?? (profile.relaySelected === 'auto' ? '自动选择最快' : profile.relaySelected);
  const activePresets = new Set(profile.airportPresets ?? []);
  const totalBypassDomains = resolveAirportDomains(profile.airportPresets, profile.airportDomains);
  const selectedPresetLabels = AIRPORT_PRESETS.filter((p) => activePresets.has(p.id)).map((p) => p.shortLabel);
  if ((profile.airportDomains?.length ?? 0) > 0) {
    selectedPresetLabels.push(`+${profile.airportDomains.length} 自定义`);
  }
  const splitSummary = selectedPresetLabels.length ? selectedPresetLabels.join(' · ') : '暂未勾选（当前 100% 海外走独享出口）';

  const togglePreset = (id: string) => {
    const next = activePresets.has(id)
      ? (profile.airportPresets ?? []).filter((x) => x !== id)
      : [...(profile.airportPresets ?? []), id];
    update((p) => ({ ...p, airportPresets: next }));
    if (running) setSplitDirty(true);
  };

  const applySplitChanges = async () => {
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
    await applyPinnedList(Array.from(map.values()), `已添加 ${items.length} 条强制走出口规则`);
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

  return (
    <div className="page">
      {helperOutdated && (
        <div className="alert warn row gap">
          <span>系统服务版本较旧（v{info?.version} → v{info?.bundled_version}），请覆盖安装系统服务以启用最新规则与多出口热切支持。</span>
          <span className="spacer" />
          <button className="btn tiny primary" onClick={() => go('settings')}>去覆盖安装</button>
        </div>
      )}
      {conflicts.length > 0 && (
        <div className="alert warn">
          检测到 <b>{conflicts.join('、')}</b> 正在运行。两个 VPN/TUN 同时开启会争抢路由和 DNS，导致泄漏或断网，请先关闭它们的连接再使用出口守护。
        </div>
      )}

      <section className={`hero hero-${phase}`}>
        <div className="hero-shield">
          <ShieldIcon phase={phase} />
        </div>
        <div className="hero-text">
          <h1>{hero.title}</h1>
          <p>{exit?.message || hero.sub}</p>
          {status?.last_error && phase === 'error' && <pre className="hero-err">{status.last_error}</pre>}
        </div>
        <div className="hero-action">
          {!helperOk ? (
            <button className="btn primary big" onClick={() => go('settings')}>安装系统服务</button>
          ) : !ready.ok ? (
            <button className="btn primary big" onClick={() => go(ready.target ?? 'exit')}>
              {ready.label}
            </button>
          ) : running ? (
            <button className="btn danger big" disabled={busy} onClick={disconnect}>断开</button>
          ) : (
            <button className="btn primary big" disabled={busy} onClick={connect}>{busy ? '启动中…' : '一键连接'}</button>
          )}
        </div>
      </section>

      <section className="mode-bar">
        {MODES.map((m) => (
          <button
            key={m.id}
            disabled={busy}
            className={`mode-card ${mode === m.id ? 'active' : ''}`}
            onClick={() => {
              setSplitDirty(false);
              setOverseasMode(m.id);
            }}
          >
            <b>{m.title}</b>
            <small>{m.desc}</small>
          </button>
        ))}
      </section>

      {mode === 'ai_split' && (
        <section className="card">
          <header>
            选择走「机场直出」的服务
            <small className="muted" style={{ fontWeight: 400 }}>
              未勾选的所有海外网站（Claude、Google 账号、未知新站等）默认全部走独享出口 IP
            </small>
            <span className="spacer" />
            <button
              className="btn tiny"
              onClick={() => setShowCustomAirport((v) => !v)}
            >
              {showCustomAirport ? '收起自定义' : `自定义域名${profile.airportDomains?.length ? ` (${profile.airportDomains.length})` : ''}`}
            </button>
            {(splitDirty || showCustomAirport) && (
              <button className="btn tiny primary" disabled={busy} onClick={applySplitChanges}>
                {running ? '保存并应用' : '保存分流'}
              </button>
            )}
          </header>
          <div className="preset-grid">
            {AIRPORT_PRESETS.map((p) => {
              const on = activePresets.has(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.hint}
                  className={`preset-chip ${on ? 'on' : ''}`}
                  onClick={() => togglePreset(p.id)}
                >
                  <span className="preset-check">{on ? '✓' : ''}</span>
                  <div>
                    <b>{p.label}</b>
                    <small>{p.hint}</small>
                  </div>
                </button>
              );
            })}
          </div>
          {showCustomAirport && (
            <div>
              <small className="muted">自定义走机场直出规则（每行一个：<code>mega.nz</code> 含子域名、<code>=foo.com</code> 精确、<code>*speedtest*</code> 模糊）：</small>
              <textarea
                className="input mono"
                style={{ marginTop: 6 }}
                rows={3}
                placeholder={'youtube.com\n*speedtest*'}
                value={customAirportText}
                onChange={(e) => {
                  setCustomAirportText(e.target.value);
                  setSplitDirty(true);
                }}
              />
            </div>
          )}
        </section>
      )}

      <section className="chain card">
        <div className="chain-node">
          <span className="chain-dot" />
          <b>本机</b>
          <small>TUN 全局接管</small>
        </div>
        <div className="chain-split">
          <div className="chain-branch direct">
            <span className="chain-line" />
            <div className="chain-tag">
              国内域名 / IP → 直连
              {pinnedList.length > 0 && (
                <span style={{ color: 'var(--accent)', marginLeft: 8 }}>
                  （{pinnedList.length} 个指定域名除外 → 走独享出口）
                </span>
              )}
            </div>
          </div>

          {mode === 'airport' ? (
            <div className="chain-branch overseas">
              <span className={`chain-line ${phase === 'ok' ? 'flow' : ''}`} />
              <div className="chain-hops">
                <div className="chain-node">
                  <span className={`chain-dot exit ${phase}`} />
                  <b>机场直出</b>
                  <small>{relayLabel}</small>
                </div>
                <div className="chain-node">
                  <span className="chain-dot" />
                  <b>全部海外服务</b>
                  <small className="mono">{exit?.observed ?? '不经独享出口'}</small>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="chain-branch overseas">
                <span className={`chain-line ${phase === 'ok' ? 'flow' : ''}`} />
                <div className="chain-hops">
                  {curExit?.relayMode !== 'none' && (
                    <div className="chain-node">
                      <span className="chain-dot relay" />
                      <b>机场中转</b>
                      <small>{relayLabel}</small>
                    </div>
                  )}
                  <div className="chain-node">
                    <span className={`chain-dot exit ${phase}`} />
                    <b>{curExit?.name ?? '独享出口'}</b>
                    <small className="mono">{exit?.observed ?? curExit?.expectedIp ?? '-'}</small>
                  </div>
                  <div className="chain-node">
                    <span className="chain-dot" />
                    <b>{mode === 'ai_split' ? '默认全部海外' : '全部海外服务'}</b>
                    <small>Claude · ChatGPT · Google …</small>
                  </div>
                </div>
              </div>
              {mode === 'ai_split' && (
                <div className="chain-branch overseas">
                  <span className={`chain-line ${running && totalBypassDomains.length > 0 ? 'flow' : ''}`} />
                  <div className="chain-hops">
                    <div className="chain-node">
                      <span className="chain-dot relay" />
                      <b>机场直出</b>
                      <small>{relayLabel}</small>
                    </div>
                    <div className="chain-node">
                      <span className="chain-dot" />
                      <b>已选分流服务</b>
                      <small title={splitSummary}>{splitSummary}</small>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      <section className="card">
        <header>
          指定域名强制走独享出口
          <small className="muted" style={{ fontWeight: 400 }}>
            支持国内域名（如公众号接口 api.weixin.qq.com），可跟随当前出口或永久锁定到某一条出口 IP
          </small>
          <span className="spacer" />
          {pinnedList.length > 0 && <span className="badge">{pinnedList.length} 条规则</span>}
          <button className="btn tiny" onClick={() => setShowPinnedAdder((v) => !v)}>
            {showPinnedAdder || pinnedList.length > 0 ? (showPinnedAdder ? '收起添加栏' : '+ 添加域名') : '+ 添加域名'}
          </button>
        </header>

        {pinnedList.length > 0 && (
          <div className="pinned-list">
            {pinnedList.map((item) => {
              const missingTarget =
                item.exitId !== 'active' && !profile.exits.some((e) => e.id === item.exitId);
              const desc = describeDomainRule(item.domain);
              return (
                <div className="pinned-row" key={item.domain}>
                  <code className="pinned-domain">{desc.display}</code>
                  <select
                    className="input tiny-select"
                    style={{ width: 132, flex: 'none' }}
                    disabled={busy}
                    value={desc.kind}
                    title="域名匹配范围"
                    onChange={(e) => changePinnedMatch(item.domain, e.target.value as DomainMatchKind)}
                  >
                    <option value="suffix">含子域名</option>
                    <option value="exact">仅精确域名</option>
                    <option value="keyword">关键词模糊</option>
                    {desc.kind === 'regex' && <option value="regex" disabled>通配符模糊</option>}
                  </select>
                  <span className="muted small">→</span>
                  <select
                    className="input tiny-select"
                    disabled={busy}
                    value={missingTarget ? 'active' : item.exitId}
                    onChange={(e) => changePinnedTarget(item.domain, e.target.value)}
                  >
                    <option value="active">跟随当前选中的独享出口</option>
                    {profile.exits.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        固定走：{ex.name} ({ex.expectedIp || ex.node.server})
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn tiny ghost"
                    disabled={busy}
                    title="移除该域名"
                    onClick={() => removePinnedDomain(item.domain)}
                  >
                    删除
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {(showPinnedAdder || pinnedList.length === 0) && (
          <div className="row gap">
            <select
              className="input"
              style={{ width: 138, flexShrink: 0 }}
              value={newPinnedMatch}
              onChange={(e) => setNewPinnedMatch(e.target.value as 'suffix' | 'exact' | 'keyword')}
            >
              <option value="suffix">含子域名</option>
              <option value="exact">仅精确域名</option>
              <option value="keyword">关键词模糊</option>
            </select>
            <input
              className="input mono"
              placeholder={
                newPinnedMatch === 'exact'
                  ? '输入精确域名，如 api.weixin.qq.com（不影响 mp.weixin.qq.com）'
                  : newPinnedMatch === 'keyword'
                    ? '输入模糊关键词或通配符，如 openai 或 img-*.example.com'
                    : '输入域名（含所有子域名），也可直接写 =精确域名 或 *模糊词*'
              }
              value={newPinnedDomain}
              onChange={(e) => setNewPinnedDomain(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addPinnedDomains();
              }}
            />
            <select
              className="input"
              style={{ width: 240, flexShrink: 0 }}
              value={newPinnedTarget}
              onChange={(e) => setNewPinnedTarget(e.target.value)}
            >
              <option value="active">跟随当前选中的独享出口</option>
              {profile.exits.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  固定走：{ex.name} ({ex.expectedIp || ex.node.server})
                </option>
              ))}
            </select>
            <button
              className="btn primary"
              style={{ flexShrink: 0 }}
              disabled={busy || profile.exits.length === 0}
              onClick={addPinnedDomains}
            >
              {running ? '添加并生效' : '添加'}
            </button>
          </div>
        )}
      </section>

      <div className="grid3">
        <section className="card">
          <header>
            {mode === 'airport' ? '当前出网 IP' : '出口锁定'}
            <span className="spacer" />
            {mode !== 'airport' && curExit && <span className="badge">{curExit.name}</span>}
          </header>
          {mode === 'airport' ? (
            <>
              <div className="kv"><span>模式</span><b>直连机场（不锁定固定 IP）</b></div>
              <div className="kv"><span>当前机场 IP</span><b className="mono">{exit?.observed || '-'}</b></div>
              <div className="kv"><span>上次检测</span><b>{exit?.last_check ? new Date(exit.last_check * 1000).toLocaleTimeString() : '-'}</b></div>
            </>
          ) : (
            <>
              <div className="kv"><span>锁定 IP</span><b className="mono">{exit?.expected || curExit?.expectedIp || '首次连接自动锁定'}</b></div>
              <div className="kv"><span>实际出口</span><b className={`mono ${exit?.state === 'mismatch' ? 'bad' : ''}`}>{exit?.observed || '-'}</b></div>
              <div className="kv"><span>上次校验</span><b>{exit?.last_check ? new Date(exit.last_check * 1000).toLocaleTimeString() : '-'}</b></div>
              <div className="row gap">
                <button className="btn small" disabled={!running || !exit?.observed} onClick={pin}>锁定当前 IP</button>
              </div>
            </>
          )}
        </section>

        <section className="card">
          <header>断网保护</header>
          <p className="muted">防火墙级 Kill Switch：内核崩溃、断开或重启电脑后，普通应用都无法绕过隧道直连外网。</p>
          <label className="switch-row">
            <span>{status?.kill_switch_active ? '已生效' : status?.kill_switch ? '已开启（未加载）' : '未开启'}</span>
            <Toggle checked={!!status?.kill_switch} disabled={!helperOk} onChange={setKillSwitch} />
          </label>
        </section>

        <section className="card">
          <header>防泄漏</header>
          <div className="kv">
            <span>系统 DNS</span>
            <b className={status?.dns_override ? 'good' : ''}>
              {status?.dns_override ? (profile.dnsMode === 'fakeip' ? '已接管 · Fake-IP' : '已接管 · 真实 DoH') : '未接管'}
            </b>
          </div>
          <div className="kv"><span>IPv6</span><b className={running ? 'good' : ''}>{running ? '隧道接管' : '-'}</b></div>
          <div className="kv">
            <span>QUIC</span>
            <b className={running ? 'good' : ''}>
              {!running ? '-' : mode === 'airport' ? '按机场节点' : '独享出口已禁用'}
            </b>
          </div>
          <button className="btn small" onClick={() => go('diagnostics')}>一键体检</button>
        </section>
      </div>

      <div className="grid2">
        <section className="card">
          <header>
            独享出口选择
            <span className="spacer" />
            <button className="btn tiny" onClick={() => go('exit')}>管理 / 添加</button>
          </header>
          {profile.exits.length === 0 ? (
            <p className="muted">
              尚未添加独享出口。<a onClick={() => go('exit')}>去添加独享出口</a>（或使用上方「直连机场」模式）
            </p>
          ) : (
            <div className="relay-list">
              {profile.exits.map((item) => (
                <RelayItem
                  key={item.id}
                  name={item.id}
                  label={`${item.name} (${item.expectedIp || item.node.server})`}
                  proto={item.node.protocol}
                  active={curExit?.id === item.id && mode !== 'airport'}
                  onClick={async () => {
                    await selectExit(item.id);
                    if (mode === 'airport') await setOverseasMode('exit');
                  }}
                />
              ))}
            </div>
          )}
          <small className="muted">
            {mode === 'airport'
              ? '当前为「直连机场」模式；点击任一独享出口可立即切回独享出口模式'
              : '仅在手动点选时切换出口并重新校验 IP，绝不自动跳 IP'}
          </small>
        </section>

        <section className="card">
          <header>
            {mode === 'airport' ? '机场出口节点' : '机场中转节点'}
            <span className="spacer" />
            {usesRelay && nodes.length > 0 && <button className="btn tiny" onClick={testDelays}>测速</button>}
          </header>
          {!usesRelay ? (
            <p className="muted">当前独享出口设为「直连出口」，不使用机场中转。</p>
          ) : nodes.length === 0 ? (
            <p className="muted">还没有机场节点。<a onClick={() => go('nodes')}>去添加订阅</a></p>
          ) : (
            <div className="relay-list">
              <RelayItem name="auto" label="自动选择（延迟最低）" active={profile.relaySelected === 'auto'} onClick={() => selectRelay('auto')} />
              {nodes.map((n) => (
                <RelayItem key={n.name} name={n.name} label={n.name} proto={n.protocol} delay={delays[n.name]} active={profile.relaySelected === n.name} onClick={() => selectRelay(n.name)} />
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="card">
        <div className="row gap" style={{ flexWrap: 'wrap' }}>
          <b style={{ marginRight: 8 }}>实时流量</b>
          <span className="muted">上传 <b style={{ color: 'var(--text)' }}>{formatBytes(traffic?.up)}</b></span>
          <span className="muted">· 下载 <b style={{ color: 'var(--text)' }}>{formatBytes(traffic?.down)}</b></span>
          <span className="muted">· 活动连接 <b style={{ color: 'var(--text)' }}>{traffic?.conns ?? '-'}</b></span>
          <span className="spacer" />
          <span className="muted small">
            终端工具（如 Claude Code）已被 TUN 自动接管；显式代理 <code>127.0.0.1:{profile.ports.mixed}</code>
          </span>
        </div>
      </section>
    </div>
  );
}

function RelayItem(props: { name: string; label: string; proto?: string; delay?: number; active: boolean; onClick: () => void }) {
  const d = props.delay;
  return (
    <button className={`relay-item ${props.active ? 'active' : ''}`} onClick={props.onClick}>
      <span className="relay-name">{props.label}</span>
      {props.proto && <span className="badge">{props.proto}</span>}
      {d !== undefined && <span className={`delay ${d < 0 ? 'bad' : d < 300 ? 'good' : 'warn'}`}>{d < 0 ? '超时' : `${d}ms`}</span>}
    </button>
  );
}

export function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" className={`toggle ${checked ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

function ShieldIcon({ phase }: { phase: Phase }) {
  return (
    <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden>
      <path d="M32 4 8 13v17c0 15 10 25.5 24 30 14-4.5 24-15 24-30V13L32 4Z" className="shield-body" />
      {phase === 'ok' && <path d="m21 32 8 8 15-16" className="shield-mark" />}
      {phase === 'blocked' && <path d="M24 24l16 16M40 24 24 40" className="shield-mark" />}
      {(phase === 'off' || phase === 'error') && <circle cx="32" cy="32" r="6" className="shield-dot" />}
      {phase === 'checking' && <circle cx="32" cy="32" r="9" className="shield-spin" />}
    </svg>
  );
}
