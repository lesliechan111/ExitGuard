// Deterministic end-to-end routing integration test using real `sing-box` instances and local
// mock target servers (zero external network / GFW dependency).
// Tests:
//  1. `exit` mode: fail-closed startup, 2-hop chain (`client -> relay -> exit-1`), hot-switching
//     `exit-1 -> exit-2` via Clash API, Lockdown rejection, and zero fallback when an exit dies.
//  2. `ai_split` mode: AI domains (`claude.ai`) go through `exit-1` and get blocked on Lockdown,
//     while non-AI overseas (`github.com`, `youtube.com`) go directly through `relay`.
//  3. `airport` mode: works with zero dedicated exits (`exits: []`), routing all overseas to `relay`.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generateConfig } from '../src/core/config';
import { parseUri } from '../src/core/uri';
import type { OverseasMode } from '../src/core/types';

const SB = process.env.SING_BOX ?? '/opt/homebrew/bin/sing-box';
const RULE_DIR = resolve(__dirname, '../src-tauri/resources/rules');
const dir = mkdtempSync(join(tmpdir(), 'eg-it-'));
const procs: ChildProcess[] = [];
const servers: Server[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function startEchoServer(port: number, tag: string): Promise<void> {
  return new Promise((res) => {
    const s = createServer((_req, reply) => {
      reply.writeHead(200, { 'Content-Type': 'text/plain' });
      reply.end(tag);
    });
    servers.push(s);
    s.listen(port, '127.0.0.1', () => res());
  });
}

function runSb(name: string, cfg: unknown): ChildProcess {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify(cfg, null, 2));
  const p = spawn(SB, ['run', '-c', file, '-D', dir], { stdio: ['ignore', 'ignore', 'pipe'] });
  p.stderr!.on('data', (d) => process.env.VERBOSE && process.stderr.write(`[${name}] ${d}`));
  procs.push(p);
  return p;
}

async function curl(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((res) => {
    const p = spawn('curl', ['-s', '-m', '6', ...args]);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', (code) => res({ code: code ?? -1, out: out.trim() }));
  });
}

const clash = (port: number, method: string, path: string, body?: unknown) =>
  curl([
    '-X',
    method,
    '-H',
    'Authorization: Bearer s3cret',
    ...(body ? ['-H', 'Content-Type: application/json', '-d', JSON.stringify(body)] : []),
    `http://127.0.0.1:${port}${path}`,
  ]);

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
}

function spawnClient(mode: OverseasMode, basePort: number, withExits = true, airportDomains?: string[]): ChildProcess {
  const { config } = generateConfig({
    relayNodes: [parseUri('socks5://r:r@127.0.0.1:21080#relay-hk')],
    exits: withExits
      ? [
          { id: 'e1', name: 'US Exit 1', node: parseUri('127.0.0.1:21081:u1:p1'), relayMode: 'airport' },
          { id: 'e2', name: 'JP Exit 2', node: parseUri('127.0.0.1:21082:u2:p2'), relayMode: 'airport' },
        ]
      : [],
    selectedExitId: 'e1',
    overseasMode: mode,
    pinnedExitRules: withExits
      ? [{ exitId: 'e1', domains: ['=api.weixin.qq.com', 'img-*.custom-cdn.example'] }]
      : undefined,
    directDomains: [
      'weixin.qq.com',
      'wechat.com',
      'wx.qq.com',
      'wx.gtimg.com',
      'qpic.cn',
      'qlogo.cn',
      'servicewechat.com',
      '*myinternal*',
    ],
    airportDomains,
    dnsMode: 'fakeip',
    ports: { mixed: basePort, probe: basePort + 1, clash: basePort + 2 },
    clashSecret: 's3cret',
    ruleDir: RULE_DIR,
    dataDir: (() => { const d = join(dir, mode); mkdirSync(d, { recursive: true }); return d; })(),
    logLevel: 'warn',
    startInLockdown: mode !== 'airport',
  }) as { config: any };
  config.inbounds = config.inbounds.filter((i: any) => i.type !== 'tun');
  config.route.auto_detect_interface = false;
  // Redirect domestic `direct` route rules to our local mock server (sing-box 1.13+ route rule override).
  for (const r of config.route.rules) {
    if (r.outbound === 'direct' && !r.ip_is_private) {
      r.override_address = '127.0.0.1';
      r.override_port = 21093;
    }
  }
  return runSb(`client-${mode}`, config);
}

