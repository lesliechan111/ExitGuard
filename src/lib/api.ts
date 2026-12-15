import { invoke } from '@tauri-apps/api/core';

export interface ExitStatus {
  state: 'idle' | 'checking' | 'ok' | 'mismatch' | 'unreachable';
  expected?: string | null;
  observed?: string | null;
  last_check?: number | null;
  lockdown: boolean;
  message?: string | null;
  fault?: 'local_offline' | 'relay_unreachable' | 'exit_auth' | 'exit_unreachable' | 'ip_mismatch' | string | null;
  relay_delay_ms?: number | null;
}

export interface TrayStatePayload {
  running: boolean;
  headline: string;
  subline: string;
  mode: string;
  selected_exit_id: string;
  exits: { id: string; label: string }[];
}

export interface HelperStatus {
  version: string;
  running: boolean;
  pid?: number | null;
  started_at?: number | null;
  clash_port?: number | null;
  enforce_lock?: boolean;
  exit: ExitStatus;
  kill_switch: boolean;
  kill_switch_active: boolean;
  dns_override: boolean;
  last_error?: string | null;
  restarts: number;
}

export interface HelperInfo {
  installed: boolean;
  reachable: boolean;
  version?: string | null;
  bundled_version: string;
  app_version?: string;
  data_dir: string;
}

export const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export const api = {
  helperInfo: () => invoke<HelperInfo>('helper_info'),
  helper: <T = unknown>(req: Record<string, unknown>) => invoke<T>('helper_call', { req }),
  status: () => invoke<HelperStatus>('helper_call', { req: { cmd: 'status' } }),
  installHelper: () => invoke<string>('install_helper'),
  uninstallHelper: () => invoke<string>('uninstall_helper'),
  fetchSubscription: (url: string) => invoke<{ body: string; userinfo?: string | null }>('fetch_subscription', { url }),
  clash: <T = any>(port: number, secret: string, method: string, path: string, body?: unknown) =>
    invoke<T>('clash_request', { port, secret, method, path, body: body ?? null }),
  diagnostics: () => invoke<any>('run_diagnostics'),
  conflicts: () => invoke<string[]>('detect_conflicts'),
  loadProfile: () => invoke<string | null>('load_profile'),
  saveProfile: (content: string) => invoke<void>('save_profile', { content }),
  saveBackupFile: (filename: string, content: string) =>
    invoke<string>('save_backup_file', { filename, content }),
  notifySystem: (subtitle: string, body: string) =>
    invoke<void>('notify_system', { subtitle, body }),
  syncTray: (state: TrayStatePayload) => invoke<void>('sync_tray', { state }),
  setDockVisible: (visible: boolean) => invoke<void>('set_dock_visible', { visible }),
};

export function errMsg(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}
