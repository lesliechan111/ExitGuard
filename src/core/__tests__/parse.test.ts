import { describe, expect, it } from 'vitest';
import { isLikelyHttpProxyUri, isSubscriptionOrWebUrl, parseUri, parsePlainProxy } from '../uri';
import { parseSubscription } from '../subscription';
import { exportProfileBackup, importProfileBackup, isEncryptedBackup } from '../../lib/backup';
import { defaultProfile } from '../../lib/profile';

const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('URI parsing', () => {
  it('parses SIP002 shadowsocks with base64 userinfo', () => {
    const n = parseUri(`ss://${b64('aes-256-gcm:pa:ss')}@1.2.3.4:8388#%E9%A6%99%E6%B8%AF`);
    expect(n.name).toBe('香港');
    expect(n.config).toMatchObject({ type: 'shadowsocks', method: 'aes-256-gcm', password: 'pa:ss', server: '1.2.3.4', server_port: 8388 });
  });

  it('parses legacy fully-encoded shadowsocks and plugin', () => {
    const n = parseUri(`ss://${b64('chacha20-ietf-poly1305:pw@example.com:443')}?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dbing.com#x`);
    expect(n.config).toMatchObject({ server: 'example.com', plugin: 'obfs-local', plugin_opts: 'obfs=http;obfs-host=bing.com' });
  });

  it('parses 2022 shadowsocks with plain userinfo', () => {
    const n = parseUri('ss://2022-blake3-aes-128-gcm:YWJjZGVmZ2hpamtsbW5vcA%3D%3D@[2001:db8::1]:443#v6');
    expect(n.server).toBe('2001:db8::1');
    expect(n.config).toMatchObject({ method: '2022-blake3-aes-128-gcm', password: 'YWJjZGVmZ2hpamtsbW5vcA==' });
  });

  it('parses vmess JSON with ws + tls', () => {
    const j = { v: '2', ps: 'JP', add: 'jp.example.com', port: '443', id: 'uuid-1', aid: '0', net: 'ws', host: 'cdn.example.com', path: '/ray?ed=2048', tls: 'tls', sni: 'cdn.example.com' };
    const n = parseUri(`vmess://${b64(JSON.stringify(j))}`);
    expect(n.config).toMatchObject({
      type: 'vmess',
      uuid: 'uuid-1',
      tls: { enabled: true, server_name: 'cdn.example.com' },
      transport: { type: 'ws', path: '/ray', headers: { Host: 'cdn.example.com' }, max_early_data: 2048 },
    });
  });

  it('parses vless reality vision', () => {
    const n = parseUri('vless://9b1c@5.6.7.8:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.apple.com&fp=chrome&pbk=PUBKEY&sid=ab12&type=tcp#US');
    expect(n.config).toMatchObject({
      type: 'vless',
      flow: 'xtls-rprx-vision',
      tls: { enabled: true, server_name: 'www.apple.com', utls: { enabled: true, fingerprint: 'chrome' }, reality: { enabled: true, public_key: 'PUBKEY', short_id: 'ab12' } },
    });
    expect((n.config as any).transport).toBeUndefined();
  });

  it('parses vless grpc', () => {
    const n = parseUri('vless://id@h.com:443?security=tls&type=grpc&serviceName=svc#g');
    expect(n.config).toMatchObject({ transport: { type: 'grpc', service_name: 'svc' } });
  });

  it('rejects unsupported transports', () => {
    expect(() => parseUri('vless://id@h.com:443?security=tls&type=xhttp#x')).toThrow(/不支持的传输/);
  });

  it('parses trojan with default TLS', () => {
    const n = parseUri('trojan://p%40ss@t.example.com:443?sni=t.example.com&allowInsecure=1#T');
    expect(n.config).toMatchObject({ type: 'trojan', password: 'p@ss', tls: { enabled: true, server_name: 't.example.com', insecure: true } });
  });

  it('parses hysteria2 / hy2 with obfs and port hopping', () => {
    const n = parseUri('hy2://secret@h2.example.com:443/?sni=h2.example.com&obfs=salamander&obfs-password=xyz&mport=20000-30000#H');
    expect(n.config).toMatchObject({
      type: 'hysteria2',
      password: 'secret',
      server_ports: ['20000:30000'],
      obfs: { type: 'salamander', password: 'xyz' },
      tls: { enabled: true, server_name: 'h2.example.com' },
    });
  });

  it('parses tuic', () => {
    const n = parseUri('tuic://uuid:pw@t.example.com:443?congestion_control=bbr&alpn=h3&sni=t.example.com&udp_relay_mode=native#tu');
    expect(n.config).toMatchObject({ type: 'tuic', uuid: 'uuid', password: 'pw', congestion_control: 'bbr', udp_relay_mode: 'native', tls: { alpn: ['h3'] } });
  });

  it('parses socks5 with auth, v2rayN base64 socks and http(s)', () => {
    expect(parseUri('socks5://u:p@9.9.9.9:1080#res').config).toMatchObject({ type: 'socks', version: '5', username: 'u', password: 'p' });
    expect(parseUri(`socks://${b64('u:p')}@9.9.9.9:1080`).config).toMatchObject({ username: 'u', password: 'p' });
    const h = parseUri('https://u:p@proxy.example.com:8443');
    expect(h.udp).toBe(false);
    expect(h.config).toMatchObject({ type: 'http', server_port: 8443, tls: { enabled: true } });
    expect(parseUri('http://1.1.1.1:3128').config).toMatchObject({ server_port: 3128 });
  });

  it('distinguishes HTTP(S) proxy URIs from subscription and web URLs', () => {
    expect(isLikelyHttpProxyUri('http://1.1.1.1:3128')).toBe(true);
    expect(isLikelyHttpProxyUri('https://u:p@proxy.example.com:8443#exit')).toBe(true);
    expect(isLikelyHttpProxyUri('https://u:p@proxy.example.com')).toBe(true);

    for (const sub of [
      'https://sub.example.com/api/v1/client/subscribe?token=abcdef',
      'https://sub.example.com:2096/link/xyz?clash=1',
      'https://sub.example.com/?token=abcdef',
      'https://claude.ai',
      'http://example.com/',
    ]) {
      expect(isSubscriptionOrWebUrl(sub)).toBe(true);
      expect(() => parseUri(sub)).toThrow(/订阅或网页链接/);
    }
  });

  it('parses anytls and wireguard', () => {
    expect(parseUri('anytls://pw@a.example.com:443?sni=a.example.com#A').config).toMatchObject({ type: 'anytls', password: 'pw', tls: { enabled: true } });
    const wg = parseUri('wireguard://PRIV@1.2.3.4:51820?publickey=PUB&address=10.0.0.2/32&reserved=1,2,3#W');
    expect(wg.kind).toBe('endpoint');
    expect(wg.config).toMatchObject({ type: 'wireguard', private_key: 'PRIV', address: ['10.0.0.2/32'], peers: [{ address: '1.2.3.4', port: 51820, public_key: 'PUB', reserved: [1, 2, 3] }] });
  });

  it('parses Shadowrocket proprietary base64 vless and vmess links', () => {
    const srVlessTcp = `vless://${b64('auto:11111111-2222-3333-4444-555555555555@vps.example.com:443')}?remarks=VPS-TCP&obfs=none&tls=1&peer=vps.example.com`;
    const n1 = parseUri(srVlessTcp);
    expect(n1.name).toBe('VPS-TCP');
    expect(n1.config).toMatchObject({
      type: 'vless',
      server: 'vps.example.com',
      server_port: 443,
      uuid: '11111111-2222-3333-4444-555555555555',
      tls: { enabled: true, server_name: 'vps.example.com' },
    });

    const srVlessReality = `vless://${b64('auto:11111111-2222-3333-4444-555555555555@jp.example.com:443')}?remarks=JP-Reality&tls=1&xtls=2&peer=www.apple.com&pbk=PUBKEY123&sid=6ba85179`;
    const n2 = parseUri(srVlessReality);
    expect(n2.config).toMatchObject({
      type: 'vless',
      flow: 'xtls-rprx-vision',
      tls: {
        enabled: true,
        server_name: 'www.apple.com',
        reality: { enabled: true, public_key: 'PUBKEY123', short_id: '6ba85179' },
      },
    });

    const srVmessWs = `vmess://${b64('chacha20-ietf-poly1305:11111111-2222-3333-4444-555555555555@vm.example.com:443')}?remarks=SR-VMess&obfs=websocket&path=%2Fws&obfsParam=cdn.example.com&tls=1&peer=cdn.example.com`;
    const n3 = parseUri(srVmessWs);
    expect(n3.name).toBe('SR-VMess');
    expect(n3.config).toMatchObject({
      type: 'vmess',
      security: 'chacha20-poly1305',
      tls: { enabled: true, server_name: 'cdn.example.com' },
      transport: { type: 'ws', path: '/ws', headers: { Host: 'cdn.example.com' } },
    });
  });

  it('parses vendor plain formats', () => {
    expect(parsePlainProxy('1.2.3.4:1080:user:pa:ss')?.config).toMatchObject({ server: '1.2.3.4', server_port: 1080, username: 'user', password: 'pa:ss' });
    expect(parsePlainProxy('user:pw@res.example.com:7777', 'http')?.config).toMatchObject({ type: 'http', username: 'user', server_port: 7777 });
  });
});

