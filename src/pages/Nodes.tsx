import { useState } from 'react';
import { useStore } from '../lib/store';
import { api, errMsg } from '../lib/api';
import { formatBytes, newId, parseUserInfo, type Subscription } from '../lib/profile';
import { parseSubscription } from '../core/subscription';
import { isLikelyHttpProxyUri, isSubscriptionOrWebUrl, SUPPORTED_SCHEMES } from '../core/uri';

function looksStructuredConfig(text: string): boolean {
  const t = text.trim();
  return t.startsWith('{') || /^\s*(proxies|proxy-groups|port|mixed-port|rules)\s*:/m.test(t);
}

function looksLikeHtml(text: string): boolean {
  return /^\s*(<!doctype\s+html|<html[\s>])/i.test(text);
}

export default function Nodes() {
  const { profile, update, toast } = useStore();
  const [url, setUrl] = useState('');
  const [raw, setRaw] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<'url' | 'paste'>('url');

  const fetchAsSubscription = async (subUrl: string, customName?: string): Promise<Subscription> => {
    const r = await api.fetchSubscription(subUrl);
    if (looksLikeHtml(r.body)) {
      throw new Error('该链接返回的是网页而非订阅内容，请确认粘贴的是机场「订阅链接」而非官网页面');
    }
    const res = parseSubscription(r.body);
    if (res.nodes.length === 0) {
      throw new Error(`订阅链接未解析到可用节点${res.errors[0] ? `：${res.errors[0].reason}` : ''}`);
    }
    return {
      id: newId(),
      name: (customName ?? '').trim() || new URL(subUrl).hostname,
      url: subUrl,
      nodes: res.nodes,
      updatedAt: Date.now(),
      userinfo: parseUserInfo(r.userinfo),
      errors: res.errors.length,
    };
  };

  const add = async () => {
    setBusy('add');
    try {
      if (mode === 'url') {
        const u = url.trim();
        if (!u) throw new Error('请输入订阅链接');
        if (!/^https?:\/\//i.test(u)) {
          if (/^[a-z0-9+-]+:\/\//i.test(u) || u.includes('\n') || looksStructuredConfig(u)) {
            throw new Error('检测到节点或配置内容而非订阅 URL，请切换到「粘贴节点 / 配置」导入');
          }
          throw new Error('请输入 http(s) 订阅链接');
        }
        if (isLikelyHttpProxyUri(u)) {
          throw new Error('这看起来是单个 HTTP 代理节点而非订阅链接；中转节点请在「粘贴节点 / 配置」导入，落地出口请在「出口 IP」填写');
        }
        const sub = await fetchAsSubscription(u, name);
        update((p) => ({ ...p, subscriptions: [...p.subscriptions, sub] }));
        setUrl('');
        setName('');
        toast(`已导入 ${sub.nodes.length} 个节点${sub.errors ? `，${sub.errors} 个不支持已跳过` : ''}`);
        return;
      }

      const text = raw.trim();
      if (!text) throw new Error('请粘贴节点链接、配置或订阅 URL');
      if (looksLikeHtml(text)) throw new Error('粘贴的是网页 HTML 内容而非节点或订阅配置');

      if (!looksStructuredConfig(text)) {
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));
        if (lines.length >= 1 && lines.every(isSubscriptionOrWebUrl)) {
          const imported: Subscription[] = [];
          for (const u of lines) {
            imported.push(await fetchAsSubscription(u, lines.length === 1 ? name : ''));
          }
          const totalNodes = imported.reduce((acc, s) => acc + s.nodes.length, 0);
          const totalErrors = imported.reduce((acc, s) => acc + (s.errors ?? 0), 0);
          update((p) => ({ ...p, subscriptions: [...p.subscriptions, ...imported] }));
          setRaw('');
          setName('');
          toast(`已自动识别订阅链接，导入 ${totalNodes} 个节点${totalErrors ? `，${totalErrors} 个不支持已跳过` : ''}`);
          return;
        }
        if (lines.some(isSubscriptionOrWebUrl)) {
          throw new Error('粘贴内容中混有订阅或网页链接（http/https），请单独粘贴订阅链接，或删除非节点行后再导入');
        }
      }

      const res = parseSubscription(text);
      if (res.nodes.length === 0) throw new Error(`没有解析到可用节点${res.errors[0] ? `：${res.errors[0].reason}` : ''}`);
      const sub: Subscription = {
        id: newId(),
        name: name.trim() || '手动导入',
        nodes: res.nodes,
        updatedAt: Date.now(),
        errors: res.errors.length,
      };
      update((p) => ({ ...p, subscriptions: [...p.subscriptions, sub] }));
      setRaw('');
      setName('');
      toast(`已导入 ${res.nodes.length} 个节点${res.errors.length ? `，${res.errors.length} 个不支持已跳过` : ''}`);
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const refreshSub = async (s: Subscription) => {
    if (!s.url) return;
    setBusy(s.id);
    try {
      const r = await api.fetchSubscription(s.url);
      if (looksLikeHtml(r.body)) throw new Error('订阅返回了网页而非节点配置，保留原节点');
      const res = parseSubscription(r.body);
      if (res.nodes.length === 0) throw new Error('更新后没有可用节点，保留原节点');
      update((p) => ({
        ...p,
        subscriptions: p.subscriptions.map((x) =>
          x.id === s.id ? { ...x, nodes: res.nodes, updatedAt: Date.now(), userinfo: parseUserInfo(r.userinfo), errors: res.errors.length } : x,
        ),
      }));
      toast(`已更新：${res.nodes.length} 个节点（重新连接后生效）`);
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = (id: string) => update((p) => ({ ...p, subscriptions: p.subscriptions.filter((x) => x.id !== id) }));

  return (
    <div className="page">
      <h2>机场订阅 <small className="muted">只作为中转跳板，不会作为最终出口</small></h2>

      <section className="card">
        <div className="tabs">
          <button className={mode === 'url' ? 'active' : ''} onClick={() => setMode('url')}>订阅链接</button>
          <button className={mode === 'paste' ? 'active' : ''} onClick={() => setMode('paste')}>粘贴节点 / 配置</button>
        </div>
        {mode === 'url' ? (
          <input className="input" placeholder="https://… 支持 Clash / Mihomo / sing-box / 通用 Base64 订阅" value={url} onChange={(e) => setUrl(e.target.value)} />
        ) : (
          <textarea className="input" rows={6} placeholder={'每行一个节点链接、直接粘贴 Clash YAML / sing-box JSON，或粘贴订阅链接自动拉取\n支持: ' + SUPPORTED_SCHEMES.join(', ')} value={raw} onChange={(e) => setRaw(e.target.value)} />
        )}
        <div className="row gap">
          <input className="input" style={{ maxWidth: 240 }} placeholder="名称（可选）" value={name} onChange={(e) => setName(e.target.value)} />
          <span className="spacer" />
          <button className="btn primary" disabled={busy === 'add'} onClick={add}>{busy === 'add' ? '导入中…' : '导入'}</button>
        </div>
      </section>

      {profile.subscriptions.map((s) => (
        <section className="card" key={s.id}>
          <header>
            {s.name}
            <span className="badge">{s.nodes.length} 节点</span>
            {s.errors ? <span className="badge warn">{s.errors} 不支持</span> : null}
            <span className="spacer" />
            {s.url && <button className="btn tiny" disabled={busy === s.id} onClick={() => refreshSub(s)}>{busy === s.id ? '更新中…' : '更新'}</button>}
            <button className="btn tiny ghost" onClick={() => remove(s.id)}>删除</button>
          </header>
          {s.userinfo?.total ? (
            <div className="quota">
              <div className="bar"><span style={{ width: `${Math.min(100, (((s.userinfo.upload ?? 0) + (s.userinfo.download ?? 0)) / s.userinfo.total) * 100)}%` }} /></div>
              <small className="muted">
                已用 {formatBytes((s.userinfo.upload ?? 0) + (s.userinfo.download ?? 0))} / {formatBytes(s.userinfo.total)}
                {s.userinfo.expire ? ` · 到期 ${new Date(s.userinfo.expire * 1000).toLocaleDateString()}` : ''}
              </small>
            </div>
          ) : null}
          <div className="node-grid">
            {s.nodes.map((n) => (
              <div className="node" key={n.name}>
                <span className="node-name">{n.name}</span>
                <span className="badge">{n.protocol}</span>
              </div>
            ))}
          </div>
          <small className="muted">更新于 {new Date(s.updatedAt).toLocaleString()}</small>
        </section>
      ))}
    </div>
  );
}
