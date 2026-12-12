import { useState } from 'react';
import { StoreProvider, useStore } from './lib/store';
import Dashboard from './pages/Dashboard';
import Nodes from './pages/Nodes';
import Exit from './pages/Exit';
import Diagnostics from './pages/Diagnostics';
import Settings from './pages/Settings';
import { isTauri } from './lib/api';

const PAGES = [
  { id: 'dashboard', label: '概览', icon: 'M3 12l9-8 9 8v8a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  { id: 'exit', label: '出口 IP', icon: 'M12 2 4 6v6c0 5 3.4 8.6 8 10 4.6-1.4 8-5 8-10V6z' },
  { id: 'nodes', label: '机场订阅', icon: 'M4 6h16M4 12h16M4 18h10' },
  { id: 'diagnostics', label: '一键体检', icon: 'M3 12h4l3-7 4 14 3-7h4' },
  { id: 'settings', label: '设置', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8-3 2-1-2-4-2 .5-1.5-1.5L16 4h-4l-.5 2L10 7.5 8 7 6 11l2 1-2 1 2 4 2-.5 1.5 1.5.5 2h4l.5-2 1.5-1.5 2 .5 2-4z' },
];

function Shell() {
  const [page, setPage] = useState('dashboard');
  const { status, error, setError, toastMsg } = useStore();
  const running = !!status?.running;
  const checking = running && status?.exit.state === 'checking';
  const ok = running && !checking && status?.exit.state === 'ok' && !status.exit.lockdown;
  const blocked = running && !checking && (status?.exit.lockdown || status?.exit.state === 'mismatch' || status?.exit.state === 'unreachable');

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="drag" data-tauri-drag-region />
        <div className="brand">
          <div className={`brand-dot ${ok ? 'ok' : blocked ? 'blocked' : running ? 'checking' : ''}`} />
          <div>
            <b>出口守护</b>
            <small>ExitGuard</small>
          </div>
        </div>
        <nav>
          {PAGES.map((p) => (
            <button key={p.id} className={page === p.id ? 'active' : ''} onClick={() => setPage(p.id)}>
              <svg viewBox="0 0 24 24" width="18" height="18"><path d={p.icon} /></svg>
              {p.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className={`pill ${ok ? 'pass' : blocked ? 'fail' : running ? 'warn' : 'na'}`}>
            {ok ? '已保护' : blocked ? '已阻断' : running ? '校验中' : '未连接'}
          </span>
          {status?.kill_switch_active && <span className="pill pass">断网保护</span>}
        </div>
      </aside>
      <main>
        <div className="topdrag" data-tauri-drag-region />
        {!isTauri() && <div className="alert warn">浏览器预览模式：系统功能不可用，请通过 Tauri 运行。</div>}
        {error && (
          <div className="alert bad closable">
            <pre>{error}</pre>
            <button onClick={() => setError(null)}>×</button>
          </div>
        )}
        {page === 'dashboard' && <Dashboard go={setPage} />}
        {page === 'exit' && <Exit />}
        {page === 'nodes' && <Nodes />}
        {page === 'diagnostics' && <Diagnostics />}
        {page === 'settings' && <Settings />}
      </main>
      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}