describe('subscription parsing', () => {
  it('handles base64 URI lists and drops info nodes', () => {
    const list = ['trojan://a@x.com:443#HK', 'trojan://a@y.com:443#HK', 'trojan://a@z.com:443#剩余流量：100GB', 'foo://bar'].join('\n');
    const r = parseSubscription(b64(list));
    expect(r.nodes.map((n) => n.name)).toEqual(['HK', 'HK 2']);
    expect(r.errors).toHaveLength(1);
  });

  it('handles Clash YAML', () => {
    const yaml = `
proxies:
  - { name: ss1, type: ss, server: 1.1.1.1, port: 443, cipher: aes-128-gcm, password: pw }
  - name: vl
    type: vless
    server: v.example.com
    port: 443
    uuid: id
    tls: true
    servername: v.example.com
    network: ws
    ws-opts: { path: /ws, headers: { Host: v.example.com } }
  - { name: re, type: vless, server: r.com, port: 443, uuid: id, flow: xtls-rprx-vision, servername: www.microsoft.com, reality-opts: { public-key: PK, short-id: SID }, client-fingerprint: safari }
  - { name: hy, type: hysteria2, server: h.com, port: 443, password: pw, sni: h.com }
  - { name: s5, type: socks5, server: 2.2.2.2, port: 1080, username: u, password: 123 }
  - { name: bad, type: ssr, server: 3.3.3.3, port: 1 }
`;
    const r = parseSubscription(yaml);
    expect(r.nodes.map((n) => n.protocol)).toEqual(['shadowsocks', 'vless', 'vless', 'hysteria2', 'socks']);
    expect(r.nodes[2].config).toMatchObject({ tls: { enabled: true, utls: { fingerprint: 'safari' }, reality: { public_key: 'PK' } } });
    expect(r.nodes[4].config).toMatchObject({ password: '123' });
    expect(r.errors[0].reason).toMatch(/ssr/);
  });

  it('handles sing-box JSON', () => {
    const json = JSON.stringify({
      outbounds: [
        { type: 'selector', tag: 'sel', outbounds: ['a'] },
        { type: 'trojan', tag: 'a', server: 'a.com', server_port: 443, password: 'x', tls: { enabled: true } },
      ],
    });
    const r = parseSubscription(json);
    expect(r.nodes).toHaveLength(1);
    expect(r.nodes[0].config).toMatchObject({ type: 'trojan', server: 'a.com', password: 'x' });
  });
});

