import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ChevronDown,
  Copy,
  LayoutDashboard,
  Lock,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Power,
  Radio,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import type { OverseasMode } from '../core/types';
import { isTauri } from '../lib/api';
import { activeExit, checkReady } from '../lib/profile';
import { useStore } from '../lib/store';
import { buildTerminalProxyCmd, cn } from '../lib/utils';
import { Badge, Button, Kbd } from './ui/primitives';

export const NAV_ITEMS = [
  { id: 'dashboard', label: '概览控制台', short: '⌘1', key: '1', group: 'platform', Icon: LayoutDashboard },
  { id: 'exit', label: '独享出口池', short: '⌘2', key: '2', group: 'platform', Icon: ShieldCheck },
  { id: 'nodes', label: '机场订阅源', short: '⌘3', key: '3', group: 'platform', Icon: Radio },
  { id: 'connections', label: '实时连接表', short: '⌘4', key: '4', group: 'platform', Icon: ArrowLeftRight },
  { id: 'diagnostics', label: '纯净度体检', short: '⌘5', key: '5', group: 'security', Icon: Activity },
  { id: 'settings', label: '系统设置', short: '⌘,', key: ',', group: 'security', Icon: SettingsIcon },
] as const;

const MODE_TABS: { id: OverseasMode; label: string }[] = [
  { id: 'exit', label: '全部独享' },
  { id: 'ai_split', label: '按需分流' },
  { id: 'airport', label: '直连机场' },
];

