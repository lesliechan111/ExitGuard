import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { listen } from '@tauri-apps/api/event';
import { parseSubscription } from '../core/subscription';
import { exitOutboundTag, type OverseasMode } from '../core/types';
import { api, errMsg, isTauri, type HelperInfo, type HelperStatus } from './api';
import {
  activeExit,
  buildConfig,
  checkReady,
  defaultProfile,
  parseProfile,
  parseUserInfo,
  type Profile,
} from './profile';

interface Store {
  profile: Profile;
  update: (fn: (p: Profile) => Profile) => void;
  status: HelperStatus | null;
  info: HelperInfo | null;
  busy: boolean;
  error: string | null;
  setError: (e: string | null) => void;
  toast: (msg: string) => void;
  toastMsg: string | null;
  refresh: () => Promise<void>;
  connect: () => Promise<void>;
  connectWith: (nextProfile?: Profile) => Promise<void>;
  disconnect: () => Promise<void>;
  selectExit: (exitId: string) => Promise<void>;
  setOverseasMode: (mode: OverseasMode) => Promise<void>;
  setKillSwitch: (on: boolean) => Promise<void>;
  refreshSubscriptions: (opts?: { force?: boolean; silent?: boolean }) => Promise<number>;
  clash: <T = any>(method: string, path: string, body?: unknown) => Promise<T>;
}

const Ctx = createContext<Store | null>(null);

