import { useState } from 'react';
import { AppLayout } from './components/AppLayout';
import { CommandMenu } from './components/CommandMenu';
import { StoreProvider } from './lib/store';
import Connections from './pages/Connections';
import Dashboard from './pages/Dashboard';
import Diagnostics from './pages/Diagnostics';
import Exit from './pages/Exit';
import Nodes from './pages/Nodes';
import Settings from './pages/Settings';

function Shell() {
  const [page, setPage] = useState('dashboard');
  const [cmdkOpen, setCmdkOpen] = useState(false);

  return (
    <>
      <AppLayout page={page} setPage={setPage} onOpenCmdk={() => setCmdkOpen(true)}>
        {page === 'dashboard' && <Dashboard go={setPage} />}
        {page === 'exit' && <Exit />}
        {page === 'nodes' && <Nodes />}
        {page === 'connections' && <Connections />}
        {page === 'diagnostics' && <Diagnostics />}
        {page === 'settings' && <Settings />}
      </AppLayout>
      <CommandMenu open={cmdkOpen} setOpen={setCmdkOpen} onNavigate={setPage} />
    </>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}