export function AppLayout({
  page,
  setPage,
  onOpenCmdk,
  children,
}: {
  page: string;
  setPage: (p: string) => void;
  onOpenCmdk: () => void;
  children: React.ReactNode;
}) {
  const {
    profile,
    update,
    status,
    info,
    busy,
    error,
    setError,
    toastMsg,
    toast,
    connect,
    disconnect,
    selectExit,
    setOverseasMode,
  } = useStore();

  const [switcherOpen, setSwitcherOpen] = useState(false);

  const collapsed = !!profile.sidebarCollapsed;
  const running = !!status?.running;
  const checking = running && status?.exit.state === 'checking';
  const blocked =
    running &&
    !checking &&
    profile.overseasMode !== 'airport' &&
    (status?.exit.lockdown || status?.exit.state === 'mismatch' || status?.exit.state === 'unreachable');
  const airportDown = running && profile.overseasMode === 'airport' && status?.exit.state === 'unreachable';
  const ok = running && !checking && !blocked && !airportDown && status?.exit.state === 'ok';

  const curExit = activeExit(profile);
  const ready = checkReady(profile);
  const helperOk = !!info?.reachable;
  const curNav = NAV_ITEMS.find((n) => n.id === page) ?? NAV_ITEMS[0];

  // Sync `.dark` class and `[data-preset]` attribute onto <html>
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-preset', profile.uiPreset || 'emerald');

    const applyMode = (sysDark: boolean) => {
      const wantDark =
        profile.uiTheme === 'dark' || (profile.uiTheme === 'system' && sysDark);
      root.classList.toggle('dark', wantDark);
    };

    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    applyMode(mql.matches);
    const listener = (ev: MediaQueryListEvent) => applyMode(ev.matches);
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }, [profile.uiTheme, profile.uiPreset]);

  // Global macOS keyboard shortcuts: ⌘1~5, ⌘, (Settings), ⌘B (Collapse Sidebar)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'b') {
        e.preventDefault();
        update((p) => ({ ...p, sidebarCollapsed: !p.sidebarCollapsed }));
        return;
      }
      if (k === ',') {
        e.preventDefault();
        setPage('settings');
        return;
      }
      const matched = NAV_ITEMS.find((n) => n.key === k);
      if (matched) {
        e.preventDefault();
        setPage(matched.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPage, update]);

  const toggleDarkQuick = () => {
    const isCurrentlyDark = document.documentElement.classList.contains('dark');
    update((p) => ({ ...p, uiTheme: isCurrentlyDark ? 'light' : 'dark' }));
  };

  const copyProxyCmd = async () => {
    await navigator.clipboard.writeText(buildTerminalProxyCmd(profile.ports.mixed));
    toast(`已复制终端代理环境变量 (127.0.0.1:${profile.ports.mixed})`);
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      {/* ---- shadcn-admin Collapsible AppSidebar ---- */}
      <aside
        className={cn(
          'flex flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-out shrink-0 relative z-20',
          collapsed ? 'w-[76px]' : 'w-[220px]',
        )}
      >
        {/* Top macOS Titlebar Traffic Lights Safe Zone (same 48px height as the header so both baselines align).
            Collapsed: reserved purely for the traffic lights; the toggle moves to the sidebar footer. */}
        <div
          data-tauri-drag-region
          className="h-12 flex items-center justify-end shrink-0 px-2.5"
        >
          {!collapsed && (
            <button
              type="button"
              title="收起侧边栏 (⌘B)"
              onClick={() => update((p) => ({ ...p, sidebarCollapsed: true }))}
              className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* TeamSwitcher-style Exit Switcher */}
        <div className={cn('px-2.5 pb-2 relative', collapsed && 'pt-1')}>
          <button
            type="button"
            onClick={() => setSwitcherOpen((v) => !v)}
            title={curExit ? `${curExit.name} (${curExit.expectedIp || curExit.node.server})` : '添加独享出口'}
            className={cn(
              'rounded-lg transition-colors cursor-pointer flex items-center gap-2.5 text-left',
              collapsed
                ? 'mx-auto h-10 w-10 justify-center hover:bg-accent/60'
                : 'w-full p-2 border border-border bg-card hover:bg-accent/50 shadow-2xs',
            )}
          >
            <div
              className={cn(
                'h-7 w-7 rounded-md flex items-center justify-center shrink-0 text-xs font-bold',
                ok
                  ? 'bg-primary text-primary-foreground'
                  : blocked || airportDown
                    ? 'bg-rose-500 text-white'
                    : checking
                      ? 'bg-amber-500 text-white'
                      : 'bg-secondary text-foreground',
              )}
            >
              <ShieldCheck className="h-4 w-4" />
            </div>
            {!collapsed && (
              <>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold truncate">
                    {profile.overseasMode === 'airport'
                      ? '直连机场模式'
                      : curExit?.name || '出口守护 ExitGuard'}
                  </div>
                  <div className="text-[11px] font-mono text-muted-foreground truncate">
                    {profile.overseasMode === 'airport'
                      ? status?.exit.observed || '不经独享出口'
                      : status?.exit.observed || curExit?.expectedIp || curExit?.node.server || '点击配置出口'}
                  </div>
                </div>
                <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              </>
            )}
          </button>

          {switcherOpen && (
            <>
              <div className="fixed inset-0 z-30" onMouseDown={() => setSwitcherOpen(false)} />
              <div className="absolute left-2.5 top-full mt-1.5 z-40 w-60 rounded-xl border border-border bg-popover text-popover-foreground shadow-xl p-1.5 space-y-1">
                <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                  快速切换独享出口
                </div>
                {profile.exits.length === 0 ? (
                  <div className="px-2 py-2 text-xs text-muted-foreground">暂未配置独享出口</div>
                ) : (
                  profile.exits.map((ex) => {
                    const active = curExit?.id === ex.id && profile.overseasMode !== 'airport';
                    return (
                      <button
                        key={ex.id}
                        type="button"
                        onClick={async () => {
                          setSwitcherOpen(false);
                          await selectExit(ex.id);
                          if (profile.overseasMode === 'airport') await setOverseasMode('exit');
                        }}
                        className={cn(
                          'w-full rounded-lg px-2.5 py-1.5 text-left text-xs flex items-center justify-between gap-2 cursor-pointer',
                          active ? 'bg-accent font-semibold text-foreground' : 'hover:bg-accent/60',
                        )}
                      >
                        <div className="min-w-0">
                          <div className="truncate">{ex.name}</div>
                          <div className="font-mono text-[11px] text-muted-foreground truncate">
                            {ex.expectedIp || ex.node.server}
                          </div>
                        </div>
                        <Badge variant={active ? 'success' : 'secondary'}>{ex.node.protocol}</Badge>
                      </button>
                    );
                  })
                )}
                <div className="border-t border-border pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSwitcherOpen(false);
                      setPage('exit');
                    }}
                    className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs flex items-center gap-1.5 text-primary hover:bg-accent/60 cursor-pointer font-medium"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>管理 / 新增独享出口…</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Sidebar Navigation Groups */}
        <div className="flex-1 overflow-y-auto px-2.5 py-1 space-y-4">
          <div className="space-y-0.5">
            {!collapsed && (
              <div className="px-2 pb-1 text-[11px] font-semibold text-muted-foreground tracking-wide">
                控制台
              </div>
            )}
            {NAV_ITEMS.filter((i) => i.group === 'platform').map(({ id, label, short, Icon }) => {
              const active = page === id;
              return (
                <button
                  key={id}
                  type="button"
                  title={collapsed ? `${label} (${short})` : undefined}
                  onClick={() => setPage(id)}
                  className={cn(
                    'w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13px] transition-colors cursor-pointer',
                    collapsed && 'justify-center px-0',
                    active
                      ? 'bg-accent text-foreground font-semibold shadow-2xs'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={cn('h-4 w-4 shrink-0', active && 'text-primary')} />
                    {!collapsed && <span className="truncate">{label}</span>}
                  </span>
                  {!collapsed && <span className="font-mono text-[11px] text-muted-foreground/75">{short}</span>}
                </button>
              );
            })}
          </div>

          <div className="space-y-0.5">
            {!collapsed && (
              <div className="px-2 pb-1 text-[11px] font-semibold text-muted-foreground tracking-wide">
                安全与系统
              </div>
            )}
            {NAV_ITEMS.filter((i) => i.group === 'security').map(({ id, label, short, Icon }) => {
              const active = page === id;
              return (
                <button
                  key={id}
                  type="button"
                  title={collapsed ? `${label} (${short})` : undefined}
                  onClick={() => setPage(id)}
                  className={cn(
                    'w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13px] transition-colors cursor-pointer',
                    collapsed && 'justify-center px-0',
                    active
                      ? 'bg-accent text-foreground font-semibold shadow-2xs'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={cn('h-4 w-4 shrink-0', active && 'text-primary')} />
                    {!collapsed && <span className="truncate">{label}</span>}
                  </span>
                  {!collapsed && <span className="font-mono text-[11px] text-muted-foreground/75">{short}</span>}
                </button>
              );
            })}
          </div>
        </div>

        {/* Sidebar Bottom Protection Footer */}
        <div className="p-2.5 border-t border-sidebar-border">
          {collapsed ? (
            <div className="flex flex-col items-center gap-2.5">
              <button
                type="button"
                title="展开侧边栏 (⌘B)"
                onClick={() => update((p) => ({ ...p, sidebarCollapsed: false }))}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
              <span
                title={ok ? '已保护' : blocked || airportDown ? '已阻断' : checking ? '核验中' : '未连接'}
                className={cn(
                  'h-2.5 w-2.5 rounded-full',
                  ok
                    ? 'bg-primary'
                    : blocked || airportDown
                      ? 'bg-rose-500'
                      : checking
                        ? 'bg-amber-500 animate-pulse'
                        : 'bg-muted-foreground/45',
                )}
              />
              {status?.kill_switch_active && (
                <span title="pf 防火墙断网保护已生效">
                  <Lock className="h-3.5 w-3.5 text-primary" />
                </span>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-card px-2.5 py-2 text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-medium">
                  <span
                    className={cn(
                      'h-2 w-2 rounded-full',
                      ok
                        ? 'bg-primary'
                        : blocked || airportDown
                          ? 'bg-rose-500'
                          : checking
                            ? 'bg-amber-500 animate-pulse'
                            : 'bg-muted-foreground/45',
                    )}
                  />
                  <span>{ok ? '已锁定保护' : blocked || airportDown ? '阻断保护中' : checking ? '核验出口…' : '未连接'}</span>
                </span>
                {status?.kill_switch_active && <Badge variant="success">pf 断网保护</Badge>}
              </div>
              <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono">
                <span>代理 127.0.0.1:{profile.ports.mixed}</span>
                <button
                  type="button"
                  onClick={copyProxyCmd}
                  title="复制终端 export 代理命令"
                  className="text-primary hover:underline cursor-pointer inline-flex items-center gap-0.5 font-sans"
                >
                  <Copy className="h-3 w-3" />
                  复制
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* ---- Right Workspace Column ---- */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Unified shadcn-admin Header Bar */}
        <header
          data-tauri-drag-region
          className="h-12 border-b border-border bg-card/85 backdrop-blur-md px-5 flex items-center justify-between gap-3 shrink-0"
        >
          <div data-tauri-drag-region className="flex items-center gap-2 min-w-0">
            <span data-tauri-drag-region className="text-xs text-muted-foreground hidden sm:inline">
              ExitGuard
            </span>
            <span data-tauri-drag-region className="text-xs text-muted-foreground hidden sm:inline">
              /
            </span>
            <h1 data-tauri-drag-region className="text-sm font-semibold truncate">
              {curNav.label}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Global ⌘K Command Search Trigger */}
            <button
              type="button"
              onClick={onOpenCmdk}
              className="h-8 rounded-lg border border-border bg-background hover:bg-accent/60 px-2.5 text-xs text-muted-foreground flex items-center gap-3 cursor-pointer transition-colors"
            >
              <span className="flex items-center gap-1.5">
                <Search className="h-3.5 w-3.5" />
                <span className="hidden md:inline">搜索命令、出口或规则…</span>
                <span className="md:hidden">命令</span>
              </span>
              <Kbd>⌘K</Kbd>
            </button>

            {/* 3-Mode Segmented Control */}
            <div className="hidden sm:inline-flex h-8 items-center rounded-lg border border-border bg-secondary p-0.5">
              {MODE_TABS.map((m) => {
                const active = profile.overseasMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={busy}
                    onClick={() => setOverseasMode(m.id)}
                    className={cn(
                      'h-7 px-2.5 rounded-md text-xs transition-all cursor-pointer disabled:opacity-50',
                      active
                        ? 'bg-card text-foreground font-semibold shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {/* Quick Light / Dark Toggle */}
            <Button
              variant="outline"
              size="icon"
              title="切换浅色 / 深色主题"
              onClick={toggleDarkQuick}
            >
              <Sun className="h-3.5 w-3.5 hidden dark:block" />
              <Moon className="h-3.5 w-3.5 block dark:hidden" />
            </Button>

            {/* Global Primary Connect / Disconnect CTA */}
            {!helperOk ? (
              <Button variant="default" size="sm" onClick={() => setPage('settings')}>
                安装系统服务
              </Button>
            ) : !ready.ok ? (
              <Button variant="default" size="sm" onClick={() => setPage(ready.target ?? 'exit')}>
                {ready.label}
              </Button>
            ) : running ? (
              <Button variant="destructive" size="sm" disabled={busy} onClick={disconnect}>
                <Power className="h-3.5 w-3.5" />
                断开
              </Button>
            ) : (
              <Button variant="default" size="sm" disabled={busy} onClick={connect}>
                <Power className="h-3.5 w-3.5" />
                {busy ? '启动中…' : '一键连接'}
              </Button>
            )}
          </div>
        </header>

        {/* Scrollable Main View */}
        <main className="flex-1 overflow-y-auto p-5">
          <div className="mx-auto max-w-[1160px] space-y-4">
            {!isTauri() && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-500">
                浏览器预览模式：系统守护服务不可用，请通过 Tauri 桌面客户端运行。
              </div>
            )}
            {error && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-400 flex items-start justify-between gap-3">
                <pre className="m-0 whitespace-pre-wrap font-mono text-xs flex-1 select-text">{error}</pre>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="rounded p-0.5 hover:bg-rose-500/20 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {children}
          </div>
        </main>
      </div>

      {/* Bottom Right shadcn Toast */}
      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-50 rounded-lg border border-border bg-popover text-popover-foreground px-4 py-2.5 text-xs font-medium shadow-xl">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
