import { useMemo, useState } from 'react';
import { CheckCircle2, Pencil, Plus, ShieldCheck, Trash2, Zap } from 'lucide-react';
import type { ProxyNode, RelayMode } from '../core/types';
import { isSubscriptionOrWebUrl, parsePlainProxy, parseUri, SUPPORTED_SCHEMES } from '../core/uri';
import { activeExit, newId, type ExitItem } from '../lib/profile';
import { useStore } from '../lib/store';
import { cn } from '../lib/utils';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Input,
  Textarea,
} from '../components/ui/primitives';

function tryParse(input: string, plainAs: 'socks' | 'http'): { node?: ProxyNode; error?: string } {
  const s = input.trim();
  if (!s) return {};
  if (s.includes('\n')) {
    return { error: '每条出口请填写单个落地节点；可多次添加保存多个出口' };
  }
  if (isSubscriptionOrWebUrl(s)) {
    return {
      error:
        '检测到订阅或网页链接：机场订阅请到「机场订阅源」导入；若出口是 HTTP(S) 代理，请填写端口或账号（如 http://user:pass@ip:port）',
    };
  }
  try {
    const plain = !/^[a-z0-9+-]+:\/\//i.test(s) ? parsePlainProxy(s, plainAs) : null;
    const node = plain ?? parseUri(s);
    return { node };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

interface Draft {
  id?: string;
  name: string;
  input: string;
  plainAs: 'socks' | 'http';
  expectedIp: string;
  relayMode: RelayMode;
}

function emptyDraft(defaultRelay: RelayMode): Draft {
  return { name: '', input: '', plainAs: 'socks', expectedIp: '', relayMode: defaultRelay };
}

export default function Exit() {
  const { profile, update, selectExit, setOverseasMode, connectWith, toast, status } = useStore();
  const cur = activeExit(profile);
  const [draft, setDraft] = useState<Draft | null>(null);

  const parsed = useMemo(
    () => (draft ? tryParse(draft.input, draft.plainAs) : {}),
    [draft?.input, draft?.plainAs],
  );
  const isPlain = !!draft && draft.input.trim() !== '' && !/^[a-z0-9+-]+:\/\//i.test(draft.input.trim());
  const ipValid =
    !draft?.expectedIp.trim() ||
    /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+$/i.test(draft.expectedIp.trim());

  const startAdd = () => setDraft(emptyDraft(profile.relayMode));
  const startEdit = (item: ExitItem) =>
    setDraft({
      id: item.id,
      name: item.name,
      input: item.input,
      plainAs: item.plainAs,
      expectedIp: item.expectedIp,
      relayMode: item.relayMode,
    });

  const save = async () => {
    if (!draft) return;
    if (!parsed.node) return toast(parsed.error ?? '请填写有效的出口地址');
    if (!ipValid) return toast('锁定 IP 格式不正确');

    const id = draft.id ?? newId();
    const autoName =
      parsed.node.name && !parsed.node.name.startsWith(`${parsed.node.protocol}-`)
        ? parsed.node.name
        : `出口 ${parsed.node.server}`;
    const name = draft.name.trim() || autoName;
    const item: ExitItem = {
      id,
      name,
      input: draft.input.trim(),
      plainAs: draft.plainAs,
      node: { ...parsed.node, name },
      expectedIp: draft.expectedIp.trim(),
      relayMode: draft.relayMode,
    };

    const exists = profile.exits.some((e) => e.id === id);
    const nextExits = exists
      ? profile.exits.map((e) => (e.id === id ? item : e))
      : [...profile.exits, item];
    const nextSelected = profile.selectedExitId && exists ? profile.selectedExitId : id;
    const nextProfile = {
      ...profile,
      exits: nextExits,
      selectedExitId: nextSelected,
      relayMode: draft.relayMode,
    };
    update(() => nextProfile);
    setDraft(null);

    if (status?.running && nextProfile.overseasMode !== 'airport') {
      await connectWith(nextProfile);
    } else {
      toast(exists ? `已更新「${name}」` : `已添加并选中「${name}」`);
    }
  };

  const remove = async (item: ExitItem) => {
    const rest = profile.exits.filter((e) => e.id !== item.id);
    const nextSelected =
      profile.selectedExitId === item.id ? (rest[0]?.id ?? '') : profile.selectedExitId;
    const nextProfile = { ...profile, exits: rest, selectedExitId: nextSelected };
    update(() => nextProfile);
    if (status?.running && profile.overseasMode !== 'airport' && rest.length > 0) {
      await connectWith(nextProfile);
    } else {
      toast(`已删除「${item.name}」`);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">独享出口节点池</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            每条出口独立记忆锁定出网 IP，掉线即触发零回落阻断，绝不自动乱跳其他出口
          </p>
        </div>
        <Button variant="default" onClick={startAdd}>
          <Plus className="h-4 w-4" />
          新增独享出口
        </Button>
      </div>

      {profile.exits.length === 0 ? (
        <Card className="p-10 text-center space-y-3 border-dashed">
          <div className="mx-auto h-10 w-10 rounded-full bg-primary/12 text-primary flex items-center justify-center">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">暂未配置独享落地出口</h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              支持静态住宅代理商提供的 <code className="font-mono">ip:端口:账号:密码</code> 纯文本格式、小火箭复制链接以及 VLESS / Trojan / SOCKS5 / Hysteria2 等 10 种协议。
            </p>
          </div>
          <Button variant="default" onClick={startAdd}>
            <Plus className="h-4 w-4" />
            立即添加第一条出口
          </Button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {profile.exits.map((item) => {
            const isSelected = cur?.id === item.id;
            const activeInUse = isSelected && profile.overseasMode !== 'airport';
            return (
              <Card
                key={item.id}
                className={cn(
                  'p-4 space-y-3.5 transition-all',
                  activeInUse ? 'border-primary shadow-sm' : 'hover:border-muted-foreground/35',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    onClick={async () => {
                      await selectExit(item.id);
                      if (profile.overseasMode === 'airport') await setOverseasMode('exit');
                    }}
                    className="min-w-0 cursor-pointer space-y-1"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          'h-2.5 w-2.5 rounded-full shrink-0',
                          activeInUse ? 'bg-primary' : 'bg-muted-foreground/40',
                        )}
                      />
                      <b className="text-sm font-bold truncate">{item.name}</b>
                      {activeInUse && <Badge variant="success">当前主出口</Badge>}
                      {isSelected && profile.overseasMode === 'airport' && (
                        <Badge variant="secondary">已选中 (当前直连机场)</Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 pl-4">
                      <Badge variant="outline" className="font-mono uppercase">
                        {item.node.protocol}
                      </Badge>
                      <Badge variant="secondary">
                        {item.relayMode === 'airport' ? '经前置机场中转' : '本机直连出口'}
                      </Badge>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {!activeInUse && (
                      <Button
                        variant="default"
                        size="xs"
                        onClick={async () => {
                          await selectExit(item.id);
                          if (profile.overseasMode === 'airport') await setOverseasMode('exit');
                        }}
                      >
                        <Zap className="h-3 w-3" />
                        热切至此
                      </Button>
                    )}
                    <Button variant="ghost" size="xs" onClick={() => startEdit(item)} title="编辑出口">
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button variant="ghost" size="xs" onClick={() => remove(item)} title="删除出口">
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 rounded-lg bg-secondary/70 border border-border p-3 text-xs">
                  <div>
                    <div className="text-muted-foreground">节点连接地址</div>
                    <div className="font-mono font-medium mt-0.5 truncate">
                      {item.node.server}:{item.node.port}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">绑定锁定出网 IP</div>
                    <div className="font-mono font-semibold text-foreground mt-0.5 truncate">
                      {item.expectedIp || '首次连接自动探测锁定'}
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add / Edit Exit Dialog */}
      <Dialog
        open={!!draft}
        onClose={() => setDraft(null)}
        title={draft?.id ? '编辑独享出口' : '添加独享出口'}
        description={`支持 ${SUPPORTED_SCHEMES.join(' · ')} · ip:端口:账号:密码 · 小火箭复制链接`}
        maxWidth="max-w-xl"
      >
        {draft && (
          <div className="space-y-4 text-xs">
            <div className="space-y-1.5">
              <label className="font-medium text-foreground">
                备注名称 <span className="text-muted-foreground font-normal">（如「US-原生住宅 · Claude」）</span>
              </label>
              <Input
                placeholder="留空则按服务器地址自动命名"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <label className="font-medium text-foreground">出口连接串</label>
              <Textarea
                rows={3}
                className="font-mono"
                placeholder={'粘贴代理信息，例如：\n203.0.113.10:12324:user:pass  或  socks5://user:pass@203.0.113.10:1080  或  vless://…'}
                value={draft.input}
                onChange={(e) => setDraft({ ...draft, input: e.target.value })}
              />
            </div>

            {isPlain && (
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">纯文本协议类型：</span>
                <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5">
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, plainAs: 'socks' })}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs cursor-pointer',
                      draft.plainAs === 'socks' ? 'bg-card font-semibold shadow-2xs' : 'text-muted-foreground',
                    )}
                  >
                    SOCKS5 (推荐)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, plainAs: 'http' })}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs cursor-pointer',
                      draft.plainAs === 'http' ? 'bg-card font-semibold shadow-2xs' : 'text-muted-foreground',
                    )}
                  >
                    HTTP
                  </button>
                </div>
              </div>
            )}

            {parsed.error && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-rose-400">
                {parsed.error}
              </div>
            )}

            {parsed.node && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-medium text-emerald-500">
                  <CheckCircle2 className="h-4 w-4" />
                  已识别 {parsed.node.protocol.toUpperCase()} 节点
                </span>
                <span className="font-mono text-foreground">
                  {parsed.node.server}:{parsed.node.port} · UDP {parsed.node.udp ? '支持' : '阻断防漏'}
                </span>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="font-medium text-foreground">
                期望锁定出网 IP <span className="text-muted-foreground font-normal">（留空则首次连通时自动锁定）</span>
              </label>
              <Input
                className={cn('font-mono', !ipValid && 'border-rose-500')}
                placeholder="例如 203.0.113.10（留空自动探测并锁定）"
                value={draft.expectedIp}
                onChange={(e) => setDraft({ ...draft, expectedIp: e.target.value })}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setDraft({ ...draft, relayMode: 'airport' })}
                className={cn(
                  'rounded-lg border p-3 text-left cursor-pointer transition-colors space-y-1',
                  draft.relayMode === 'airport'
                    ? 'border-primary bg-primary/10'
                    : 'border-border bg-background hover:bg-accent/50',
                )}
              >
                <div className="font-semibold">经机场跳板中转（推荐）</div>
                <div className="text-[11px] text-muted-foreground leading-relaxed">
                  本机 → 机场节点 → 该独享出口。解决国内直连海外静态住宅 IP 端口被封或高丢包问题。
                </div>
              </button>

              <button
                type="button"
                onClick={() => setDraft({ ...draft, relayMode: 'none' })}
                className={cn(
                  'rounded-lg border p-3 text-left cursor-pointer transition-colors space-y-1',
                  draft.relayMode === 'none'
                    ? 'border-primary bg-primary/10'
                    : 'border-border bg-background hover:bg-accent/50',
                )}
              >
                <div className="font-semibold">本机直连该出口</div>
                <div className="text-[11px] text-muted-foreground leading-relaxed">
                  仅当出口本身为抗封锁协议（如自建 VLESS Reality / Hysteria2）且国内可直连时使用。
                </div>
              </button>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button variant="ghost" onClick={() => setDraft(null)}>
                取消
              </Button>
              <Button variant="default" onClick={save}>
                {draft.id ? '保存修改' : '保存出口'}
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
