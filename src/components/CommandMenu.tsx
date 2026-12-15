import { useEffect } from 'react';
import { Command } from 'cmdk';
import {
  Activity,
  ArrowLeftRight,
  Copy,
  Globe,
  Laptop,
  Lock,
  Moon,
  Palette,
  Power,
  Radio,
  Search,
  Settings as SettingsIcon,
  Shield,
  ShieldCheck,
  Sun,
  Zap,
} from 'lucide-react';
import { useStore } from '../lib/store';
import { buildTerminalProxyCmd } from '../lib/utils';
import type { UiThemeMode, UiThemePreset } from '../lib/profile';
import { Kbd } from './ui/primitives';

export function CommandMenu({
  open,
  setOpen,
  onNavigate,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  onNavigate: (page: string) => void;
}) {
  const {
    profile,
    update,
    status,
    connect,
    disconnect,
    selectExit,
    setOverseasMode,
    setKillSwitch,
    refreshSubscriptions,
    toast,
  } = useStore();

  const running = !!status?.running;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(!open);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  if (!open) return null;

  const run = (fn: () => void | Promise<void>) => {
    setOpen(false);
    void fn();
  };

  const copyEnv = async () => {
    await navigator.clipboard.writeText(buildTerminalProxyCmd(profile.ports.mixed));
    toast(`已复制终端代理环境变量 (127.0.0.1:${profile.ports.mixed})`);
  };

  const setThemeMode = (uiTheme: UiThemeMode) => update((p) => ({ ...p, uiTheme }));
  const setPreset = (uiPreset: UiThemePreset) => update((p) => ({ ...p, uiPreset }));

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 backdrop-blur-[2px] pt-20 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <Command
        label="全局快捷命令面板"
        className="w-full max-w-lg rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden"
      >
        <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <Command.Input
            autoFocus
            placeholder="搜索命令、独享出口、分流模式或设置…"
            className="flex-1 bg-transparent text-[13.5px] text-foreground placeholder:text-muted-foreground outline-none select-text"
          />
          <Kbd>ESC</Kbd>
        </div>

        <Command.List className="max-h-80 overflow-y-auto p-2">
          <Command.Empty className="py-6 text-center text-xs text-muted-foreground">
            未找到匹配命令
          </Command.Empty>

          <Command.Group heading="连接与防线动作">
            <Command.Item
              value="connect disconnect 连接 断开 开关"
              onSelect={() => run(() => (running ? disconnect() : connect()))}
            >
              <span className="flex items-center gap-2.5">
                <Power className="h-4 w-4 text-primary" />
                <span>{running ? '断开当前保护连接' : '一键启动保护连接'}</span>
              </span>
              <span className="text-xs text-muted-foreground">{running ? '运行中' : '待机'}</span>
            </Command.Item>

            <Command.Item
              value="kill switch pf 断网保护 防火墙"
              onSelect={() => run(() => setKillSwitch(!status?.kill_switch))}
            >
              <span className="flex items-center gap-2.5">
                <Lock className="h-4 w-4 text-primary" />
                <span>{status?.kill_switch ? '关闭 pf 防火墙断网保护' : '开启 pf 防火墙断网保护'}</span>
              </span>
              <span className="text-xs text-muted-foreground">{status?.kill_switch ? '已开启' : '未开启'}</span>
            </Command.Item>

            <Command.Item value="copy terminal proxy export 复制 终端 代理 环境变量" onSelect={() => run(copyEnv)}>
              <span className="flex items-center gap-2.5">
                <Copy className="h-4 w-4 text-muted-foreground" />
                <span>复制终端代理命令 (export https_proxy=…)</span>
              </span>
              <span className="font-mono text-xs text-muted-foreground">:{profile.ports.mixed}</span>
            </Command.Item>

            {profile.subscriptions.some((s) => !!s.url) && (
              <Command.Item
                value="refresh subscription 更新 刷新 机场 订阅"
                onSelect={() => run(async () => { await refreshSubscriptions({ force: true, silent: false }); })}
              >
                <span className="flex items-center gap-2.5">
                  <Radio className="h-4 w-4 text-muted-foreground" />
                  <span>立即更新全部机场订阅</span>
                </span>
              </Command.Item>
            )}
          </Command.Group>

          {profile.exits.length > 0 && (
            <Command.Group heading="秒级热切换独享出口">
              {profile.exits.map((ex) => {
                const active = profile.selectedExitId === ex.id && profile.overseasMode !== 'airport';
                return (
                  <Command.Item
                    key={ex.id}
                    value={`exit 切换出口 ${ex.name} ${ex.expectedIp} ${ex.node.server} ${ex.node.protocol}`}
                    onSelect={() =>
                      run(async () => {
                        await selectExit(ex.id);
                        if (profile.overseasMode === 'airport') await setOverseasMode('exit');
                      })
                    }
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
                      <span className="truncate">
                        切换至：<b>{ex.name}</b>
                      </span>
                      <span className="font-mono text-xs text-muted-foreground truncate">
                        {ex.expectedIp || ex.node.server}
                      </span>
                    </span>
                    {active && <span className="text-xs font-semibold text-primary">当前使用</span>}
                  </Command.Item>
                );
              })}
            </Command.Group>
          )}

          <Command.Group heading="海外出网模式">
            <Command.Item value="mode exit 全部走独享出口 锁定" onSelect={() => run(() => setOverseasMode('exit'))}>
              <span className="flex items-center gap-2.5">
                <Shield className="h-4 w-4 text-primary" />
                <span>模式：全部走独享出口（严格锁 IP）</span>
              </span>
              {profile.overseasMode === 'exit' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
            <Command.Item value="mode split 按需分流走机场 流媒体" onSelect={() => run(() => setOverseasMode('ai_split'))}>
              <span className="flex items-center gap-2.5">
                <Zap className="h-4 w-4 text-blue-500" />
                <span>模式：按需分流走机场（双流光）</span>
              </span>
              {profile.overseasMode === 'ai_split' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
            <Command.Item value="mode airport 直连机场 省流量" onSelect={() => run(() => setOverseasMode('airport'))}>
              <span className="flex items-center gap-2.5">
                <Globe className="h-4 w-4 text-blue-500" />
                <span>模式：直连机场（不消耗独享流量）</span>
              </span>
              {profile.overseasMode === 'airport' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
          </Command.Group>

          <Command.Group heading="页面跳转">
            <Command.Item value="nav dashboard 概览 控制台 首页" onSelect={() => run(() => onNavigate('dashboard'))}>
              <span className="flex items-center gap-2.5"><Shield className="h-4 w-4" /><span>前往：概览控制台</span></span>
              <Kbd>⌘1</Kbd>
            </Command.Item>
            <Command.Item value="nav exit 独享出口 IP 管理 添加" onSelect={() => run(() => onNavigate('exit'))}>
              <span className="flex items-center gap-2.5"><ShieldCheck className="h-4 w-4" /><span>前往：独享出口池</span></span>
              <Kbd>⌘2</Kbd>
            </Command.Item>
            <Command.Item value="nav nodes 机场订阅 节点" onSelect={() => run(() => onNavigate('nodes'))}>
              <span className="flex items-center gap-2.5"><Radio className="h-4 w-4" /><span>前往：机场订阅源</span></span>
              <Kbd>⌘3</Kbd>
            </Command.Item>
            <Command.Item value="nav connections 实时连接 监控 分流" onSelect={() => run(() => onNavigate('connections'))}>
              <span className="flex items-center gap-2.5"><ArrowLeftRight className="h-4 w-4" /><span>前往：实时连接表</span></span>
              <Kbd>⌘4</Kbd>
            </Command.Item>
            <Command.Item value="nav diagnostics 一键体检 纯净度 泄漏" onSelect={() => run(() => onNavigate('diagnostics'))}>
              <span className="flex items-center gap-2.5"><Activity className="h-4 w-4" /><span>前往：一键纯净度体检</span></span>
              <Kbd>⌘5</Kbd>
            </Command.Item>
            <Command.Item value="nav settings 设置 自定义分流 备份" onSelect={() => run(() => onNavigate('settings'))}>
              <span className="flex items-center gap-2.5"><SettingsIcon className="h-4 w-4" /><span>前往：系统设置</span></span>
              <Kbd>⌘,</Kbd>
            </Command.Item>
          </Command.Group>

          <Command.Group heading="TweakCN 外观与色板">
            <Command.Item value="theme dark 深色 暗黑" onSelect={() => run(() => setThemeMode('dark'))}>
              <span className="flex items-center gap-2.5"><Moon className="h-4 w-4" /><span>外观：深色模式</span></span>
              {profile.uiTheme === 'dark' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
            <Command.Item value="theme light 浅色 亮色" onSelect={() => run(() => setThemeMode('light'))}>
              <span className="flex items-center gap-2.5"><Sun className="h-4 w-4" /><span>外观：浅色模式</span></span>
              {profile.uiTheme === 'light' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
            <Command.Item value="theme system 跟随系统 自动" onSelect={() => run(() => setThemeMode('system'))}>
              <span className="flex items-center gap-2.5"><Laptop className="h-4 w-4" /><span>外观：跟随 macOS 系统</span></span>
              {profile.uiTheme === 'system' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
            <Command.Item value="preset emerald 翡翠绿 默认" onSelect={() => run(() => setPreset('emerald'))}>
              <span className="flex items-center gap-2.5"><Palette className="h-4 w-4 text-emerald-500" /><span>色板：Zinc 护盾翡翠绿</span></span>
              {profile.uiPreset === 'emerald' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
            <Command.Item value="preset linear 靛蓝 石板" onSelect={() => run(() => setPreset('linear'))}>
              <span className="flex items-center gap-2.5"><Palette className="h-4 w-4 text-indigo-500" /><span>色板：Linear 极客靛蓝</span></span>
              {profile.uiPreset === 'linear' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
            <Command.Item value="preset claude 暖陶 暖岩" onSelect={() => run(() => setPreset('claude'))}>
              <span className="flex items-center gap-2.5"><Palette className="h-4 w-4 text-orange-500" /><span>色板：Claude 暖岩护眼</span></span>
              {profile.uiPreset === 'claude' && <span className="text-xs text-primary">✓</span>}
            </Command.Item>
          </Command.Group>
        </Command.List>
      </Command>
    </div>
  );
}
