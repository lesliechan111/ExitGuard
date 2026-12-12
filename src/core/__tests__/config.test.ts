import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateConfig } from '../config';
import { parseUri } from '../uri';
import { parseSubscription } from '../subscription';
import { parseProfile } from '../../lib/profile';
import type { GenerateOptions } from '../types';

const RULE_DIR = resolve(__dirname, '../../../src-tauri/resources/rules');

function singBox(): string | null {
  for (const p of [process.env.SING_BOX, '/opt/homebrew/bin/sing-box', '/usr/local/bin/sing-box']) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

function base(over: Partial<GenerateOptions> = {}): GenerateOptions {
  const relay = parseSubscription(
    [
      'trojan://pw@hk.example.com:443?sni=hk.example.com#🇭🇰 香港 01',
      'vless://11111111-2222-3333-4444-555555555555@jp.example.com:443?security=reality&sni=www.apple.com&pbk=jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0&sid=6ba85179&flow=xtls-rprx-vision#🇯🇵 日本',
      `ss://${Buffer.from('aes-256-gcm:pw').toString('base64')}@sg.example.com:8388#direct`,
      'hy2://pw@us.example.com:443?sni=us.example.com#US-hy2',
    ].join('\n'),
  ).nodes;
  return {
    relayNodes: relay,
    exit: parseUri('203.0.113.10:1080:user:pass'),
    relayMode: 'airport',
    ports: { mixed: 7890, probe: 17891, clash: 19090 },
    clashSecret: 'secret',
    ruleDir: RULE_DIR,
    dataDir: '/tmp/exitguard-test',
    ...over,
  };
}

describe('config generation', () => {
  it('routes everything overseas to the chained exit', () => {
    const { config } = generateConfig(base());
    const c = config as any;
    const exit = c.outbounds.find((o: any) => o.tag === 'exit');
    expect(exit).toMatchObject({ type: 'socks', server: '203.0.113.10', detour: 'relay' });
    expect(c.route.final).toBe('exit');
    // A relay node literally named "direct" must not clash with the direct outbound.
    expect(c.outbounds.filter((o: any) => o.tag === 'direct')).toHaveLength(1);
    expect(c.outbounds.some((o: any) => o.tag === 'direct (节点)')).toBe(true);
    // No fallback / urltest group wraps the exit.
    for (const g of c.outbounds.filter((o: any) => ['urltest', 'selector'].includes(o.type))) {
      expect(g.outbounds).not.toContain('exit');
    }
    // Probe rule must come before lockdown.
    const idxProbe = c.route.rules.findIndex((r: any) => r.inbound === 'probe-in');
    const idxLock = c.route.rules.findIndex((r: any) => r.clash_mode === 'Lockdown' && !r.domain_suffix);
    expect(idxProbe).toBeGreaterThan(-1);
    expect(idxProbe).toBeLessThan(idxLock);
    expect(c.dns.strategy).toBe('ipv4_only');
    // Default is Real-IP anti-detect DNS mode (no fakeip server).
    expect(c.dns.servers.some((s: any) => s.type === 'fakeip')).toBe(false);
    expect(c.dns.final).toBe('dns-remote');

    const { config: fakeCfg } = generateConfig(base({ dnsMode: 'fakeip' }));
    expect((fakeCfg as any).dns.servers.some((s: any) => s.type === 'fakeip')).toBe(true);
  });

  it('supports direct-to-exit mode', () => {
    const { config } = generateConfig(base({ relayMode: 'none' }));
    const c = config as any;
    expect(c.outbounds.find((o: any) => o.tag === 'exit').detour).toBeUndefined();
    expect(c.outbounds.find((o: any) => o.tag === 'relay')).toBeUndefined();
  });

  it('warns about UDP limits of HTTP exits', () => {
    const { warnings } = generateConfig(base({ exit: parseUri('http://u:p@1.2.3.4:8080') }));
    expect(warnings.join()).toMatch(/UDP/);
  });

  it('supports multiple exits in a manual selector and migrates v1 profile', () => {
    const { config } = generateConfig(
      base({
        exit: undefined,
        exits: [
          { id: 'us', name: '美国住宅', node: parseUri('203.0.113.10:12324:u:p'), relayMode: 'airport' },
          { id: 'jp', name: '日本直连', node: parseUri('vless://11111111-2222-3333-4444-555555555555@jp-exit.example.com:443?security=tls&sni=jp-exit.example.com#jp'), relayMode: 'none' },
        ],
        selectedExitId: 'jp',
      }),
    );
    const c = config as any;
    const sel = c.outbounds.find((o: any) => o.tag === 'exit');
    expect(sel).toMatchObject({
      type: 'selector',
      outbounds: ['exit-us', 'exit-jp'],
      default: 'exit-jp',
      interrupt_exist_connections: true,
    });
    expect(c.outbounds.find((o: any) => o.tag === 'exit-us').detour).toBe('relay');
    expect(c.outbounds.find((o: any) => o.tag === 'exit-jp').detour).toBeUndefined();
    // Never wrapped in urltest (no auto-failover between exit IPs).
    for (const g of c.outbounds.filter((o: any) => o.type === 'urltest')) {
      expect(g.outbounds).not.toContain('exit-us');
      expect(g.outbounds).not.toContain('exit-jp');
    }

    const migrated = parseProfile(
      JSON.stringify({
        version: 1,
        exit: { input: '203.0.113.10:12324:u:p', plainAs: 'socks', node: parseUri('203.0.113.10:12324:u:p'), expectedIp: '203.0.113.10' },
        relayMode: 'airport',
      }),
    );
    expect(migrated.exits).toHaveLength(1);
    expect(migrated.exits[0].expectedIp).toBe('203.0.113.10');
    expect(migrated.selectedExitId).toBe(migrated.exits[0].id);
    expect(migrated.overseasMode).toBe('exit');
  });

  it('supports direct-airport mode (without any dedicated exit) and ai_split mode', () => {
    const { config: airportCfg } = generateConfig(
      base({ exit: undefined, exits: [], overseasMode: 'airport', startInLockdown: true }),
    );
    const ac = airportCfg as any;
    expect(ac.route.final).toBe('relay');
    expect(ac.route.rules.find((r: any) => r.inbound === 'probe-in').outbound).toBe('relay');
    expect(ac.experimental.clash_api.default_mode).toBe('Rule');

    const { config: splitCfg } = generateConfig(
      base({
        exit: undefined,
        exits: [{ id: 'us', name: 'US', node: parseUri('203.0.113.10:12324:u:p'), relayMode: 'airport' }],
        selectedExitId: 'us',
        overseasMode: 'ai_split',
        airportDomains: ['youtube.com', 'googlevideo.com'],
        startInLockdown: true,
      }),
    );
    const sc = splitCfg as any;
    // Default all overseas still goes to `exit` (and `dns-remote` over `exit`).
    expect(sc.route.final).toBe('exit');
    expect(sc.dns.final).toBe('dns-remote');
    const ytRelayIdx = sc.route.rules.findIndex((r: any) => Array.isArray(r.domain_suffix) && r.domain_suffix.includes('youtube.com') && r.outbound === 'relay');
    const googleExitIdx = sc.route.rules.findIndex((r: any) => Array.isArray(r.rule_set) && r.rule_set.includes('geosite-google') && r.outbound === 'exit');
    const cnIdx = sc.route.rules.findIndex((r: any) => Array.isArray(r.rule_set) && r.rule_set.includes('geosite-cn'));
    const lockdownAllIdx = sc.route.rules.findIndex((r: any) => r.clash_mode === 'Lockdown' && !r.domain_suffix && !r.rule_set);
    expect(ytRelayIdx).toBeGreaterThan(-1);
    expect(ytRelayIdx).toBeLessThan(googleExitIdx);
    expect(googleExitIdx).toBeLessThan(cnIdx);
    expect(cnIdx).toBeLessThan(lockdownAllIdx);
  });

  const sb = singBox();
  const haveRules = existsSync(join(RULE_DIR, 'geosite-cn.srs'));
  it.skipIf(!sb || !haveRules)('passes `sing-box check` for several exit protocols', () => {
    const exits = [
      '203.0.113.10:1080:user:pass',
      'https://u:p@exit.example.com:443',
      'vless://11111111-2222-3333-4444-555555555555@exit.example.com:443?security=tls&sni=exit.example.com&type=ws&path=%2Fws&host=exit.example.com#e',
      'wireguard://cGFzc3dvcmRwYXNzd29yZHBhc3N3b3JkcGFzc3dvcmQ=@1.2.3.4:51820?publickey=cGFzc3dvcmRwYXNzd29yZHBhc3N3b3JkcGFzc3dvcmQ=&address=10.0.0.2/32#wg',
    ];
    const dir = mkdtempSync(join(tmpdir(), 'eg-'));
    for (const [i, uri] of exits.entries()) {
      for (const dnsMode of ['realip', 'fakeip'] as const) {
        const { config } = generateConfig(base({ exit: parseUri(uri), dnsMode, exitDomains: ['claude.ai'], directDomains: ['example.cn'] }));
        const file = join(dir, `c${i}-${dnsMode}.json`);
        writeFileSync(file, JSON.stringify(config, null, 2));
        try {
          execFileSync(sb!, ['check', '-c', file], { stdio: 'pipe' });
        } catch (e: any) {
          throw new Error(`sing-box check failed for ${uri} (${dnsMode}):\n${e.stderr?.toString() || e.message}`);
        }
      }
    }

    // Multi-exit + all 3 overseas modes (`exit`, `ai_split`, `airport`) + per-domain pinned exit rules
    const multiExits = exits.map((uri, idx) => ({
      id: `e${idx}`,
      name: `Exit ${idx}`,
      node: parseUri(uri),
      relayMode: idx % 2 === 0 ? ('airport' as const) : ('none' as const),
    }));
    for (const overseasMode of ['exit', 'ai_split', 'airport'] as const) {
      for (const dnsMode of ['realip', 'fakeip'] as const) {
        const { config } = generateConfig(
          base({
            exit: undefined,
            exits: multiExits,
            selectedExitId: 'e1',
            overseasMode,
            pinnedExitRules: [
              { exitId: 'e0', domains: ['api.weixin.qq.com'] },
              { exitId: 'active', domains: ['mp.weixin.qq.com'] },
            ],
            airportDomains: overseasMode === 'ai_split' ? ['youtube.com', 'googlevideo.com'] : undefined,
            dnsMode,
            startInLockdown: true,
          }),
        );
        const file = join(dir, `multi-${overseasMode}-${dnsMode}.json`);
        writeFileSync(file, JSON.stringify(config, null, 2));
        execFileSync(sb!, ['check', '-c', file], { stdio: 'pipe' });
      }
    }
  });
});
