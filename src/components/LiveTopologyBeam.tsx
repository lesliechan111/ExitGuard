import type { OverseasMode } from '../core/types';
import { cn } from '../lib/utils';

export type BeamPhase = 'off' | 'checking' | 'ok' | 'blocked' | 'error';

export interface LiveTopologyBeamProps {
  running: boolean;
  phase: BeamPhase;
  mode: OverseasMode;
  usesRelay: boolean;
  relayLabel: string;
  relayDelayMs?: number | null;
  exitName: string;
  exitIp: string;
  exitProto?: string;
  fault?: string | null;
  pinnedCount: number;
  firstPinnedDomain?: string;
  splitActiveCount: number;
  splitSummary: string;
  onClickRelay?: () => void;
  onClickExit?: () => void;
  onClickPinned?: () => void;
  onClickSplit?: () => void;
}

function trunc(s: string, max: number): string {
  if (!s) return '-';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

interface FlowBeamProps {
  d: string;
  active: boolean;
  color: string;
  markerEnd?: string;
  width?: number;
  dashArray?: string;
  dashPeriod?: number;
  dashDur?: string;
  glow?: boolean;
  cometDur?: string;
  cometBegin?: string;
  cometSize?: number;
  secondCometOffset?: string;
  dimmed?: boolean;
}

function FlowBeam({
  d,
  active,
  color,
  markerEnd,
  width = 2.5,
  dashArray = '8 8',
  dashPeriod = 16,
  dashDur = '0.68s',
  glow = false,
  cometDur = '1.14s',
  cometBegin = '0s',
  cometSize = 3,
  secondCometOffset,
  dimmed = false,
}: FlowBeamProps) {
  return (
    <>
      {/* Base structural rail */}
      <path
        d={d}
        fill="none"
        stroke="var(--border)"
        strokeWidth={2}
        strokeLinecap="round"
        opacity={dimmed ? 0.35 : 0.9}
      />

      {active && (
        <>
          {/* Soft illuminated energy bed */}
          <path
            d={d}
            fill="none"
            stroke={color}
            strokeOpacity={0.24}
            strokeWidth={width + 1.8}
            strokeLinecap="round"
            markerEnd={markerEnd}
          />

          {/* Continuous marching directional stream (driven natively by SVG SMIL so it never freezes) */}
          <path
            d={d}
            fill="none"
            stroke={color}
            strokeWidth={width}
            strokeLinecap="round"
            strokeDasharray={dashArray}
            filter={glow ? 'url(#eg-beam-glow)' : undefined}
          >
            <animate
              attributeName="stroke-dashoffset"
              from={String(dashPeriod * 2)}
              to="0"
              dur={dashDur}
              repeatCount="indefinite"
            />
          </path>

          {/* Primary gliding comet packet */}
          <g>
            <rect
              x={-cometSize * 3.6}
              y={-cometSize * 0.58}
              width={cometSize * 3.8}
              height={cometSize * 1.16}
              rx={cometSize * 0.58}
              fill={color}
              opacity={0.45}
            />
            <circle cx={0} cy={0} r={cometSize * 2.1} fill={color} opacity={0.25} />
            <circle cx={0} cy={0} r={cometSize} fill={color} />
            <circle cx={cometSize * 0.25} cy={0} r={cometSize * 0.46} fill="#ffffff" opacity={0.95} />
            <animateMotion dur={cometDur} begin={cometBegin} repeatCount="indefinite" rotate="auto" path={d} />
          </g>

          {/* Optional secondary comet for long multi-segment curves */}
          {secondCometOffset && (
            <g>
              <rect
                x={-cometSize * 3.2}
                y={-cometSize * 0.52}
                width={cometSize * 3.4}
                height={cometSize * 1.04}
                rx={cometSize * 0.52}
                fill={color}
                opacity={0.4}
              />
              <circle cx={0} cy={0} r={cometSize * 1.85} fill={color} opacity={0.22} />
              <circle cx={0} cy={0} r={cometSize * 0.92} fill={color} />
              <circle cx={cometSize * 0.22} cy={0} r={cometSize * 0.42} fill="#ffffff" opacity={0.92} />
              <animateMotion
                dur={cometDur}
                begin={secondCometOffset}
                repeatCount="indefinite"
                rotate="auto"
                path={d}
              />
            </g>
          )}
        </>
      )}
    </>
  );
}

export function LiveTopologyBeam({
  running,
  phase,
  mode,
  usesRelay,
  relayLabel,
  relayDelayMs,
  exitName,
  exitIp,
  exitProto,
  fault,
  pinnedCount,
  firstPinnedDomain,
  splitActiveCount,
  splitSummary,
  onClickRelay,
  onClickExit,
  onClickPinned,
  onClickSplit,
}: LiveTopologyBeamProps) {
  const isBlocked = phase === 'blocked' || phase === 'error';
  const isChecking = phase === 'checking';
  const hop1Broken =
    isBlocked && (fault === 'local_offline' || fault === 'relay_unreachable' || (!usesRelay && mode !== 'airport'));
  const hop2Broken = isBlocked && !hop1Broken && mode !== 'airport';

  const activeMainFlow = running && !hop1Broken && (mode === 'airport' || !hop2Broken);
  const hop1Flowing = running && !hop1Broken;
  const hop2Flowing = running && mode !== 'airport' && !hop1Broken && !hop2Broken;
  const splitFlowing =
    running &&
    !hop1Broken &&
    (mode === 'airport' || (mode === 'ai_split' && splitActiveCount > 0));

  const mainStroke = isChecking ? '#f59e0b' : 'var(--primary)';
  const markerMain = isChecking ? 'url(#eg-arr-amber)' : 'url(#eg-arr-pri)';

  const statusText = !running
    ? '隧道待机中 · 点击右上角或主控按钮一键启动流光保护链路'
    : isChecking
      ? '探测通道正在核验真实落地 IP（确认无误前受保护海外流量保持阻断）'
      : hop1Broken
        ? fault === 'local_offline'
          ? '本机物理网络离线 · 防泄漏断路器已锁定'
          : '第 1 跳前置节点不可达 · 请点击画布中「机场中转」节点切换跳板'
        : hop2Broken
          ? '第 1 跳跳板正常 → 第 2 跳独享出口异常断路 · 已阻断海外流量，绝不回落共享 IP'
          : mode === 'airport'
            ? '直连机场流光已接管全部海外流量（省独享流量，防 DNS / IPv6 泄漏持续生效）'
            : mode === 'ai_split'
              ? '双流光并行分流：主干锁死默认全部海外与 AI，蓝色支路分流已勾选高带宽服务'
              : '零回落保护生效中：100% 海外流量经锁定独享出口发出，国内流量高速直连';

  const cnPath = 'M 134 110 C 184 110, 186 42, 248 42 L 696 42';
  const pinnedPath =
    mode === 'airport'
      ? 'M 468 42 C 414 68, 314 62, 299 88'
      : 'M 476 42 C 524 42, 541 58, 541 86';
  const splitPath = 'M 299 152 C 299 192, 350 196, 420 196 L 696 196';

  return (
    <div className="rounded-xl border border-border bg-card eg-dot-matrix p-4 space-y-2.5 shadow-2xs overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={cn(
              'h-2 w-2 rounded-full shrink-0',
              !running
                ? 'bg-muted-foreground/50'
                : isBlocked
                  ? 'bg-rose-500'
                  : isChecking
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-primary',
            )}
          />
          <span className="font-semibold text-foreground truncate">{statusText}</span>
        </div>
        <span className="text-muted-foreground hidden sm:inline">
          点击画布中的节点可直接切换出口 / 跳板 / 白名单
        </span>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox="0 0 880 242"
          className="w-full min-w-[680px] h-auto block"
          role="img"
          aria-label="ExitGuard 实时流光网络链路拓扑图"
        >
          <defs>
            {/* IMPORTANT: filterUnits="userSpaceOnUse" prevents 0-height bbox clipping on horizontal lines in WebKit */}
            <filter id="eg-beam-glow" filterUnits="userSpaceOnUse" x="-40" y="-40" width="960" height="320">
              <feGaussianBlur stdDeviation="2.4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <marker id="eg-arr-slate" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#64748b" />
            </marker>
            <marker id="eg-arr-pri" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" style={{ fill: 'var(--primary)' }} />
            </marker>
            <marker id="eg-arr-amber" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#f59e0b" />
            </marker>
            <marker id="eg-arr-blue" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#3b82f6" />
            </marker>
            <marker id="eg-arr-violet" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#a855f7" />
            </marker>
            <marker id="eg-arr-red" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#f43f5e" />
            </marker>
          </defs>

          {/* ---- TOP BRANCH: Domestic Direct (CN) ---- */}
          <FlowBeam
            d={cnPath}
            active={running}
            color="#64748b"
            width={2.1}
            dashArray="6 8"
            dashPeriod={14}
            dashDur="1.05s"
            markerEnd="url(#eg-arr-slate)"
            cometDur="2.4s"
            cometBegin="0s"
            secondCometOffset="1.2s"
            cometSize={2.4}
          />

          {/* Floating label ABOVE the CN beam so 100% of the flowing line remains visible */}
          <rect x="248" y="10" width="228" height="22" rx="5.5" fill="var(--card)" stroke="var(--border)" />
          <text x="362" y="25" textAnchor="middle" fill="var(--muted-foreground)" fontSize="11.5">
            国内域名 / 微信媒体 · DNSPod 直连
          </text>

          {/* ---- Pinned Whitelist Exception Micro-Branch ---- */}
          {pinnedCount > 0 && (
            <g onClick={onClickPinned} className={onClickPinned ? 'cursor-pointer' : undefined}>
              <FlowBeam
                d={pinnedPath}
                active={running}
                color="#a855f7"
                width={2}
                dashArray="5 7"
                dashPeriod={12}
                dashDur="0.82s"
                markerEnd="url(#eg-arr-violet)"
                cometDur="1.35s"
                cometBegin="0.2s"
                cometSize={2.3}
              />
              {!running && (
                <path
                  d={pinnedPath}
                  fill="none"
                  stroke="#a855f7"
                  strokeOpacity="0.35"
                  strokeWidth="1.8"
                  strokeDasharray="4 5"
                  markerEnd="url(#eg-arr-violet)"
                />
              )}
              <rect
                x={mode === 'airport' ? 344 : 552}
                y="54"
                width="136"
                height="22"
                rx="5.5"
                fill="var(--card)"
                stroke="#a855f7"
                strokeOpacity="0.6"
              />
              <text
                x={mode === 'airport' ? 412 : 620}
                y="69"
                textAnchor="middle"
                fill="#a855f7"
                fontSize="11.5"
                fontFamily="SF Mono, ui-monospace, monospace"
              >
                {pinnedCount === 1 && firstPinnedDomain
                  ? trunc(firstPinnedDomain, 15)
                  : `${pinnedCount} 条白名单锁出口`}
              </text>
            </g>
          )}

          {/* Domestic Destination Node */}
          <rect x="702" y="22" width="164" height="40" rx="8" fill="var(--card)" stroke="var(--border)" />
          <circle cx="719" cy="42" r="4.5" fill={running ? '#64748b' : '#94a3b8'} />
          <text x="732" y="39" fill="var(--foreground)" fontSize="12" fontWeight="600">
            国内网站与服务
          </text>
          <text x="732" y="54" fill="var(--muted-foreground)" fontSize="11.5">
            物理网卡同省直出
          </text>

          {/* ---- MAIN PIPELINE: Either 2-Hop (with Airport Relay) or 1-Hop (Direct Exit) ---- */}
          {usesRelay ? (
            <>
              {/* Hop 1: Mac -> Airport Relay (84px) */}
              {!hop1Broken ? (
                <FlowBeam
                  d="M 134 122 L 218 122"
                  active={hop1Flowing}
                  color={mode === 'airport' ? '#3b82f6' : mainStroke}
                  width={2.6}
                  glow
                  markerEnd={mode === 'airport' ? 'url(#eg-arr-blue)' : markerMain}
                  cometDur="1.14s"
                  cometBegin="0s"
                  cometSize={3.1}
                />
              ) : (
                <>
                  <path
                    d="M 134 122 L 218 122"
                    fill="none"
                    stroke="#f43f5e"
                    strokeWidth="2.4"
                    strokeDasharray="6 6"
                    markerEnd="url(#eg-arr-red)"
                  />
                  <g>
                    <circle cx="176" cy="122" r="10.5" fill="#f43f5e" />
                    <path
                      d="M 172 118 L 180 126 M 180 118 L 172 126"
                      stroke="#ffffff"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                    />
                  </g>
                </>
              )}

              {/* Hop 2: Airport Relay -> Dedicated Exit (82px, sequential relay begin=0.38s) */}
              {!hop2Broken ? (
                <FlowBeam
                  d="M 374 122 L 456 122"
                  active={hop2Flowing}
                  color={mainStroke}
                  width={2.6}
                  glow
                  markerEnd={markerMain}
                  cometDur="1.14s"
                  cometBegin="0.38s"
                  cometSize={3.1}
                  dimmed={mode === 'airport'}
                />
              ) : (
                <>
                  <path
                    d="M 374 122 L 456 122"
                    fill="none"
                    stroke="#f43f5e"
                    strokeWidth="2.4"
                    strokeDasharray="5 5"
                    markerEnd="url(#eg-arr-red)"
                  />
                  <g>
                    <circle cx="415" cy="122" r="10.5" fill="#f43f5e" />
                    <path
                      d="M 411 118 L 419 126 M 419 118 L 411 126"
                      stroke="#ffffff"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                    />
                  </g>
                </>
              )}
            </>
          ) : (
            <>
              {/* Direct-to-Exit 1-Hop: Mac -> Dedicated Exit (322px) */}
              {!isBlocked ? (
                <FlowBeam
                  d="M 134 122 L 456 122"
                  active={hop2Flowing}
                  color={mainStroke}
                  width={2.7}
                  glow
                  markerEnd={markerMain}
                  cometDur="1.4s"
                  cometBegin="0s"
                  secondCometOffset="0.7s"
                  cometSize={3.2}
                />
              ) : (
                <>
                  <path
                    d="M 134 122 L 456 122"
                    fill="none"
                    stroke="#f43f5e"
                    strokeWidth="2.4"
                    strokeDasharray="6 6"
                    markerEnd="url(#eg-arr-red)"
                  />
                  <g>
                    <circle cx="295" cy="122" r="11" fill="#f43f5e" />
                    <path
                      d="M 291 118 L 299 126 M 299 118 L 291 126"
                      stroke="#ffffff"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                    />
                  </g>
                </>
              )}
              <rect x="236" y="92" width="118" height="22" rx="5.5" fill="var(--card)" stroke="var(--border)" />
              <text x="295" y="107" textAnchor="middle" fill="var(--muted-foreground)" fontSize="11.5">
                直连抗封锁出口
              </text>
            </>
          )}

          {/* Hop 3: Dedicated Exit -> Overseas AI Services (76px, sequential relay begin=0.76s) */}
          <FlowBeam
            d="M 620 122 L 696 122"
            active={hop2Flowing}
            color={mainStroke}
            width={2.6}
            glow
            markerEnd={markerMain}
            cometDur="1.14s"
            cometBegin="0.76s"
            cometSize={3.1}
            dimmed={mode === 'airport'}
          />

          {/* ---- BOTTOM BRANCH: Airport Selective Offload / Direct Airport ---- */}
          {usesRelay && (
            <g
              opacity={mode === 'airport' || mode === 'ai_split' ? 1 : 0.25}
              onClick={onClickSplit}
              className={onClickSplit ? 'cursor-pointer' : undefined}
            >
              <FlowBeam
                d={splitPath}
                active={splitFlowing}
                color="#3b82f6"
                width={2.5}
                dashArray="7 8"
                dashPeriod={15}
                dashDur="0.74s"
                glow
                markerEnd="url(#eg-arr-blue)"
                cometDur="1.6s"
                cometBegin="0.38s"
                secondCometOffset="1.18s"
                cometSize={2.8}
              />

              {/* Label BELOW the split beam so the entire blue flowing curve stays unobstructed */}
              <rect x="416" y="207" width="214" height="22" rx="5.5" fill="var(--card)" stroke="var(--border)" />
              <text x="523" y="222" textAnchor="middle" fill="var(--muted-foreground)" fontSize="11.5">
                {mode === 'airport'
                  ? '全部海外流量经机场直出'
                  : mode === 'ai_split'
                    ? splitActiveCount > 0
                      ? `已勾选 ${splitActiveCount} 类服务机场直出`
                      : '暂未勾选分流项 (100% 走独享)'
                    : '按需机场分流支路 (未开启)'}
              </text>

              <rect
                x="702"
                y="176"
                width="164"
                height="40"
                rx="8"
                fill="var(--card)"
                stroke={splitFlowing ? '#3b82f6' : 'var(--border)'}
                strokeOpacity={splitFlowing ? 0.65 : 1}
              />
              <circle cx="719" cy="196" r="4.5" fill={splitFlowing ? '#3b82f6' : '#64748b'} />
              <text x="732" y="193" fill="var(--foreground)" fontSize="12" fontWeight="600">
                {mode === 'airport' ? '全部海外网站' : '高带宽分流服务'}
              </text>
              <text x="732" y="208" fill="var(--muted-foreground)" fontSize="11.5">
                {mode === 'airport' ? '不消耗独享出口流量' : trunc(splitSummary, 15)}
              </text>
            </g>
          )}

          {/* ---- NODE 0: Local Mac ---- */}
          <rect x="14" y="92" width="120" height="60" rx="10" fill="var(--card)" stroke="var(--border)" strokeWidth="1.5" />
          <circle cx="32" cy="114" r="5" fill={running ? 'var(--primary)' : '#64748b'} />
          <text x="45" y="118" fill="var(--foreground)" fontSize="13" fontWeight="700">
            本机 Mac
          </text>
          <text x="26" y="138" fill="var(--muted-foreground)" fontSize="12" fontFamily="SF Mono, ui-monospace, monospace">
            {running ? 'utun225 接管' : 'TUN 未启动'}
          </text>

          {/* ---- NODE 1: Airport Transit (when usesRelay) ---- */}
          {usesRelay && (
            <g onClick={onClickRelay} className={onClickRelay ? 'cursor-pointer' : undefined}>
              <rect
                x="224"
                y="92"
                width="150"
                height="60"
                rx="10"
                fill="var(--card)"
                stroke={hop1Broken ? '#f43f5e' : '#3b82f6'}
                strokeOpacity={running ? 0.72 : 0.35}
                strokeWidth="1.5"
              />
              <circle cx="242" cy="114" r="5" fill={hop1Broken ? '#f43f5e' : '#3b82f6'} />
              <text x="255" y="118" fill="var(--foreground)" fontSize="13" fontWeight="700">
                {mode === 'airport' ? '机场直出 ↻' : '机场中转 ↻'}
              </text>
              <text x="238" y="138" fill="var(--muted-foreground)" fontSize="12">
                {trunc(relayLabel, 14)}
                {relayDelayMs ? ` · ${relayDelayMs}ms` : ''}
              </text>
            </g>
          )}

          {/* ---- NODE 2: Dedicated Exit (Glowing Core) ---- */}
          <g
            opacity={mode === 'airport' ? 0.32 : 1}
            onClick={onClickExit}
            className={onClickExit ? 'cursor-pointer' : undefined}
          >
            <rect
              x="462"
              y="90"
              width="158"
              height="64"
              rx="10"
              fill="var(--card)"
              stroke={
                hop2Broken
                  ? '#f43f5e'
                  : isChecking
                    ? '#f59e0b'
                    : running && mode !== 'airport'
                      ? 'var(--primary)'
                      : 'var(--border)'
              }
              strokeWidth="1.8"
            />
            {running && mode !== 'airport' && !hop1Broken && (
              <circle
                cx="481"
                cy="113"
                r="8"
                fill={hop2Broken ? '#f43f5e' : isChecking ? '#f59e0b' : 'var(--primary)'}
                opacity="0.35"
              >
                <animate attributeName="r" values="5;11.5;5" dur="1.8s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.42;0.06;0.42" dur="1.8s" repeatCount="indefinite" />
              </circle>
            )}
            <circle
              cx="481"
              cy="113"
              r="5"
              fill={
                hop2Broken
                  ? '#f43f5e'
                  : isChecking
                    ? '#f59e0b'
                    : running && mode !== 'airport'
                      ? 'var(--primary)'
                      : '#64748b'
              }
            />
            <text x="494" y="117" fill="var(--foreground)" fontSize="13" fontWeight="700">
              {trunc(exitName || '独享出口', 10)} ↻
            </text>
            <text
              x="476"
              y="139"
              fill="var(--muted-foreground)"
              fontSize="12"
              fontFamily="SF Mono, ui-monospace, monospace"
            >
              {trunc(exitIp || (exitProto ? exitProto.toUpperCase() : '未配置'), 17)}
            </text>
          </g>

          {/* ---- NODE 3: Protected Overseas AI Services ---- */}
          <g opacity={mode === 'airport' ? 0.32 : 1}>
            <rect
              x="702"
              y="92"
              width="164"
              height="60"
              rx="10"
              fill="var(--card)"
              stroke={hop2Broken ? '#f43f5e' : 'var(--border)'}
              strokeOpacity={hop2Broken ? 0.65 : 1}
              strokeWidth="1.5"
            />
            <circle
              cx="720"
              cy="114"
              r="5"
              fill={
                !running || mode === 'airport'
                  ? '#64748b'
                  : hop2Broken || hop1Broken
                    ? '#f43f5e'
                    : isChecking
                      ? '#f59e0b'
                      : 'var(--primary)'
              }
            />
            <text x="733" y="118" fill="var(--foreground)" fontSize="13" fontWeight="700">
              {mode === 'ai_split' ? '默认全部海外' : '全部海外服务'}
            </text>
            <text x="716" y="138" fill="var(--muted-foreground)" fontSize="11.5">
              {activeMainFlow || !running ? 'Claude · ChatGPT · Google' : '受保护阻断中 · 零回落'}
            </text>
          </g>
        </svg>
      </div>
    </div>
  );
}
