import { useState } from 'react';
import { CloudDownload, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { parseSubscription } from '../core/subscription';
import { isLikelyHttpProxyUri, isSubscriptionOrWebUrl, SUPPORTED_SCHEMES } from '../core/uri';
import { api, errMsg } from '../lib/api';
import { formatBytes, newId, parseUserInfo, type Subscription } from '../lib/profile';
import { useStore } from '../lib/store';
import { cn } from '../lib/utils';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Textarea,
} from '../components/ui/primitives';

function looksStructuredConfig(text: string): boolean {
  const t = text.trim();
  return t.startsWith('{') || /^\s*(proxies|proxy-groups|port|mixed-port|rules)\s*:/m.test(t);
}

function looksLikeHtml(text: string): boolean {
  return /^\s*(<!doctype\s+html|<html[\s>])/i.test(text);
}

export default function Nodes() {
  const { profile, update, refreshSubscriptions, toast } = useStore();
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
          throw new Error('这看起来是单个 HTTP 代理节点而非订阅链接；落地出口请到「独享出口池」添加');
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
      if (res.nodes.length === 0) {
        throw new Error(`没有解析到可用节点${res.errors[0] ? `：${res.errors[0].reason}` : ''}`);
      }
      const sub: Subscription = {
        id: newId(),
        name: name.trim() || '手动导入节点组',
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
          x.id === s.id
            ? {
                ...x,
                nodes: res.nodes,
                updatedAt: Date.now(),
                userinfo: parseUserInfo(r.userinfo),
                errors: res.errors.length,
              }
            : x,
        ),
      }));
      toast(`已更新：${res.nodes.length} 个节点（重连后载入新列表）`);
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = (id: string) =>
    update((p) => ({ ...p, subscriptions: p.subscriptions.filter((x) => x.id !== id) }));
  const hasUrlSubs = profile.subscriptions.some((s) => !!s.url);

  const refreshAll = async () => {
    setBusy('all');
    try {
      await refreshSubscriptions({ force: true, silent: false });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">机场中转订阅源</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            仅用作连接独享出口的前置跳板或按需大流量分流（断网保护开启时亦可由守护进程安全拉取更新）
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">后台自动更新</span>
          <Select
            value={profile.subAutoUpdateHours ?? 24}
            onChange={(e) => update((p) => ({ ...p, subAutoUpdateHours: Number(e.target.value) }))}
            className="w-32"
          >
            <option value={6}>每 6 小时</option>
            <option value={12}>每 12 小时</option>
            <option value={24}>每 24 小时</option>
            <option value={0}>关闭自动更新</option>
          </Select>
          {hasUrlSubs && (
            <Button variant="secondary" size="sm" disabled={!!busy} onClick={refreshAll}>
              <RefreshCw className={cn('h-3.5 w-3.5', busy === 'all' && 'animate-spin')} />
              {busy === 'all' ? '更新中…' : '全部更新'}
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardHeader>
          <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5">
            <button
              type="button"
              onClick={() => setMode('url')}
              className={cn(
                'px-3 py-1 rounded-md text-xs cursor-pointer transition-colors',
                mode === 'url' ? 'bg-card font-semibold shadow-2xs' : 'text-muted-foreground',
              )}
            >
              订阅链接导入
            </button>
            <button
              type="button"
              onClick={() => setMode('paste')}
              className={cn(
                'px-3 py-1 rounded-md text-xs cursor-pointer transition-colors',
                mode === 'paste' ? 'bg-card font-semibold shadow-2xs' : 'text-muted-foreground',
              )}
            >
              粘贴节点 / Clash / JSON
            </button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {mode === 'url' ? (
            <Input
              placeholder="https://… 支持 Clash / Mihomo YAML、sing-box JSON、通用 Base64 订阅"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          ) : (
            <Textarea
              rows={5}
              className="font-mono text-xs"
              placeholder={
                '每行一个节点链接、直接粘贴 Clash YAML / sing-box JSON，或粘贴订阅 URL 自动识别\n支持协议: ' +
                SUPPORTED_SCHEMES.join(', ')
              }
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
            />
          )}

          <div className="flex items-center justify-between gap-2">
            <Input
              className="max-w-[240px]"
              placeholder="备注名称（可选）"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button variant="default" disabled={busy === 'add'} onClick={add}>
              {mode === 'url' ? <CloudDownload className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {busy === 'add' ? '拉取解析中…' : '导入订阅'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {profile.subscriptions.map((s) => {
        const used = (s.userinfo?.upload ?? 0) + (s.userinfo?.download ?? 0);
        const total = s.userinfo?.total ?? 0;
        const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
        return (
          <Card key={s.id}>
            <CardHeader>
              <div className="flex items-center gap-2 flex-wrap">
                <CardTitle>{s.name}</CardTitle>
                <Badge variant="info">{s.nodes.length} 节点</Badge>
                {s.errors ? <Badge variant="warning">{s.errors} 不支持已跳过</Badge> : null}
                <span className="text-xs text-muted-foreground">
                  更新于 {new Date(s.updatedAt).toLocaleString()}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {s.url && (
                  <Button variant="outline" size="xs" disabled={busy === s.id} onClick={() => refreshSub(s)}>
                    <RefreshCw className={cn('h-3 w-3', busy === s.id && 'animate-spin')} />
                    {busy === s.id ? '更新中…' : '更新'}
                  </Button>
                )}
                <Button variant="ghost" size="xs" onClick={() => remove(s.id)}>
                  <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {total > 0 && (
                <div className="space-y-1.5">
                  <div className="h-1.5 w-full rounded-full bg-secondary overflow-hidden">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      流量已用 {formatBytes(used)} / {formatBytes(total)} ({pct.toFixed(1)}%)
                    </span>
                    {s.userinfo?.expire ? (
                      <span>到期 {new Date(s.userinfo.expire * 1000).toLocaleDateString()}</span>
                    ) : null}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 max-h-56 overflow-y-auto pr-1">
                {s.nodes.map((n) => (
                  <div
                    key={n.name}
                    className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs flex items-center justify-between gap-2"
                  >
                    <span className="truncate font-medium" title={n.name}>
                      {n.name}
                    </span>
                    <Badge variant="secondary" className="font-mono">
                      {n.protocol}
                    </Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
