'use client';

import { useEffect, useState } from 'react';
import { api, patch } from '../lib/api';

type Detail = {
  user: { email: string; status: string };
  devices: Array<{ id: string; deviceId: string; deviceName: string; status: string; lastSeenAt: string | null }>;
  subscriptions: Array<{ id: string; status: string; currentPeriodEnd: string }>;
};
type Finance = {
  wallet: { balance: number };
  transactions: Array<{ id: string; type: string; points: number; createdAt: string }>;
};
type NetworkDevice = {
  id: string; networkEnabled: boolean;
  binding: { id: string; status: string; stableNodeId: string | null; updatedAt: string } | null;
  route: { mode: string; latencyMs: number | null; measuredAt: string; reportedAt: string } | null;
  attempts?: Array<{ measuredAt: number; mode: string; latencyMs: number | null; discovery: string }>;
};
type NetworkInfo = { devices: NetworkDevice[] };
const routeModeName = (mode: string) => mode === 'direct' ? '直连' : mode === 'relay' ? '中继' : mode === 'https' ? 'HTTPS' : mode;
const discoveryName: Record<string, string> = { direct: '已发现直连', derp: '收到 DERP 回复', peer_relay: '收到节点中继回复', timeout: '探测超时', no_response: '未收到有效回复' };
const nodeStatusName: Record<string, string> = { ENROLLING: '注册中', BOUND: '已绑定', REVOKING: '移除中', REVOKED: '已移除' };
const formatTime = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN') : '—';
type NetworkAction = 'remove' | 'disable' | 'enable';
const confirmNetworkAction: Record<NetworkAction, string> = {
  remove: '移除当前 Headscale 节点？设备仍有接入资格，客户端可以重新注册。',
  disable: '禁用此设备的 Headscale 接入？当前节点将被移除，设备可继续通过 HTTPS 使用平台。',
  enable: '允许此设备重新注册 Headscale？',
};
type Activity = {
  inviteCount: number;
  invited: Array<{ status: string; registeredAt: string; qualifiedAt: string | null }>;
  referredBy: { status: string } | null;
  orders: Array<{ id: string; amount: string; status: string; createdAt: string }>;
};

