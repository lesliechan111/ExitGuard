import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { exitOutboundTag, type OverseasMode } from '../core/types';
import { api, errMsg, isTauri, type HelperInfo, type HelperStatus } from './api';
import { activeExit, buildConfig, checkReady, defaultProfile, parseProfile, type Profile } from './profile';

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
  clash: <T = any>(method: string, path: string, body?: unknown) => Promise<T>;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile>(defaultProfile());
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<HelperStatus | null>(null);
  const [info, setInfo] = useState<HelperInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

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
      setProfile(parseProfile(raw));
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
      const p = override ?? profile;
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
    [profile, refresh, toast],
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
      const target = profile.exits.find((e) => e.id === exitId);
      if (!target) return;
      const next: Profile = { ...profile, selectedExitId: exitId };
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
    [profile, status?.running, clash, refresh, toast, connectWith],
  );

  const setOverseasMode = useCallback(
    async (mode: OverseasMode) => {
      if (mode === profile.overseasMode) return;
      const next: Profile = { ...profile, overseasMode: mode };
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
    [profile, status?.running, toast, connectWith],
  );

  const setKillSwitch = useCallback(
    async (on: boolean) => {
      try {
        await api.helper({ cmd: 'set_kill_switch', enabled: on });
        await refresh();
        toast(on ? '断网保护已开启' : '断网保护已关闭');
      } catch (e) {
        setError(errMsg(e));
      }
    },
    [refresh, toast],
  );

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
