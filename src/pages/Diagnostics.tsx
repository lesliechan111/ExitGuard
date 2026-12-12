import { useState } from 'react';
import { useStore } from '../lib/store';
import { activeExit } from '../lib/profile';
import { api, errMsg } from '../lib/api';

interface WebRtcResult {
  supported: boolean;
  publicIps: string[];
  error?: string;
}

async function webrtcTest(): Promise<WebRtcResult> {
  if (typeof RTCPeerConnection === 'undefined') return { supported: false, publicIps: [] };
  const ips = new Set<string>();
  try {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] });
    pc.createDataChannel('probe');
    pc.onicecandidate = (e) => {
      const c = e.candidate?.candidate;
      if (!c) return;
      const m = c.match(/ ((?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}) \d+ typ (srflx|prflx|relay)/i);
      if (m) ips.add(m[1]);
    };
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((r) => setTimeout(r, 4500));
    pc.close();
    return { supported: true, publicIps: [...ips] };
  } catch (e) {
    return { supported: true, publicIps: [...ips], error: errMsg(e) };
  }
}

type Verdict = 'pass' | 'warn' | 'fail' | 'na';

function Item({ title, verdict, children }: { title: string; verdict: Verdict; children: React.ReactNode }) {
  const label = { pass: '通过', warn: '注意', fail: '风险', na: '未检测' }[verdict];
  return (
    <section className={`card diag diag-${verdict}`}>
      <header>
        {title}
        <span className="spacer" />
        <span className={`pill ${verdict}`}>{label}</span>
      </header>
      {children}
    </section>
  );
}

