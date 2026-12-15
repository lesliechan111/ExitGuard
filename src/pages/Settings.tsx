import { useRef, useState, type ChangeEvent } from 'react';
import {
  Archive,
  Copy,
  Download,
  FileCode2,
  Laptop,
  Moon,
  Palette,
  Route,
  Server,
  Sun,
  Terminal,
  Upload,
} from 'lucide-react';
import { normalizeRuleInput } from '../core/domainRule';
import { api, errMsg, isTauri } from '../lib/api';
import { exportProfileBackup, importProfileBackup, isEncryptedBackup } from '../lib/backup';
import { buildConfig, type UiThemeMode, type UiThemePreset } from '../lib/profile';
import { useStore } from '../lib/store';
import { buildTerminalProxyCmd, cn } from '../lib/utils';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Switch,
  Textarea,
} from '../components/ui/primitives';

function lines(v: string): string[] {
  return Array.from(new Set(v.split(/[\n,]/).map((s) => normalizeRuleInput(s)).filter(Boolean)));
}

const PRESETS: { id: UiThemePreset; label: string; desc: string; swatch: string }[] = [
  { id: 'emerald', label: 'Zinc 护盾翡翠', desc: 'shadcn 经典冷灰底 + 安全绿', swatch: '#10b981' },
  { id: 'linear', label: 'Linear 极客靛蓝', desc: '深邃石板蓝灰 + 靛紫高光', swatch: '#6366f1' },
  { id: 'claude', label: 'Claude 暖岩护眼', desc: '温和暖岩灰底 + 陶土主色', swatch: '#d97757' },
];

const THEME_MODES: { id: UiThemeMode; label: string; Icon: typeof Moon }[] = [
  { id: 'dark', label: '深色', Icon: Moon },
  { id: 'light', label: '浅色', Icon: Sun },
  { id: 'system', label: '跟随系统', Icon: Laptop },
];