async function main() {
  await Promise.all([
    startEchoServer(21090, 'AIRPORT_EGRESS'),
    startEchoServer(21091, 'EXIT_1_EGRESS'),
    startEchoServer(21092, 'EXIT_2_EGRESS'),
    startEchoServer(21093, 'CN_DIRECT'),
  ]);

  // Mock airport relay: forwards exit ports to local exit SOCKS servers, and direct internet traffic to 21090.
  runSb('relay', {
    log: { level: 'warn' },
    inbounds: [{ type: 'socks', listen: '127.0.0.1', listen_port: 21080, users: [{ username: 'r', password: 'r' }] }],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: {
      rules: [
        { port: [21081, 21082], outbound: 'direct' },
        { outbound: 'direct', override_address: '127.0.0.1', override_port: 21090 },
      ],
      final: 'direct',
    },
  });
  runSb('exit1', {
    log: { level: 'warn' },
    inbounds: [{ type: 'socks', listen: '127.0.0.1', listen_port: 21081, users: [{ username: 'u1', password: 'p1' }] }],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: { rules: [{ outbound: 'direct', override_address: '127.0.0.1', override_port: 21091 }], final: 'direct' },
  });
  const exit2 = runSb('exit2', {
    log: { level: 'warn' },
    inbounds: [{ type: 'socks', listen: '127.0.0.1', listen_port: 21082, users: [{ username: 'u2', password: 'p2' }] }],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: { rules: [{ outbound: 'direct', override_address: '127.0.0.1', override_port: 21092 }], final: 'direct' },
  });

  // ---- Suite 1: `exit` mode + multi-exit hot switch
  const c1 = spawnClient('exit', 27890);
  await sleep(1200);

  const pre = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://claude.ai/ip']);
  check('exit mode: fail-closed before verification', pre.out === '', `code=${pre.code}`);

  const probe1 = await curl(['-x', 'socks5h://127.0.0.1:27891', 'http://api.ipify.org/']);
  check('exit mode: probe reaches Exit 1 via relay chain', probe1.out === 'EXIT_1_EGRESS', probe1.out);

  await clash(27892, 'PATCH', '/configs', { mode: 'Rule' });
  const r1 = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://claude.ai/ip']);
  const yt1 = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://youtube.com/ip']);
  const cn1 = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://www.baidu.com/ip']);
  check('exit mode: Claude + YouTube both use Exit 1', r1.out === 'EXIT_1_EGRESS' && yt1.out === 'EXIT_1_EGRESS', `${r1.out}, ${yt1.out}`);
  check('exit mode: domestic Baidu goes direct', cn1.out === 'CN_DIRECT', cn1.out);

  // Hot-switch from Exit 1 -> Exit 2 via Clash API
  await clash(27892, 'PUT', '/proxies/exit', { name: 'exit-e2' });
  const r2 = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://claude.ai/ip']);
  const probe2 = await curl(['-x', 'socks5h://127.0.0.1:27891', 'http://api.ipify.org/']);
  const wxPinned = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://api.weixin.qq.com/ip']);
  const wxSubDirect = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://sub.api.weixin.qq.com/ip']);
  const mpDirect = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://mp.weixin.qq.com/ip']);
  const qpicDirect = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://mmbiz.qpic.cn/ip']);
  const wxMediaDirect = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://1500020991.vodplayer.wxamedia.com/ip']);
  const wildcardPinned = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://img-01.custom-cdn.example/ip']);
  const kwDirect = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://portal.myinternal.corp/ip']);
  const qqDirect = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://www.qq.com/ip']);
  check('multi-exit hot switch: traffic & probe move to Exit 2', r2.out === 'EXIT_2_EGRESS' && probe2.out === 'EXIT_2_EGRESS', r2.out);
  check(
    'exact & fuzzy matching: =api.weixin.qq.com & wildcard stay pinned to Exit 1 while mp.weixin.qq.com, sub.api.weixin.qq.com, mmbiz.qpic.cn, wxamedia.com & *myinternal* go CN direct',
    wxPinned.out === 'EXIT_1_EGRESS' &&
      wildcardPinned.out === 'EXIT_1_EGRESS' &&
      wxSubDirect.out === 'CN_DIRECT' &&
      mpDirect.out === 'CN_DIRECT' &&
      qpicDirect.out === 'CN_DIRECT' &&
      wxMediaDirect.out === 'CN_DIRECT' &&
      kwDirect.out === 'CN_DIRECT' &&
      qqDirect.out === 'CN_DIRECT',
    `wx=${wxPinned.out} wild=${wildcardPinned.out} sub=${wxSubDirect.out} mp=${mpDirect.out} qpic=${qpicDirect.out} media=${wxMediaDirect.out} kw=${kwDirect.out} qq=${qqDirect.out}`,
  );

  // Kill Exit 2 while Relay AND Exit 1 stay UP -> must NEVER fall back to Relay or auto-jump to Exit 1!
  exit2.kill('SIGKILL');
  await sleep(300);
  const dead = await curl(['-x', 'socks5h://127.0.0.1:27890', 'http://claude.ai/ip']);
  check('no auto-fallback to Airport or Exit 1 when selected Exit 2 dies', dead.out === '', `out=${dead.out} code=${dead.code}`);
  c1.kill('SIGTERM');

  // ---- Suite 2: `ai_split` mode (ONLY selected `youtube.com` -> Airport; ALL other overseas incl. GitHub, Google Account, Claude -> Exit 1!)
  const c2 = spawnClient('ai_split', 27900, true, ['youtube.com', 'googlevideo.com']);
  await sleep(1200);
  // Before unlock (Lockdown): both Claude AND unconfigured GitHub are blocked, while selected YouTube uses Airport!
  const aiLocked = await curl(['-x', 'socks5h://127.0.0.1:27900', 'http://claude.ai/ip']);
  const ghLocked = await curl(['-x', 'socks5h://127.0.0.1:27900', 'http://github.com/ip']);
  const ytLocked = await curl(['-x', 'socks5h://127.0.0.1:27900', 'http://www.youtube.com/ip']);
  check(
    'ai_split mode: Claude & unconfigured GitHub blocked during Lockdown while selected YouTube uses Airport',
    aiLocked.out === '' && ghLocked.out === '' && ytLocked.out === 'AIRPORT_EGRESS',
    `ai=${aiLocked.out} gh=${ghLocked.out} yt=${ytLocked.out}`,
  );

  await clash(27902, 'PATCH', '/configs', { mode: 'Rule' });
  const aiOk = await curl(['-x', 'socks5h://127.0.0.1:27900', 'http://claude.ai/ip']);
  const ghDefaultExit = await curl(['-x', 'socks5h://127.0.0.1:27900', 'http://github.com/ip']);
  const gAccExit = await curl(['-x', 'socks5h://127.0.0.1:27900', 'http://accounts.google.com/ip']);
  const ytSplit = await curl(['-x', 'socks5h://127.0.0.1:27900', 'http://www.youtube.com/ip']);
  const cnSplit = await curl(['-x', 'socks5h://127.0.0.1:27900', 'http://www.baidu.com/ip']);
  check(
    'ai_split mode: Claude, Google Account, and unconfigured GitHub all default to Exit 1',
    aiOk.out === 'EXIT_1_EGRESS' && ghDefaultExit.out === 'EXIT_1_EGRESS' && gAccExit.out === 'EXIT_1_EGRESS',
    `${aiOk.out}, ${ghDefaultExit.out}, ${gAccExit.out}`,
  );
  check(
    'ai_split mode: only selected YouTube uses Airport & Baidu goes CN direct',
    ytSplit.out === 'AIRPORT_EGRESS' && cnSplit.out === 'CN_DIRECT',
    `${ytSplit.out}, ${cnSplit.out}`,
  );
  c2.kill('SIGTERM');

  // ---- Suite 3: `airport` mode (zero dedicated exits configured)
  const c3 = spawnClient('airport', 27910, false);
  await sleep(1200);
  const aiAirport = await curl(['-x', 'socks5h://127.0.0.1:27910', 'http://claude.ai/ip']);
  const probeAirport = await curl(['-x', 'socks5h://127.0.0.1:27911', 'http://api.ipify.org/']);
  const cnAirport = await curl(['-x', 'socks5h://127.0.0.1:27910', 'http://www.baidu.com/ip']);
  check('airport mode: works with 0 exits, overseas -> Airport & CN -> Direct', aiAirport.out === 'AIRPORT_EGRESS' && probeAirport.out === 'AIRPORT_EGRESS' && cnAirport.out === 'CN_DIRECT', `${aiAirport.out}, ${cnAirport.out}`);
  c3.kill('SIGTERM');
}

main()
  .catch((e) => {
    console.error(e);
    failed++;
  })
  .finally(() => {
    procs.forEach((p) => p.kill('SIGTERM'));
    servers.forEach((s) => s.close());
    console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
    process.exit(failed ? 1 : 0);
  });
