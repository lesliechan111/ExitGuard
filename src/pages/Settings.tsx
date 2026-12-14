import { useState } from 'react';
import { normalizeRuleInput } from '../core/domainRule';
import { useStore } from '../lib/store';
import { api, errMsg } from '../lib/api';
import { buildConfig } from '../lib/profile';
import { Toggle } from './Dashboard';

function lines(v: string): string[] {
  return Array.from(new Set(v.split(/[\n,]/).map((s) => normalizeRuleInput(s)).filter(Boolean)));
}

export default function Settings() {
  const { profile, update, status, connectWith, info, refresh, toast } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const [direct, setDirect] = useState(profile.directDomains.join('\n'));
  const [viaAirport, setViaAirport] = useState((profile.airportDomains ?? []).join('\n'));
  const [viaExit, setViaExit] = useState(
    (profile.pinnedDomains?.length ? profile.pinnedDomains.map((x) => x.domain) : profile.exitDomains).join('\n'),
  );

  const install = async () => {
    setBusy('install');
    try {
      await api.installHelper();
      await refresh();
      toast('系统服务已安装');
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const uninstall = async () => {
    if (!confirm('卸载后将断开连接、关闭断网保护并恢复系统 DNS，确定吗？')) return;
    setBusy('uninstall');
    try {
      await api.uninstallHelper();
      await refresh();
      toast('系统服务已卸载');
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const showLog = async () => {
    try {
      const r = await api.helper<{ log: string }>({ cmd: 'logs', lines: 300 });
      setLog(r.log || '(空)');
    } catch (e) {
      toast(errMsg(e));
    }
  };

  const exportConfig = async () => {
    try {
      const { config, warnings } = buildConfig(profile, { standalone: true });
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      toast(`sing-box 配置已复制${warnings.length ? `（${warnings.length} 条提示）` : ''}`);
    } catch (e) {
      toast(errMsg(e));
    }
  };

  const saveRules = async () => {
    const exitList = lines(viaExit);
    const prevTargets = new Map<string, string>();
    for (const x of profile.pinnedDomains ?? []) {
      const norm = normalizeRuleInput(x.domain);
      if (norm) prevTargets.set(norm, x.exitId);
      prevTargets.set(x.domain.replace(/^=/, '').toLowerCase(), x.exitId);
    }
    const pinnedDomains = exitList.map((domain) => ({
      domain,
      exitId: prevTargets.get(domain) ?? prevTargets.get(domain.replace(/^=/, '')) ?? 'active',
    }));
    const directList = lines(direct);
    const airportList = lines(viaAirport);
    const nextProfile = {
      ...profile,
      directDomains: directList,
      airportDomains: airportList,
      exitDomains: pinnedDomains.map((x) => x.domain),
      pinnedDomains,
    };
    setDirect(directList.join('\n'));
    setViaAirport(airportList.join('\n'));
    setViaExit(nextProfile.exitDomains.join('\n'));
    update(() => nextProfile);
    if (status?.running) {
      await connectWith(nextProfile);
      toast('规则已保存并实时生效');
    } else {
      toast('规则已保存');
    }
  };

  const outdated = info?.reachable && info.version && info.version !== info.bundled_version;

  return (
    <div className="page">
      <h2>设置</h2>

      <section className="card">
        <header>系统服务</header>
        <p className="muted">
          系统服务以 root 运行，负责 TUN 接管、系统 DNS 劫持、防火墙断网保护与出口锁定。界面关闭后保护依然生效。
        </p>
        <div className="kv"><span>状态</span><b className={info?.reachable ? 'good' : 'bad'}>{info?.reachable ? `运行中 v${info.version}` : info?.installed ? '已安装但未响应' : '未安装'}</b></div>
        {outdated && <div className="alert warn">系统服务版本（{info?.version}）与应用（{info?.bundled_version}）不一致，建议重新安装。</div>}
        <div className="row gap">
          <button className="btn primary" disabled={!!busy} onClick={install}>{busy === 'install' ? '安装中…' : info?.installed ? '重新安装' : '安装系统服务'}</button>
          {info?.installed && <button className="btn ghost" disabled={!!busy} onClick={uninstall}>卸载</button>}
          {info?.reachable && <button className="btn ghost" onClick={showLog}>内核日志</button>}
        </div>
        {log && <pre className="log">{log}</pre>}
      </section>

      <section className="card">
        <header>自定义分流</header>
        <p className="muted small" style={{ marginTop: -4 }}>
          每行一个规则：默认填 <code>qpic.cn</code> 或 <code>*.qpic.cn</code> 匹配该域名及所有子域名；加前缀 <code>=</code>（如 <code>=api.weixin.qq.com</code>）仅精确匹配单个域名；<code>*关键词*</code> 或 <code>img-*.qpic.cn</code> 为模糊通配。父子域名同时存在时，更具体的子域名自动优先。
        </p>
        <div className="grid3">
          <div>
            <small className="muted">强制直连（国内漏网域名）</small>
            <textarea className="input mono" rows={5} placeholder={'weixin.qq.com\nqpic.cn\n*wxamedia*'} value={direct} onChange={(e) => setDirect(e.target.value)} />
          </div>
          <div>
            <small className="muted">走机场直出（按需分流模式下生效）</small>
            <textarea className="input mono" rows={5} placeholder={'youtube.com\nspeedtest.net'} value={viaAirport} onChange={(e) => setViaAirport(e.target.value)} />
          </div>
          <div>
            <small className="muted">强制走独享出口（优先级最高）</small>
            <textarea className="input mono" rows={5} placeholder={'=api.weixin.qq.com\nclaude.ai'} value={viaExit} onChange={(e) => setViaExit(e.target.value)} />
          </div>
        </div>
        <div className="row"><span className="spacer" /><button className="btn primary" onClick={saveRules}>{status?.running ? '保存并立即生效' : '保存规则'}</button></div>
      </section>

      <section className="card">
        <header>网络</header>
        <div className="kv">
          <div>
            <span>DNS 解析模式</span>
            <small className="muted" style={{ display: 'block', fontSize: 12 }}>
              真实远端 DNS 经出口实时出网查询，可消除电商/高风控站点的 Fake-IP（DNS 黑洞）指纹
            </small>
          </div>
          <select
            className="input"
            style={{ width: 240 }}
            value={profile.dnsMode ?? 'realip'}
            onChange={(e) => update((p) => ({ ...p, dnsMode: e.target.value as any }))}
          >
            <option value="realip">真实远端 DNS（反指纹，推荐）</option>
            <option value="fakeip">Fake-IP（极速响应）</option>
          </select>
        </div>
        <div className="kv">
          <span>远程 DNS（经出口加密查询）</span>
          <select className="input" style={{ width: 200 }} value={profile.remoteDns} onChange={(e) => update((p) => ({ ...p, remoteDns: e.target.value as any }))}>
            <option value="cloudflare">Cloudflare 1.1.1.1</option>
            <option value="google">Google 8.8.8.8</option>
            <option value="quad9">Quad9 9.9.9.9</option>
          </select>
        </div>
        <div className="kv">
          <span>本地代理端口（供终端 / 局域网显式使用）</span>
          <input className="input mono" style={{ width: 120 }} type="number" value={profile.ports.mixed} onChange={(e) => update((p) => ({ ...p, ports: { ...p.ports, mixed: Number(e.target.value) || 7890 } }))} />
        </div>
        <div className="kv">
          <span>允许局域网设备使用代理端口</span>
          <Toggle checked={profile.allowLan} onChange={(v) => update((p) => ({ ...p, allowLan: v }))} />
        </div>
        <div className="kv">
          <span>出口校验间隔（秒）</span>
          <input className="input mono" style={{ width: 120 }} type="number" min={10} value={profile.checkInterval} onChange={(e) => update((p) => ({ ...p, checkInterval: Math.max(10, Number(e.target.value) || 30) }))} />
        </div>
        <div className="row"><span className="spacer" /><button className="btn ghost" onClick={exportConfig}>导出 sing-box 配置</button></div>
      </section>

      <section className="card">
        <header>关于</header>
        <p className="muted small">
          出口守护 v{info?.app_version ?? info?.bundled_version ?? '0.2.3'} · 内核 sing-box · 本应用不提供任何代理节点。
          请遵守所在地法律法规及所用服务的使用条款；部分 AI 服务不支持中国大陆地区，经代理使用可能导致账号受限。
        </p>
      </section>
    </div>
  );
}