export default function Diagnostics() {
  const { status, profile } = useStore();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any>(null);
  const [rtc, setRtc] = useState<WebRtcResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const [d, w] = await Promise.all([api.diagnostics(), webrtcTest()]);
      setRes(d);
      setRtc(w);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const curExit = activeExit(profile);
  const locked =
    profile.overseasMode === 'airport'
      ? ''
      : status?.exit.expected || curExit?.expectedIp || '';
  const exitIp: string | undefined = res?.exit?.ip ?? res?.cloudflare?.ip;
  const domesticIp: string | undefined = res?.domestic?.ip;

  const exitVerdict: Verdict = !res ? 'na' : !exitIp ? 'fail' : locked && exitIp !== locked ? 'fail' : 'pass';
  const score: number | null = typeof res?.exit?.fraud_score === 'number' ? res.exit.fraud_score : null;
  const qualityVerdict: Verdict = !res?.exit?.ok
    ? 'na'
    : res.exit.is_abuser || res.exit.is_tor || (score !== null && score >= 70)
      ? 'fail'
      : res.exit.is_datacenter || res.exit.is_proxy || res.exit.is_vpn || (score !== null && score >= 40)
        ? 'warn'
        : 'pass';
  const splitVerdict: Verdict = !res?.domestic?.ok ? 'na' : domesticIp && exitIp && domesticIp !== exitIp ? 'pass' : 'warn';
  const dnsVerdict: Verdict = !res?.dns?.ok ? 'na' : res.dns.leak ? 'fail' : 'pass';
  const v6Ip: string | undefined = res?.ipv6?.ip;
  const v6Verdict: Verdict = !res ? 'na' : !res.ipv6?.ok ? 'pass' : v6Ip && v6Ip.includes(':') && v6Ip !== exitIp ? 'fail' : 'pass';
  const rtcLeak = rtc?.publicIps.some((ip) => ip === domesticIp || (ip !== exitIp && !ip.startsWith('198.18.')));
  const rtcVerdict: Verdict = !rtc ? 'na' : !rtc.supported ? 'na' : rtcLeak ? 'fail' : 'pass';

  return (
    <div className="page">
      <h2>
        一键体检 <small className="muted">从本机真实发起请求，结果等同于浏览器和 Claude 看到的</small>
      </h2>
      {!status?.running && <div className="alert warn">当前未连接，体检结果反映的是未代理时的网络状况。</div>}
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={run}>{busy ? '检测中（约 10 秒）…' : res ? '重新检测' : '开始检测'}</button>
      </div>
      {error && <div className="alert bad">{error}</div>}

      {res && (
        <div className="grid2">
          <Item title="出口 IP" verdict={exitVerdict}>
            <div className="kv"><span>海外网站看到</span><b className="mono">{exitIp ?? '获取失败'}</b></div>
            <div className="kv"><span>锁定 IP</span><b className="mono">{profile.overseasMode === 'airport' ? '直连机场（不锁定）' : locked || '-'}</b></div>
            <div className="kv"><span>位置</span><b>{[res.exit?.country, res.exit?.city].filter(Boolean).join(' · ') || res.cloudflare?.loc || '-'}</b></div>
            <div className="kv"><span>时区</span><b>{res.exit?.timezone ?? '-'}</b></div>
          </Item>

          <Item title="IP 纯净度" verdict={qualityVerdict}>
            <div className="kv"><span>运营商</span><b>{res.exit?.org ?? res.exit?.company ?? '-'}</b></div>
            <div className="kv">
              <span>ASN / 类型</span>
              <b>
                {[
                  res.exit?.asn,
                  res.exit?.type,
                  res.exit?.is_broadcast === false ? '原生 IP' : res.exit?.is_broadcast === true ? '广播 IP' : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || '-'}
              </b>
            </div>
            {score !== null && (
              <div className="kv">
                <span>欺诈风险分</span>
                <b className={score <= 25 ? 'good' : score <= 55 ? 'warn' : 'bad'}>
                  {score} / 100（{score <= 25 ? '纯净' : score <= 55 ? '一般' : '高风险'}）
                </b>
              </div>
            )}
            <div className="flags">
              <Flag
                on={res.exit?.is_datacenter}
                okLabel={res.exit?.is_residential ? '住宅 IP' : '非机房 IP'}
                riskLabel="机房 IP"
              />
              {typeof res.exit?.is_broadcast === 'boolean' && (
                <Flag on={res.exit.is_broadcast} okLabel="原生 IP" riskLabel="广播 IP" />
              )}
              <Flag on={res.exit?.is_proxy} okLabel="非公开代理" riskLabel="公开代理" />
              <Flag on={res.exit?.is_vpn} okLabel="非 VPN" riskLabel="商业 VPN" />
              <Flag on={res.exit?.is_tor} okLabel="非 Tor" riskLabel="Tor 节点" />
              <Flag on={res.exit?.is_abuser} okLabel="无滥用记录" riskLabel="有滥用记录" />
            </div>
            {res.exit?.abuser_score && <small className="muted">网段滥用评分：{res.exit.abuser_score}</small>}
          </Item>

          <Item title="国内外分流" verdict={splitVerdict}>
            <div className="kv"><span>国内网站看到</span><b className="mono">{domesticIp ?? '获取失败'}</b></div>
            <div className="kv"><span>位置</span><b>{Array.isArray(res.domestic?.location) ? res.domestic.location.filter(Boolean).join(' ') : '-'}</b></div>
            <small className="muted">国内 IP 与出口 IP 不同，说明国内直连、海外走出口。</small>
          </Item>

          <Item title="DNS 泄漏" verdict={dnsVerdict}>
            {res.dns?.ok ? (
              <>
                <small className="muted">实际为你解析域名的 DNS 服务器：</small>
                <ul className="list">
                  {res.dns.servers.map((s: any, i: number) => (
                    <li key={i}><span className="mono">{s.ip}</span> <span className="muted">{s.country} · {s.asn}</span></li>
                  ))}
                </ul>
                {res.dns.leak && <div className="alert bad">发现中国大陆 DNS 服务器，存在泄漏。</div>}
              </>
            ) : (
              <small className="muted">检测失败：{res.dns?.error}</small>
            )}
          </Item>

          <Item title="IPv6 泄漏" verdict={v6Verdict}>
            <div className="kv"><span>IPv6 直连测试</span><b className="mono">{res.ipv6?.ok ? res.ipv6.ip : '不可达（安全）'}</b></div>
            <small className="muted">IPv6 流量被隧道接管，不会经本地运营商直出。</small>
          </Item>

          <Item title="WebRTC 泄漏" verdict={rtcVerdict}>
            {!rtc?.supported ? (
              <small className="muted">当前环境不支持 WebRTC 检测，可在浏览器访问 browserleaks.com/webrtc 复查。</small>
            ) : (
              <>
                <div className="kv"><span>STUN 公网地址</span><b className="mono">{rtc.publicIps.length ? rtc.publicIps.join(', ') : '无（UDP 被阻断，安全）'}</b></div>
                <small className="muted">若出现国内 IP，说明网页可通过 WebRTC 获取你的真实地址。</small>
              </>
            )}
          </Item>
        </div>
      )}
    </div>
  );
}

function Flag({ on, okLabel, riskLabel }: { on?: boolean | null; okLabel: string; riskLabel: string }) {
  if (on === undefined || on === null) {
    return <span className="flag muted">? {riskLabel}未知</span>;
  }
  return <span className={`flag ${on ? 'on' : ''}`}>{on ? `⚠ ${riskLabel}` : `✓ ${okLabel}`}</span>;
}