export default function Settings() {
  const { profile, update, status, connectWith, info, refresh, toast } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string | null>(null);

  const [direct, setDirect] = useState(profile.directDomains.join('\n'));
  const [viaAirport, setViaAirport] = useState((profile.airportDomains ?? []).join('\n'));
  const [viaExit, setViaExit] = useState(
    (profile.pinnedDomains?.length ? profile.pinnedDomains.map((x) => x.domain) : profile.exitDomains).join('\n'),
  );

  const [backupPwd, setBackupPwd] = useState('');
  const [savedBackupPath, setSavedBackupPath] = useState<string | null>(null);
  const [pendingEncryptedRaw, setPendingEncryptedRaw] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const toggleHideDock = async (hide: boolean) => {
    update((p) => ({ ...p, hideDockIcon: hide }));
    if (isTauri()) {
      try {
        await api.setDockVisible(!hide);
        toast(hide ? '已隐藏程序坞图标（应用常驻右上角菜单栏）' : '已恢复显示程序坞图标');
      } catch (e) {
        toast(errMsg(e));
      }
    }
  };

  const exportBackup = async (toClipboard = false) => {
    setBusy('backup');
    try {
      const content = await exportProfileBackup(profile, backupPwd);
      const encrypted = !!backupPwd.trim();
      if (toClipboard || !isTauri()) {
        await navigator.clipboard.writeText(content);
        toast(encrypted ? '加密备份已复制到剪贴板' : '配置备份已复制到剪贴板');
        return;
      }
      const date = new Date().toISOString().slice(0, 10);
      const fname = `ExitGuard-backup-${date}${encrypted ? '.enc' : ''}.exitguard.json`;
      const dest = await api.saveBackupFile(fname, content);
      setSavedBackupPath(dest);
      toast(encrypted ? '加密备份已导出到下载目录' : '配置备份已导出到下载目录');
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const applyImportedText = async (rawText: string, pwd: string) => {
    const imported = await importProfileBackup(rawText, pwd);
    const merged = {
      ...imported,
      clashSecret: status?.running ? profile.clashSecret : imported.clashSecret,
    };
    update(() => merged);
    setDirect(merged.directDomains.join('\n'));
    setViaAirport(merged.airportDomains.join('\n'));
    setViaExit(merged.exitDomains.join('\n'));
    setPendingEncryptedRaw(null);
    if (status?.running) {
      await connectWith(merged);
      toast(`已恢复备份（${merged.exits.length} 个出口、${merged.subscriptions.length} 个订阅）并实时生效`);
    } else {
      toast(`已恢复备份（${merged.exits.length} 个出口、${merged.subscriptions.length} 个订阅）`);
    }
  };

  const onImportFile = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      if (isEncryptedBackup(text) && !backupPwd.trim()) {
        setPendingEncryptedRaw(text);
        toast('该备份已加密，请输入备份密码后点「解密并恢复」');
        return;
      }
      await applyImportedText(text, backupPwd);
    } catch (e) {
      toast(errMsg(e));
    }
  };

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
    if (log !== null) {
      setLog(null);
      return;
    }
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

  const copyEnvCmd = async () => {
    await navigator.clipboard.writeText(buildTerminalProxyCmd(profile.ports.mixed));
    toast(`已复制终端环境变量命令 (127.0.0.1:${profile.ports.mixed})`);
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
      toast('分流规则已保存并实时热重载生效');
    } else {
      toast('分流规则已保存');
    }
  };

  const outdated = info?.reachable && info.version && info.version !== info.bundled_version;

  return (
    <div className="space-y-4">
      {/* 1. TweakCN Appearance & macOS Desktop Integration */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <Palette className="h-4 w-4 text-primary" />
              <span>外观主题与 macOS 桌面集成</span>
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-1">
              内置 TweakCN 精选色板与明暗跟随，支持快捷键 <code>⌘K</code> 全局命令面板与 <code>⌘B</code> 折叠侧栏
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-xs">
            {THEME_MODES.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => update((p) => ({ ...p, uiTheme: id }))}
                className={cn(
                  'px-2.5 py-1 rounded-md flex items-center gap-1.5 cursor-pointer transition-colors',
                  profile.uiTheme === id
                    ? 'bg-card text-foreground font-semibold shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {PRESETS.map((pr) => {
              const active = (profile.uiPreset || 'emerald') === pr.id;
              return (
                <button
                  key={pr.id}
                  type="button"
                  onClick={() => update((p) => ({ ...p, uiPreset: pr.id }))}
                  className={cn(
                    'rounded-lg border p-3 text-left cursor-pointer transition-all flex items-center gap-3',
                    active ? 'border-primary bg-primary/8' : 'border-border bg-background hover:bg-accent/50',
                  )}
                >
                  <span
                    className="h-5 w-5 rounded-full shrink-0 border border-black/15"
                    style={{ backgroundColor: pr.swatch }}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{pr.label}</div>
                    <div className="text-[11px] text-muted-foreground truncate">{pr.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="divide-y divide-border rounded-lg border border-border bg-background">
            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-medium">仅在右上角菜单栏显示（隐藏程序坞 Dock 图标）</div>
                <div className="text-[11px] text-muted-foreground">
                  开启后关闭主窗口即完全化身为轻量状态栏工具，随时从菜单栏唤起
                </div>
              </div>
              <Switch checked={!!profile.hideDockIcon} onChange={toggleHideDock} />
            </div>

            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-medium">独享出口异常阻断或恢复时推送 macOS 原生通知</div>
                <div className="text-[11px] text-muted-foreground">
                  当出口掉线或 IP 漂移触发零回落阻断保护时及时弹窗提醒
                </div>
              </div>
              <Switch
                checked={profile.notifyOnBlock !== false}
                onChange={(v) => update((p) => ({ ...p, notifyOnBlock: v }))}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 2. Custom Domain Routing Rules */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <Route className="h-4 w-4 text-primary" />
              <span>自定义分流规则编辑器</span>
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-1">
              默认填 <code>qpic.cn</code> 或 <code>*.qpic.cn</code> 匹配域名及所有子域名；前缀 <code>=</code>（如 <code>=api.weixin.qq.com</code>）仅精确匹配单个域名；<code>*关键词*</code> 或 <code>img-*.qpic.cn</code> 为模糊通配。父子域名并存时更具体的子域名自动优先生效。
            </p>
          </div>
          <Button variant="default" size="sm" onClick={saveRules}>
            {status?.running ? '保存并立即生效' : '保存规则'}
          </Button>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="space-y-1.5">
              <label className="text-muted-foreground font-medium">强制直连（国内漏网域名）</label>
              <Textarea
                rows={5}
                className="font-mono text-xs"
                placeholder={'weixin.qq.com\nqpic.cn\n*wxamedia*'}
                value={direct}
                onChange={(e) => setDirect(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-muted-foreground font-medium">走机场直出（按需分流模式生效）</label>
              <Textarea
                rows={5}
                className="font-mono text-xs"
                placeholder={'youtube.com\n*speedtest*'}
                value={viaAirport}
                onChange={(e) => setViaAirport(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-muted-foreground font-medium">强制走独享出口（最高优先级）</label>
              <Textarea
                rows={5}
                className="font-mono text-xs"
                placeholder={'=api.weixin.qq.com\nclaude.ai'}
                value={viaExit}
                onChange={(e) => setViaExit(e.target.value)}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 3. Network & Three-Tier DNS */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-primary" />
            <span>网络端口与三层隔离 DNS</span>
          </CardTitle>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="xs" onClick={copyEnvCmd}>
              <Copy className="h-3.5 w-3.5" />
              复制终端 export 命令
            </Button>
            <Button variant="ghost" size="xs" onClick={exportConfig}>
              <FileCode2 className="h-3.5 w-3.5" />
              导出 sing-box 配置
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="divide-y divide-border rounded-lg border border-border bg-background text-xs">
            <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-medium">海外 DNS 解析模式</div>
                <div className="text-[11px] text-muted-foreground">
                  真实远端 DoH 经独享出口实时查询，消除高风控站点的 Fake-IP (198.18.0.0/15) 指纹；国内固定走 DNSPod 低延迟调度
                </div>
              </div>
              <Select
                value={profile.dnsMode ?? 'realip'}
                onChange={(e) => update((p) => ({ ...p, dnsMode: e.target.value as any }))}
                className="w-56"
              >
                <option value="realip">真实远端 DoH（反指纹，推荐）</option>
                <option value="fakeip">Fake-IP（虚拟 IP 极速响应）</option>
              </Select>
            </div>

            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
              <span className="font-medium">远程加密 DoH 上游（经出口隧道查询）</span>
              <Select
                value={profile.remoteDns}
                onChange={(e) => update((p) => ({ ...p, remoteDns: e.target.value as any }))}
                className="w-48"
              >
                <option value="cloudflare">Cloudflare 1.1.1.1</option>
                <option value="google">Google 8.8.8.8</option>
                <option value="quad9">Quad9 9.9.9.9</option>
              </Select>
            </div>

            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
              <span className="font-medium">本地混合代理端口 (HTTP + SOCKS5)</span>
              <Input
                type="number"
                className="w-28 font-mono text-right"
                value={profile.ports.mixed}
                onChange={(e) =>
                  update((p) => ({
                    ...p,
                    ports: { ...p.ports, mixed: Number(e.target.value) || 7890 },
                  }))
                }
              />
            </div>

            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
              <span className="font-medium">允许局域网其他设备连接代理端口</span>
              <Switch
                checked={profile.allowLan}
                onChange={(v) => update((p) => ({ ...p, allowLan: v }))}
              />
            </div>

            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
              <span className="font-medium">独享出口 IP 持续核验间隔（秒）</span>
              <Input
                type="number"
                min={10}
                className="w-28 font-mono text-right"
                value={profile.checkInterval}
                onChange={(e) =>
                  update((p) => ({
                    ...p,
                    checkInterval: Math.max(10, Number(e.target.value) || 30),
                  }))
                }
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 4. Encrypted Backup & Restore */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <Archive className="h-4 w-4 text-primary" />
              <span>配置加密备份与恢复</span>
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-1">
              打包导出所有独享出口凭证、公众号白名单规则与订阅；设置密码后采用本地 <code>PBKDF2 + AES-256-GCM</code> 强加密
            </p>
          </div>
        </CardHeader>
        <CardContent className="space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="password"
              className="max-w-xs"
              placeholder="可选：备份加密 / 解密密码（留空为明文）"
              value={backupPwd}
              onChange={(e) => setBackupPwd(e.target.value)}
            />
            <Button variant="default" size="sm" disabled={!!busy} onClick={() => exportBackup(false)}>
              <Download className="h-3.5 w-3.5" />
              {backupPwd.trim() ? '导出加密备份' : '导出备份文件'}
            </Button>
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => exportBackup(true)}>
              <Copy className="h-3.5 w-3.5" />
              复制备份文本
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.exitguard,application/json"
              className="hidden"
              onChange={onImportFile}
            />
            <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => fileInputRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" />
              从文件恢复…
            </Button>
            {pendingEncryptedRaw && (
              <Button
                variant="default"
                size="sm"
                disabled={!backupPwd.trim()}
                onClick={() =>
                  applyImportedText(pendingEncryptedRaw, backupPwd).catch((e) => toast(errMsg(e)))
                }
              >
                解密并恢复
              </Button>
            )}
          </div>
          {savedBackupPath && (
            <div className="text-muted-foreground">
              已保存至：<code className="font-mono select-text">{savedBackupPath}</code>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 5. Privileged LaunchDaemon System Service & About */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <Server className="h-4 w-4 text-primary" />
              <span>系统守护服务 (LaunchDaemon)</span>
              {info?.reachable ? (
                <Badge variant="success">运行中 v{info.version}</Badge>
              ) : info?.installed ? (
                <Badge variant="warning">已安装未响应</Badge>
              ) : (
                <Badge variant="destructive">未安装</Badge>
              )}
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-1">
              以 root 权限独立驻留后台，负责 TUN 隧道、系统 DNS 接管、pf 防火墙断网保护与睡眠自愈。关闭界面窗口后保护继续运行。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="default" size="sm" disabled={!!busy} onClick={install}>
              {busy === 'install' ? '安装中…' : info?.installed ? '重新安装' : '安装系统服务'}
            </Button>
            {info?.installed && (
              <Button variant="outline" size="sm" disabled={!!busy} onClick={uninstall}>
                卸载
              </Button>
            )}
            {info?.reachable && (
              <Button variant="ghost" size="sm" onClick={showLog}>
                {log !== null ? '收起日志' : '内核日志'}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {outdated && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-amber-500">
              系统服务版本（v{info?.version}）与当前应用内置版本（v{info?.bundled_version}）不一致，建议点击上方「重新安装」。
            </div>
          )}
          {log !== null && (
            <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-black/90 p-3 font-mono text-[11px] text-zinc-200 whitespace-pre-wrap select-text">
              {log}
            </pre>
          )}
          <div className="pt-2 border-t border-border text-muted-foreground flex flex-wrap items-center justify-between gap-2">
            <span>
              出口守护 ExitGuard v{info?.app_version ?? '0.4.1'} · 内核 sing-box 1.14 · 本应用仅作客户端工具，不提供任何代理节点。
            </span>
            <span>GPL-3.0-or-later</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