function looksLikeHtml(text: string): boolean {
  return /^\s*(<!doctype\s+html|<html[\s>])/i.test(text);
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile>(defaultProfile());
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<HelperStatus | null>(null);
  const [info, setInfo] = useState<HelperInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const profileRef = useRef<Profile>(profile);
  profileRef.current = profile;

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(null), 2600);
  }, []);

  useEffect(() => {
    if (!isTauri()) {
      setLoaded(true);
      return;
    }
    api.loadProfile().then((raw) => {
      const parsed = parseProfile(raw);
      setProfile(parsed);
      if (parsed.hideDockIcon) {
        api.setDockVisible(false).catch(() => {});
      }
      setLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (loaded && isTauri()) api.saveProfile(JSON.stringify(profile, null, 2)).catch(() => {});
  }, [profile, loaded]);

  const update = useCallback((fn: (p: Profile) => Profile) => setProfile((p) => fn(p)), []);

  const refresh = useCallback(async () => {
    if (!isTauri()) return;
    const i = await api.helperInfo().catch(() => null);
    setInfo(i);
    if (i?.reachable) setStatus(await api.status().catch(() => null));
    else setStatus(null);
  }, []);

  useEffect(() => {
    refresh();
    const t = window.setInterval(refresh, 2500);
    return () => window.clearInterval(t);
  }, [refresh]);

  // Persist auto-locked IP back onto the active ExitItem so each exit remembers its own locked IP.
  useEffect(() => {
    if (!status?.running || status.enforce_lock === false) return;
    if (status.exit.state !== 'ok' || !status.exit.expected) return;
    const lockedIp = status.exit.expected;
    setProfile((prev) => {
      if (prev.overseasMode === 'airport') return prev;
      const cur = activeExit(prev);
      if (!cur || cur.expectedIp) return prev;
      return {
        ...prev,
        exits: prev.exits.map((e) => (e.id === cur.id ? { ...e, expectedIp: lockedIp } : e)),
      };
    });
  }, [status]);

  const connectWith = useCallback(
    async (override?: Profile) => {
      const p = override ?? profileRef.current;
      setBusy(true);
      setError(null);
      try {
        const curExit = activeExit(p);
        const enforceLock = p.overseasMode !== 'airport';
        const { config } = buildConfig(p);
        await api.helper({
          cmd: 'start',
          config,
          expected_exit_ip: enforceLock ? curExit?.expectedIp || null : null,
          probe_port: p.ports.probe,
          clash_port: p.ports.clash,
          clash_secret: p.clashSecret,
          check_interval_secs: p.checkInterval,
          enforce_lock: enforceLock,
        });
        await refresh();
        toast(enforceLock ? '已启动，正在校验独享出口 IP…' : '已切换为直连机场模式');
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setBusy(false);
      }
    },
    [refresh, toast],
  );

  const connect = useCallback(() => connectWith(), [connectWith]);

  const disconnect = useCallback(async () => {
    setBusy(true);
    try {
      await api.helper({ cmd: 'stop' });
      await refresh();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const clash = useCallback(
    <T,>(method: string, path: string, body?: unknown) =>
      api.clash<T>(profile.ports.clash, profile.clashSecret, method, path, body),
    [profile.ports.clash, profile.clashSecret],
  );

  const selectExit = useCallback(
    async (exitId: string) => {
      const curProfile = profileRef.current;
      const target = curProfile.exits.find((e) => e.id === exitId);
      if (!target) return;
      const next: Profile = { ...curProfile, selectedExitId: exitId };
      setProfile(next);

      if (!status?.running || next.overseasMode === 'airport') {
        toast(`已选中出口「${target.name}」`);
        return;
      }

      // Hot-switch via sing-box selector + helper SwitchExit; fall back to full reload if exit was newly added.
      try {
        await clash('PUT', '/proxies/exit', { name: exitOutboundTag(target.id) });
        await api.helper({
          cmd: 'switch_exit',
          expected_exit_ip: target.expectedIp || null,
          enforce_lock: true,
        });
        await refresh();
        toast(`已热切至「${target.name}」，正在校验出口 IP…`);
      } catch {
        await connectWith(next);
      }
    },
    [status?.running, clash, refresh, toast, connectWith],
  );

  const setOverseasMode = useCallback(
    async (mode: OverseasMode) => {
      const curProfile = profileRef.current;
      if (mode === curProfile.overseasMode) return;
      const next: Profile = { ...curProfile, overseasMode: mode };
      if (status?.running) {
        const ready = checkReady(next);
        if (!ready.ok) {
          toast(`无法切换：请先${ready.label}`);
          return;
        }
        setProfile(next);
        await connectWith(next);
      } else {
        setProfile(next);
      }
    },
    [status?.running, toast, connectWith],
  );

  const setKillSwitch = useCallback(
    async (on: boolean) => {
      try {
        await api.helper({ cmd: 'set_kill_switch', enabled: on });
        await refresh();
        toast(
          on
            ? status?.running
              ? '断网保护已开启并挂载生效'
              : '断网保护已开启（连接后自动挂载，断开/重启不锁 Wi-Fi）'
            : '断网保护已关闭',
        );
      } catch (e) {
        setError(errMsg(e));
      }
    },
    [refresh, toast, status?.running],
  );

  const subUpdatingRef = useRef(false);
  const refreshSubscriptions = useCallback(
    async (opts?: { force?: boolean; silent?: boolean }): Promise<number> => {
      if (!isTauri() || subUpdatingRef.current) return 0;
      const p = profileRef.current;
      const maxAgeMs = (p.subAutoUpdateHours || 24) * 3600_000;
      const nowMs = Date.now();
      const targets = p.subscriptions.filter(
        (s) => s.url && (opts?.force || (p.subAutoUpdateHours > 0 && nowMs - (s.updatedAt || 0) >= maxAgeMs)),
      );
      if (targets.length === 0) return 0;

      subUpdatingRef.current = true;
      let updatedCount = 0;
      try {
        const updates = new Map<string, { nodes: any[]; userinfo: any; errors: number; updatedAt: number }>();
        for (const s of targets) {
          try {
            const r = await api.fetchSubscription(s.url!);
            if (looksLikeHtml(r.body)) continue;
            const res = parseSubscription(r.body);
            if (res.nodes.length === 0) continue;
            updates.set(s.id, {
              nodes: res.nodes,
              userinfo: parseUserInfo(r.userinfo),
              errors: res.errors.length,
              updatedAt: Date.now(),
            });
            updatedCount++;
          } catch {
            /* keep previous working nodes on transient failure */
          }
        }
        if (updates.size > 0) {
          setProfile((prev) => ({
            ...prev,
            subscriptions: prev.subscriptions.map((s) => (updates.has(s.id) ? { ...s, ...updates.get(s.id)! } : s)),
          }));
          if (!opts?.silent) {
            toast(`已更新 ${updatedCount} 个机场订阅`);
          }
        } else if (!opts?.silent && opts?.force) {
          toast('订阅刷新未获取到新节点，已保留原节点');
        }
      } finally {
        subUpdatingRef.current = false;
      }
      return updatedCount;
    },
    [toast],
  );

  // Periodic silent auto-update for URL subscriptions.
  useEffect(() => {
    if (!loaded || !isTauri() || !profile.subAutoUpdateHours) return;
    const initTimer = window.setTimeout(() => {
      refreshSubscriptions({ silent: true }).then((n) => {
        if (n > 0) toast(`已在后台自动更新 ${n} 个机场订阅`);
      });
    }, 15_000);
    const intervalTimer = window.setInterval(() => {
      refreshSubscriptions({ silent: true }).then((n) => {
        if (n > 0) toast(`已在后台自动更新 ${n} 个机场订阅`);
      });
    }, 30 * 60_000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(intervalTimer);
    };
  }, [loaded, profile.subAutoUpdateHours, refreshSubscriptions, toast]);

  // Keep macOS menu bar tray menu in sync with live connection state, mode, and exit list.
  const lastTrayPayloadRef = useRef('');
  useEffect(() => {
    if (!loaded || !isTauri()) return;
    const running = !!status?.running;
    const curExit = activeExit(profile);
    const mode = profile.overseasMode;
    const st = status?.exit?.state;
    const locked = !!status?.exit?.lockdown;
    const formatExitBrief = (name: string, ip?: string | null) =>
      ip && !name.includes(ip) ? `${name} (${ip})` : name;

    let headline = '⚪ 未连接';
    if (running) {
      if (st === 'checking') {
        headline = '🟡 正在校验出口…';
      } else if (mode === 'airport') {
        headline =
          st === 'unreachable'
            ? '🔴 机场节点不可达'
            : `🟢 已保护 · 直连机场${status?.exit?.observed ? ` (${status.exit.observed})` : ''}`;
      } else if (locked || st === 'mismatch' || st === 'unreachable') {
        headline = `🔴 已阻断保护 · ${curExit?.name ?? '独享出口'}`;
      } else if (st === 'ok') {
        headline = `🟢 已保护 · ${formatExitBrief(
          curExit?.name ?? '独享出口',
          status?.exit?.observed ?? curExit?.expectedIp,
        )}`;
      } else {
        headline = '🟡 连接中…';
      }
    } else if (status?.last_error) {
      headline = '🔴 内核异常退出';
    }

    const ks = status?.kill_switch_active
      ? '断网保护：已挂载生效'
      : status?.kill_switch
        ? '断网保护：随连接启用'
        : '断网保护：未开启';
    const subline = status?.exit?.fault && running ? `${ks} · ${status.exit.message ?? ''}`.slice(0, 56) : ks;

    const payload = {
      running,
      headline,
      subline,
      mode,
      selected_exit_id: curExit?.id ?? '',
      exits: profile.exits.map((e) => ({
        id: e.id,
        label: formatExitBrief(e.name, e.expectedIp || e.node.server),
      })),
    };
    const serialized = JSON.stringify(payload);
    if (serialized === lastTrayPayloadRef.current) return;
    lastTrayPayloadRef.current = serialized;
    api.syncTray(payload).catch(() => {});
  }, [loaded, status, profile.overseasMode, profile.selectedExitId, profile.exits]);

  // Handle menu bar tray clicks (`toggle_connect`, `mode:*`, `exit:*`).
  const trayHandlersRef = useRef({
    running: false,
    mode: 'exit' as OverseasMode,
    connect,
    disconnect,
    setOverseasMode,
    selectExit,
  });
  trayHandlersRef.current = {
    running: !!status?.running,
    mode: profile.overseasMode,
    connect,
    disconnect,
    setOverseasMode,
    selectExit,
  };

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    listen<string>('tray-action', async (ev) => {
      const act = ev.payload;
      const h = trayHandlersRef.current;
      if (act === 'toggle_connect') {
        if (h.running) await h.disconnect();
        else await h.connect();
      } else if (act.startsWith('mode:')) {
        const m = act.slice('mode:'.length) as OverseasMode;
        if (m === 'exit' || m === 'ai_split' || m === 'airport') {
          await h.setOverseasMode(m);
        }
      } else if (act.startsWith('exit:')) {
        const id = act.slice('exit:'.length);
        await h.selectExit(id);
        if (h.mode === 'airport') {
          await h.setOverseasMode('exit');
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Native macOS system notification when dedicated exit drops/drifts into fail-closed Lockdown (and on recovery).
  const alertStateRef = useRef<'normal' | 'blocked'>('normal');
  const lastNotifyAtRef = useRef(0);
  useEffect(() => {
    if (!isTauri() || profile.notifyOnBlock === false) return;
    if (!status?.running) {
      if (status?.last_error && alertStateRef.current !== 'blocked') {
        alertStateRef.current = 'blocked';
        api.notifySystem('内核异常退出 · 防泄漏保护中', '系统服务保持断网保护，请打开主窗口查看详情').catch(() => {});
      } else if (!status?.last_error) {
        alertStateRef.current = 'normal';
      }
      return;
    }

    const st = status.exit.state;
    const isHardBlocked = st === 'mismatch' || st === 'unreachable';
    const nowMs = Date.now();

    if (isHardBlocked && alertStateRef.current !== 'blocked') {
      alertStateRef.current = 'blocked';
      if (nowMs - lastNotifyAtRef.current > 8_000) {
        lastNotifyAtRef.current = nowMs;
        const subtitle =
          st === 'mismatch' ? '出口 IP 异常变化 · 已阻断海外流量' : '出口不可达 · 已阻断保护';
        const body = status.exit.message || '已切断受保护海外连接，绝不回落到其他 IP';
        api.notifySystem(subtitle, body).catch(() => {});
      }
    } else if (st === 'ok' && !status.exit.lockdown && alertStateRef.current === 'blocked') {
      alertStateRef.current = 'normal';
      if (nowMs - lastNotifyAtRef.current > 5_000) {
        lastNotifyAtRef.current = nowMs;
        api
          .notifySystem('独享出口已恢复正常', `当前锁定出网 IP：${status.exit.observed || '已验证通过'}`)
          .catch(() => {});
      }
    }
  }, [status, profile.notifyOnBlock]);

  if (!loaded) return null;
  return (
    <Ctx.Provider
      value={{
        profile,
        update,
        status,
        info,
        busy,
        error,
        setError,
        toast,
        toastMsg,
        refresh,
        connect,
        connectWith,
        disconnect,
        selectExit,
        setOverseasMode,
        setKillSwitch,
        refreshSubscriptions,
        clash,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider missing');
  return s;
}
