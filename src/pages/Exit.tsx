import { useMemo, useState } from 'react';
import { useStore } from '../lib/store';
import { activeExit, newId, type ExitItem } from '../lib/profile';
import { isSubscriptionOrWebUrl, parsePlainProxy, parseUri, SUPPORTED_SCHEMES } from '../core/uri';
import type { ProxyNode, RelayMode } from '../core/types';

function tryParse(input: string, plainAs: 'socks' | 'http'): { node?: ProxyNode; error?: string } {
  const s = input.trim();
  if (!s) return {};
  if (s.includes('\n')) {
    return { error: '每条出口请填写单个落地节点；可多次添加保存多个出口' };
  }
  if (isSubscriptionOrWebUrl(s)) {
    return { error: '检测到订阅或网页链接：机场订阅请到「机场订阅」页导入；若出口是 HTTP(S) 代理，请填写端口或账号（如 http://user:pass@ip:port）' };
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
  const { profile, update, selectExit, connectWith, toast, status } = useStore();
  const cur = activeExit(profile);
  const [draft, setDraft] = useState<Draft | null>(() =>
    profile.exits.length === 0 ? emptyDraft(profile.relayMode) : null,
  );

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
    if (!parsed.node) return toast(parsed.error ?? '请填写出口地址');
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
    if (draft?.id === item.id) setDraft(rest.length === 0 ? emptyDraft(profile.relayMode) : null);
    if (rest.length === 0) {
      setDraft(emptyDraft(profile.relayMode));
    }
    if (status?.running && profile.overseasMode !== 'airport' && rest.length > 0) {
      await connectWith(nextProfile);
    } else {
      toast(`已删除「${item.name}」`);
    }
  };

  return (
    <div className="page">
      <div className="row">
        <h2>
          独享出口 IP <small className="muted">支持保存多个出口并手动切换，绝不自动乱跳 IP</small>
        </h2>
        <span className="spacer" />
        {!draft && (
          <button className="btn primary" onClick={startAdd}>
            + 添加出口
          </button>
        )}
      </div>

      {profile.exits.length > 0 && (
        <div className="exit-cards">
          {profile.exits.map((item) => {
            const isSelected = cur?.id === item.id;
            return (
              <section key={item.id} className={`card exit-card ${isSelected ? 'selected' : ''}`}>
                <header>
                  <span className={`exit-radio ${isSelected ? 'on' : ''}`} onClick={() => selectExit(item.id)} />
                  <span style={{ cursor: 'pointer' }} onClick={() => selectExit(item.id)}>
                    {item.name}
                  </span>
                  <span className="badge">{item.node.protocol}</span>
                  <span className="badge">
                    {item.relayMode === 'airport' ? '机场中转' : '直连出口'}
                  </span>
                  {isSelected && (
                    <span className="pill pass">
                      {profile.overseasMode === 'airport' ? '已选中（当前为直连机场模式）' : '当前使用'}
                    </span>
                  )}
                  <span className="spacer" />
                  {!isSelected && (
                    <button className="btn tiny primary" onClick={() => selectExit(item.id)}>
                      切换至此出口
                    </button>
                  )}
                  <button className="btn tiny" onClick={() => startEdit(item)}>
                    编辑
                  </button>
                  <button className="btn tiny ghost" onClick={() => remove(item)}>
                    删除
                  </button>
                </header>
                <div className="grid2 tight">
                  <div className="kv">
                    <span>服务器</span>
                    <b className="mono">
                      {item.node.server}:{item.node.port}
                    </b>
                  </div>
                  <div className="kv">
                    <span>绑定锁定 IP</span>
                    <b className="mono">{item.expectedIp || '首次使用自动锁定'}</b>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}

      {draft && (
        <section className="card">
          <header>{draft.id ? '编辑独享出口' : '添加独享出口'}</header>

          <div>
            <small className="muted">备注名称（方便区分不同地区或用途，如「美国住宅 - Claude」）</small>
            <input
              className="input"
              style={{ marginTop: 6 }}
              placeholder="例如：美国住宅 01（留空自动生成）"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>

          <div>
            <small className="muted">出口地址</small>
            <textarea
              className="input mono"
              style={{ marginTop: 6 }}
              rows={3}
              placeholder={'粘贴服务商给你的出口信息，例如：\n1.2.3.4:1080:user:pass   或   socks5://user:pass@1.2.3.4:1080   或   vless://…'}
              value={draft.input}
              onChange={(e) => setDraft({ ...draft, input: e.target.value })}
            />
          </div>

          {isPlain && (
            <div className="row gap">
              <span className="muted">纯文本格式按</span>
              <div className="seg">
                <button
                  className={draft.plainAs === 'socks' ? 'active' : ''}
                  onClick={() => setDraft({ ...draft, plainAs: 'socks' })}
                >
                  SOCKS5
                </button>
                <button
                  className={draft.plainAs === 'http' ? 'active' : ''}
                  onClick={() => setDraft({ ...draft, plainAs: 'http' })}
                >
                  HTTP
                </button>
              </div>
              <span className="muted">解析</span>
            </div>
          )}
          <small className="muted">支持：{SUPPORTED_SCHEMES.join(' · ')} · ip:端口:用户:密码</small>

          {parsed.error && <div className="alert bad">{parsed.error}</div>}
          {parsed.node && (
            <div className="preview">
              <div className="kv">
                <span>协议</span>
                <b>{parsed.node.protocol}</b>
              </div>
              <div className="kv">
                <span>服务器</span>
                <b className="mono">
                  {parsed.node.server}:{parsed.node.port}
                </b>
              </div>
              <div className="kv">
                <span>UDP</span>
                <b className={parsed.node.udp ? 'good' : 'warn'}>
                  {parsed.node.udp ? '支持' : '不支持（UDP 将被阻断，不会泄漏）'}
                </b>
              </div>
            </div>
          )}

          <div>
            <small className="muted">
              该出口的锁定出网 IP（留空则首次切到该出口时自动探测并绑定；不一致时立即阻断受保护流量）
            </small>
            <input
              className={`input mono ${ipValid ? '' : 'invalid'}`}
              style={{ marginTop: 6 }}
              placeholder="例如 203.0.113.10（留空自动锁定）"
              value={draft.expectedIp}
              onChange={(e) => setDraft({ ...draft, expectedIp: e.target.value })}
            />
          </div>

          <div className="choice">
            <label className={draft.relayMode === 'airport' ? 'active' : ''}>
              <input
                type="radio"
                checked={draft.relayMode === 'airport'}
                onChange={() => setDraft({ ...draft, relayMode: 'airport' })}
              />
              <div>
                <b>经机场中转（推荐）</b>
                <small>本机 → 机场节点 → 该独享出口。从国内直连海外住宅代理通常会被干扰或封锁。</small>
              </div>
            </label>
            <label className={draft.relayMode === 'none' ? 'active' : ''}>
              <input
                type="radio"
                checked={draft.relayMode === 'none'}
                onChange={() => setDraft({ ...draft, relayMode: 'none' })}
              />
              <div>
                <b>直连该出口</b>
                <small>该出口本身是抗封锁协议（如 VLESS Reality、Hysteria2）且国内可直连时使用。</small>
              </div>
            </label>
          </div>

          <div className="row gap">
            <span className="spacer" />
            {profile.exits.length > 0 && (
              <button className="btn ghost" onClick={() => setDraft(null)}>
                取消
              </button>
            )}
            <button className="btn primary" onClick={save}>
              {draft.id ? '保存修改' : '保存出口'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