export function AdminUserDetails({ userId }: { userId: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [finance, setFinance] = useState<Finance | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [networkError, setNetworkError] = useState('');
  const [networkRevision, refreshNetwork] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    setNetwork(null);
    setNetworkError('');
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const info = await api<NetworkInfo>(`/api/v1/admin/users/${userId}/network`, { signal: controller.signal });
        if (!controller.signal.aborted) { setNetwork(info); setNetworkError(''); }
      } catch (reason) {
        if (!controller.signal.aborted) setNetworkError((reason as { message?: string }).message ?? '网络链路加载失败。');
      } finally { pending = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [userId, revision, networkRevision]);

  async function changeNetwork(id: string, action: NetworkAction) {
    if (!window.confirm(confirmNetworkAction[action])) return;
    setBusy(true);
    setError('');
    try {
      await patch(`/api/v1/admin/users/${userId}/devices/${id}/network`, { action });
      refreshNetwork(value => value + 1);
    } catch (reason) {
      setError((reason as { message?: string }).message ?? 'Headscale 操作失败。');
    } finally { setBusy(false); }
  }

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null); setFinance(null); setActivity(null); setError('');
    void Promise.all([
      api<Detail>(`/api/v1/admin/users/${userId}`, { signal: controller.signal }),
      api<Finance>(`/api/v1/admin/users/${userId}/finance`, { signal: controller.signal }),
      api<Activity>(`/api/v1/admin/users/${userId}/activity`, { signal: controller.signal }),
    ]).then(([user, money, history]) => {
      if (!controller.signal.aborted) { setDetail(user); setFinance(money); setActivity(history); }
    }).catch((reason) => {
      if (!controller.signal.aborted) setError((reason as { message?: string }).message ?? '用户详情加载失败。');
    });
    return () => controller.abort();
  }, [userId, revision]);

  async function toggleDevice(id: string, status: string) {
    if (!window.confirm(status === 'ACTIVE' ? '确定停用此设备？' : '确定恢复此设备？')) return;
    setBusy(true); setError('');
    try {
      await patch(`/api/v1/admin/devices/${id}`, { status: status === 'ACTIVE' ? 'REVOKED' : 'ACTIVE' });
      setRevision(value => value + 1);
    } catch (reason) { setError((reason as { message?: string }).message ?? '设备操作失败。'); }
    finally { setBusy(false); }
  }

  if (error && !detail) return <p className="error-text" role="alert">{error} <button className="mini-button" onClick={() => setRevision(value => value + 1)}>重试</button></p>;
  if (!detail || !finance || !activity) return <p role="status">正在读取用户详情…</p>;
  return <div>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="stat-grid"><div className="stat"><span className="stat-label">账号</span><strong>{detail.user.status}</strong><small>{detail.user.email}</small></div>
      <div className="stat"><span className="stat-label">人民币余额</span><strong>¥{(finance.wallet.balance/10000).toFixed(4)}</strong><small>以服务端钱包为准</small></div>
      <div className="stat"><span className="stat-label">活跃设备</span><strong>{detail.devices.filter(device => device.status === 'ACTIVE').length}</strong></div>
      <div className="stat"><span className="stat-label">邀请人数</span><strong>{activity.inviteCount}</strong><small>最近 100 条记录；{activity.referredBy ? '由其他用户邀请' : '未填写邀请'}</small></div></div>
    <h3>设备</h3>
    {networkError && <p className="error-text" role="alert">{networkError} <button className="mini-button" onClick={() => refreshNetwork(value => value + 1)}>重试</button></p>}
    {detail.devices.length ? <div className="table-wrap"><table className="data-table">
      <thead><tr><th>名称</th><th>设备号</th><th>终端状态</th><th>最后活动</th><th>Headscale 接入</th><th>节点状态</th><th>最近上报链路</th><th>延迟</th><th>测量时间</th><th>打洞记录</th><th>Headscale 操作</th><th>终端操作</th></tr></thead>
      <tbody>{detail.devices.map(device => {
        const current = network?.devices.find(entry => entry.id === device.id);
        const binding = current?.binding;
        const route = current?.route;
        const removable = binding?.status === 'BOUND' || binding?.status === 'ENROLLING';
        return <tr key={device.id}>
          <td>{device.deviceName}</td><td><code>{device.deviceId}</code></td><td>{device.status}</td><td>{formatTime(device.lastSeenAt)}</td>
          <td>{current ? current.networkEnabled ? (device.status === 'ACTIVE' && detail.user.status === 'ACTIVE' ? '允许' : '终端或账号已停用') : '禁用' : '—'}</td>
          <td>{current ? binding ? nodeStatusName[binding.status] ?? binding.status : '未绑定' : '—'}
            {binding?.stableNodeId && <div><small>节点 {binding.stableNodeId}</small></div>}</td>
          <td>{route ? routeModeName(route.mode) : current ? '暂无上报' : '—'}</td>
          <td>{route?.latencyMs != null ? route.latencyMs + ' ms' : '—'}</td>
          <td>{formatTime(route?.measuredAt ?? null)}</td>
          <td>{current?.attempts?.length ? <details>
            <summary>最近 {current.attempts.length} 次</summary>
            <ul>{current.attempts.map(attempt => <li key={attempt.measuredAt}>
              {new Date(attempt.measuredAt).toLocaleString('zh-CN')} · {discoveryName[attempt.discovery]} · {routeModeName(attempt.mode)}
              {attempt.latencyMs !== null && ` ${attempt.latencyMs} ms`}
            </li>)}</ul>
          </details> : '—'}</td>
          <td>{current && <>
            <button className="mini-button" disabled={busy || !removable} onClick={() => void changeNetwork(device.id, 'remove')}>移除节点</button>
            <button className="mini-button" disabled={busy} onClick={() => void changeNetwork(device.id, current.networkEnabled ? 'disable' : 'enable')}>{current.networkEnabled ? '禁用接入' : '恢复接入'}</button>
          </>}</td>
          <td><button className="mini-button" disabled={busy} onClick={() => void toggleDevice(device.id, device.status)}>{device.status === 'ACTIVE' ? '停用终端' : '恢复终端'}</button></td>
        </tr>;
      })}</tbody>
    </table></div> : <p>暂无设备。</p>}
    <h3>服务开通记录</h3>{detail.subscriptions.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>状态</th><th>周期截止</th></tr></thead><tbody>{detail.subscriptions.map(entry => <tr key={entry.id}><td>{entry.status}</td><td>{new Date(entry.currentPeriodEnd).toLocaleString('zh-CN')}</td></tr>)}</tbody></table></div> : <p>暂无开通记录。当前不提供自动续费。</p>}
    <h3>余额记录</h3>{finance.transactions.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>时间</th><th>类型</th><th>变动</th></tr></thead><tbody>{finance.transactions.map(entry => <tr key={entry.id}><td>{new Date(entry.createdAt).toLocaleString('zh-CN')}</td><td>{entry.type}</td><td>¥{(entry.points/10000).toFixed(4)}</td></tr>)}</tbody></table></div> : <p>暂无点数流水。测算用量不代表实际扣费。</p>}
    <h3>邀请情况</h3>{activity.invited.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>注册时间</th><th>状态</th></tr></thead><tbody>{activity.invited.map((entry, index) => <tr key={`${entry.registeredAt}-${index}`}><td>{new Date(entry.registeredAt).toLocaleString('zh-CN')}</td><td>{entry.status}</td></tr>)}</tbody></table></div> : <p>暂无邀请记录。</p>}
    <h3>付款记录</h3>{activity.orders.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>时间</th><th>金额</th><th>状态</th></tr></thead><tbody>{activity.orders.map(entry => <tr key={entry.id}><td>{new Date(entry.createdAt).toLocaleString('zh-CN')}</td><td>¥{entry.amount}</td><td>{entry.status}</td></tr>)}</tbody></table></div> : <p>暂无付款记录。当前没有自动续费。</p>}
  </div>;
}