describe('profile backup & AES-256-GCM encryption', () => {
  it('roundtrips plain and password-encrypted backups and rejects wrong passwords', async () => {
    const p = {
      ...defaultProfile(),
      directDomains: ['qpic.cn'],
      pinnedDomains: [{ domain: '=api.weixin.qq.com', exitId: 'active' }],
      exitDomains: ['=api.weixin.qq.com'],
      subAutoUpdateHours: 12,
    };

    const plainRaw = await exportProfileBackup(p);
    expect(isEncryptedBackup(plainRaw)).toBe(false);
    const restoredPlain = await importProfileBackup(plainRaw);
    expect(restoredPlain.pinnedDomains).toEqual([{ domain: '=api.weixin.qq.com', exitId: 'active' }]);
    expect(restoredPlain.subAutoUpdateHours).toBe(12);

    const encRaw = await exportProfileBackup(p, 'S3cret-Pass!');
    expect(isEncryptedBackup(encRaw)).toBe(true);
    expect(encRaw).not.toContain('api.weixin.qq.com');

    await expect(importProfileBackup(encRaw, '')).rejects.toThrow(/输入备份密码/);
    await expect(importProfileBackup(encRaw, 'wrong-pass')).rejects.toThrow(/密码错误/);

    const restoredEnc = await importProfileBackup(encRaw, 'S3cret-Pass!');
    expect(restoredEnc.pinnedDomains).toEqual([{ domain: '=api.weixin.qq.com', exitId: 'active' }]);
    expect(restoredEnc.directDomains).toEqual(['qpic.cn']);
  });
});
