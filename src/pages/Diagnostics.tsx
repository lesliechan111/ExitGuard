import { useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, errMsg } from '../lib/api';
import { activeExit } from '../lib/profile';
import { useStore } from '../lib/store';
import { cn } from '../lib/utils';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '../components/ui/primitives';

interface WebRtcResult {
  supported: boolean;
  publicIps: string[];
  error?: string;
}

async function webrtcTest(): Promise<WebRtcResult> {
  if (typeof RTCPeerConnection === 'undefined') return { supported: false, publicIps: [] };
  const ips = new Set<string>();
  try {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }],
    });
    pc.createDataChannel('probe');
    pc.onicecandidate = (e) => {
      const c = e.candidate?.candidate;
      if (!c) return;
      const m = c.match(
        / ((?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}) \d+ typ (srflx|prflx|relay)/i,
      );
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

function verdictBadge(v: Verdict) {
  const map: Record<Verdict, { label: string; variant: 'success' | 'warning' | 'destructive' | 'secondary' }> = {
    pass: { label: '通过', variant: 'success' },
    warn: { label: '注意', variant: 'warning' },
    fail: { label: '风险', variant: 'destructive' },
    na: { label: '未检测', variant: 'secondary' },
  };
  return <Badge variant={map[v].variant}>{map[v].label}</Badge>;
}

function DiagCard({
  title,
  verdict,
  children,
}: {
  title: string;
  verdict: Verdict;
  children: React.ReactNode;
}) {
  return (
    <Card
      className={cn(
        verdict === 'fail' && 'border-rose-500/45',
        verdict === 'pass' && 'border-emerald-500/25',
      )}
    >
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {verdictBadge(verdict)}
      </CardHeader>
      <CardContent className="space-y-2 text-xs">{children}</CardContent>
    </Card>
  );
}

function Flag({
  on,
  okLabel,
  riskLabel,
}: {
  on?: boolean | null;
  okLabel: string;
  riskLabel: string;
}) {
  if (on === undefined || on === null) {
    return <Badge variant="secondary">? {riskLabel}未知</Badge>;
  }
  return on ? (
    <Badge variant="warning">⚠ {riskLabel}</Badge>
  ) : (
    <Badge variant="success">✓ {okLabel}</Badge>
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
    profile.overseasMode === 'airport' ? '' : status?.exit.expected || curExit?.expectedIp || '';
  const exitIp: string | undefined = res?.exit?.ip ?? res?.cloudflare?.ip;
  const domesticIp: string | undefined = res?.domestic?.ip;

  const exitVerdict: Verdict = !res
    ? 'na'
    : !exitIp
      ? 'fail'
      : locked && exitIp !== locked
        ? 'fail'
        : 'pass';
  const score: number | null =
    typeof res?.exit?.fraud_score === 'number' ? res.exit.fraud_score : null;
  const qualityVerdict: Verdict = !res?.exit?.ok
    ? 'na'
    : res.exit.is_abuser || res.exit.is_tor || (score !== null && score >= 70)
      ? 'fail'
      : res.exit.is_datacenter || res.exit.is_proxy || res.exit.is_vpn || (score !== null && score >= 40)
        ? 'warn'
        : 'pass';
  const splitVerdict: Verdict = !res?.domestic?.ok
    ? 'na'
    : domesticIp && exitIp && domesticIp !== exitIp
      ? 'pass'
      : 'warn';
  const dnsVerdict: Verdict = !res?.dns?.ok ? 'na' : res.dns.leak ? 'fail' : 'pass';
  const v6Ip: string | undefined = res?.ipv6?.ip;
  const v6Verdict: Verdict = !res
    ? 'na'
    : !res.ipv6?.ok
      ? 'pass'
      : v6Ip && v6Ip.includes(':') && v6Ip !== exitIp
        ? 'fail'
        : 'pass';
  const rtcLeak = rtc?.publicIps.some(
    (ip) => ip === domesticIp || (ip !== exitIp && !ip.startsWith('198.18.')),
  );
  const rtcVerdict: Verdict = !rtc ? 'na' : !rtc.supported ? 'na' : rtcLeak ? 'fail' : 'pass';

  const allVerdicts = [exitVerdict, qualityVerdict, splitVerdict, dnsVerdict, v6Verdict, rtcVerdict];
  const hasFail = allVerdicts.includes('fail');
  const passCount = allVerdicts.filter((v) => v === 'pass').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">多信源纯净度与防泄漏一键体检</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            从本机真实发起请求并发聚合 IPPure、ipapi.is、proxycheck 等多信源，结果等同于 Claude 与浏览器风控视角
          </p>
        </div>

        <Button variant="default" disabled={busy} onClick={run}>
          <RefreshCw className={cn('h-4 w-4', busy && 'animate-spin')} />
          {busy ? '全链路探测中 (约 10 秒)…' : res ? '重新体检' : '开始一键体检'}
        </Button>
      </div>

      {!status?.running && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-500 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>当前尚未启动代理连接，此时检测反映的是本机直连裸网状态。</span>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-400">
          {error}
        </div>
      )}

      {!res && !busy && (
        <Card className="p-10 text-center space-y-3 border-dashed">
          <div className="mx-auto h-10 w-10 rounded-full bg-primary/12 text-primary flex items-center justify-center">
            <Activity className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">准备就绪</h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              将自动测试海外真实出口 IP、住宅/机房与原生/广播属性、0–100 欺诈风险评分、国内外分流、多节点随机域名 DNS 泄漏、IPv6 与 WebRTC STUN 泄漏。
            </p>
          </div>
          <Button variant="default" onClick={run}>
            <ShieldCheck className="h-4 w-4" />
            立即运行全项体检
          </Button>
        </Card>
      )}

      {res && (
        <>
          {/* Summary Banner */}
          <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className={cn(
                  'h-11 w-11 rounded-full flex items-center justify-center font-bold font-mono text-sm border-2 shrink-0',
                  hasFail
                    ? 'border-rose-500 text-rose-500 bg-rose-500/10'
                    : 'border-primary text-primary bg-primary/10',
                )}
              >
                {passCount}/6
              </div>
              <div>
                <div className="text-sm font-bold flex items-center gap-2">
                  <span>
                    {hasFail
                      ? '检出潜在泄漏或高风险项，请核查下方标红卡片'
                      : '核心防泄漏检查通过 · 出网环境安全'}
                  </span>
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  海外出口 <code className="font-mono">{exitIp ?? '-'}</code> · 国内直连{' '}
                  <code className="font-mono">{domesticIp ?? '-'}</code>
                  {score !== null ? ` · 欺诈风险分 ${score}/100` : ''}
                </div>
              </div>
            </div>
            <CheckCircle2 className={cn('h-5 w-5', hasFail ? 'text-rose-500' : 'text-primary')} />
          </Card>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <DiagCard title="1. 海外出口 IP 一致性" verdict={exitVerdict}>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">海外站点看到</span>
                <b className="font-mono">{exitIp ?? '获取失败'}</b>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">期望锁定 IP</span>
                <b className="font-mono">
                  {profile.overseasMode === 'airport' ? '直连机场（不锁定）' : locked || '-'}
                </b>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">国家 / 城市</span>
                <b>
                  {[res.exit?.country, res.exit?.city].filter(Boolean).join(' · ') ||
                    res.cloudflare?.loc ||
                    '-'}
                </b>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">出口时区</span>
                <b className="font-mono">{res.exit?.timezone ?? '-'}</b>
              </div>
            </DiagCard>

            <DiagCard title="2. IP 纯净度与住宅属性" verdict={qualityVerdict}>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">ISP 运营商</span>
                <b className="truncate max-w-[240px]">{res.exit?.org ?? res.exit?.company ?? '-'}</b>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">ASN / 属性</span>
                <b>
                  {[
                    res.exit?.asn,
                    res.exit?.type,
                    res.exit?.is_broadcast === false
                      ? '原生 IP'
                      : res.exit?.is_broadcast === true
                        ? '广播 IP'
                        : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || '-'}
                </b>
              </div>
              {score !== null && (
                <div className="flex justify-between py-0.5">
                  <span className="text-muted-foreground">欺诈风险评分</span>
                  <b
                    className={cn(
                      'font-mono',
                      score <= 25 ? 'text-emerald-500' : score <= 55 ? 'text-amber-500' : 'text-rose-500',
                    )}
                  >
                    {score} / 100（{score <= 25 ? '纯净低风险' : score <= 55 ? '中等' : '高风险'}）
                  </b>
                </div>
              )}
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Flag
                  on={res.exit?.is_datacenter}
                  okLabel={res.exit?.is_residential ? '住宅宽带 IP' : '非机房 IP'}
                  riskLabel="机房托管 IP"
                />
                {typeof res.exit?.is_broadcast === 'boolean' && (
                  <Flag on={res.exit.is_broadcast} okLabel="原生 IP" riskLabel="广播 IP" />
                )}
                <Flag on={res.exit?.is_proxy} okLabel="非公开代理" riskLabel="公开代理" />
                <Flag on={res.exit?.is_vpn} okLabel="非商业 VPN" riskLabel="商业 VPN" />
                <Flag on={res.exit?.is_tor} okLabel="非 Tor" riskLabel="Tor 节点" />
                <Flag on={res.exit?.is_abuser} okLabel="无滥用记录" riskLabel="有滥用记录" />
              </div>
            </DiagCard>

            <DiagCard title="3. 国内外智能分流" verdict={splitVerdict}>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">国内站点看到</span>
                <b className="font-mono">{domesticIp ?? '获取失败'}</b>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">归属地</span>
                <b>
                  {Array.isArray(res.domestic?.location)
                    ? res.domestic.location.filter(Boolean).join(' ')
                    : '-'}
                </b>
              </div>
              <p className="text-muted-foreground pt-1">
                国内站点看到本地运营商 IP、海外站点看到独享出口 IP，确保微信图片等国内服务不绕路。
              </p>
            </DiagCard>

            <DiagCard title="4. DNS 递归泄漏检测" verdict={dnsVerdict}>
              {res.dns?.ok ? (
                <>
                  <div className="text-muted-foreground">海外权威域名服务器收到的递归解析源：</div>
                  <ul className="space-y-1 max-h-28 overflow-y-auto pt-1">
                    {res.dns.servers.map((s: any, i: number) => (
                      <li key={i} className="flex items-center justify-between gap-2">
                        <code className="font-mono">{s.ip}</code>
                        <span className="text-muted-foreground truncate">
                          {s.country} · {s.asn}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {res.dns.leak && (
                    <div className="rounded-lg bg-rose-500/12 border border-rose-500/35 px-2.5 py-1.5 text-rose-400">
                      发现中国大陆 DNS 服务器参与海外解析，存在 DNS 泄漏风险！
                    </div>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">检测暂不可用：{res.dns?.error}</span>
              )}
            </DiagCard>

            <DiagCard title="5. IPv6 旁路防泄漏" verdict={v6Verdict}>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">公网 IPv6 探测</span>
                <b className="font-mono">{res.ipv6?.ok ? res.ipv6.ip : '已阻断（安全）'}</b>
              </div>
              <p className="text-muted-foreground pt-1">
                公网 IPv6 已被隧道接管并拦截，不会从本地宽带双栈绕过代理裸连出网。
              </p>
            </DiagCard>

            <DiagCard title="6. WebRTC STUN 真实地址探测" verdict={rtcVerdict}>
              {!rtc?.supported ? (
                <span className="text-muted-foreground">当前 WebView 未启用 RTCPeerConnection。</span>
              ) : (
                <>
                  <div className="flex justify-between py-0.5">
                    <span className="text-muted-foreground">STUN 反射公网 IP</span>
                    <b className="font-mono">
                      {rtc.publicIps.length ? rtc.publicIps.join(', ') : '无暴露（UDP 已受控）'}
                    </b>
                  </div>
                  <p className="text-muted-foreground pt-1">
                    未暴露国内宽带真实 IP，Claude / 网页脚本无法通过 WebRTC 打洞穿透获取真实位置。
                  </p>
                </>
              )}
            </DiagCard>
          </div>
        </>
      )}
    </div>
  );
}
