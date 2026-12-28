'use client';
import { useEffect, useRef, useState } from 'react';
import { api, del, patch, post, put, type Usage } from '../lib/api';
import styles from './admin-users.module.css';
import { AdminPasswordReset } from './admin-password-reset';
import { AdminTerminalEvents } from './admin-terminal-events';
import { AdminUserDetails } from './admin-user-details';
import { AdminUsageReview } from './admin-usage-review';

type Model = {id:string;displayName:string;publicId:string;enabled:boolean};
type Plan = {id:string;code:string;name:string;enabled:boolean};
type Access = {effectiveModelIds:string[];overrides:Array<{modelId:string;access:string}>;planAccess:Array<{modelId:string;planId:string}>;subscription:{planId:string}|null};
type Device = {id:string;deviceId:string;deviceName:string;status:string;lastSeenAt:string|null};
type Detail = {user:{email:string;status:string;role:string};wallet:{balance:number;regularBalance?:number;rewardBalance?:number;rewardExpiresAt?:string|null;rewardExpiringBalance?:number};plan:{code:string;name:string}|null;devices:Device[];usage:Usage|null;limits:{maxDevices:number};billingRisks:{pendingReview:number;unpaidRequests:number;unpaidPoints:number}};
const online = (device:Device) => device.status==='ACTIVE' && device.lastSeenAt!==null && Date.now()-Date.parse(device.lastSeenAt)<300000;

export function AdminUserDialog({userId,onClose,onChanged}:{userId:string;onClose:()=>void;onChanged:()=>void}) {
  const [showRecords,setShowRecords]=useState(false);
  const [tab,setTab]=useState('status');
  const [statusDraft,setStatusDraft]=useState('ACTIVE'),[direction,setDirection]=useState<1|-1>(1),[reason,setReason]=useState('');
  const dialog=useRef<HTMLDialogElement>(null), adjustment=useRef<{direction:number;key:string}|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null),[models,setModels]=useState<Model[]>([]),[plans,setPlans]=useState<Plan[]>([]);
  const [selected,setSelected]=useState<string[]>([]),[effective,setEffective]=useState<string[]>([]);
  const [amount,setAmount]=useState(''),[planCode,setPlanCode]=useState(''),[maxDevices,setMaxDevices]=useState('3');
  const [error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
  useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close();},[]);
  useEffect(()=>{
    const controller=new AbortController();setError('');
    void Promise.all([api<Detail>(`/api/v1/admin/users/${userId}`,{signal:controller.signal}),api<Access>(`/api/v1/admin/model-access?userId=${userId}`,{signal:controller.signal}),api<{data:Model[]}>('/api/v1/admin/models',{signal:controller.signal}),api<{data:Plan[]}>('/api/v1/admin/plans',{signal:controller.signal})]).then(([d,a,m,p])=>{
      if(controller.signal.aborted)return;
      setDetail(d);setStatusDraft(d.user.status==='ACTIVE'?'ACTIVE':'DISABLED');setModels(m.data.filter(model=>model.enabled&&!model.publicId.startsWith('mock/')));setPlans(p.data.filter(plan=>['STANDARD','PRO','PAYG','QUARTER'].includes(plan.code)&&(plan.enabled||plan.code==='PRO'||plan.code===d.plan?.code)));
      setEffective(a.effectiveModelIds);setPlanCode(d.plan?.code??'');setMaxDevices(String(d.limits.maxDevices));
      setSelected(m.data.filter(model=>{if(model.publicId.startsWith('mock/'))return false;const override=a.overrides.find(o=>o.modelId===model.id)?.access;return override==='ALLOW'||(override!=='DENY'&&a.planAccess.some(row=>row.modelId===model.id&&row.planId===a.subscription?.planId));}).map(model=>model.id));
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();
  },[userId,revision]);
  async function run(action:()=>Promise<unknown>,success:string){if(busy)return;setBusy(true);setError('');setMessage('');try{await action();setMessage(success);setRevision(value=>value+1);onChanged();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  const points=Math.round(Number(amount)*10000);
  async function adjust(direction:1|-1){
    if(!Number.isSafeInteger(points)||points<=0||points>1_000_000_000||reason.trim().length<10)return;
    if(adjustment.current?.direction!==direction)adjustment.current={direction,key:crypto.randomUUID()};
    await run(async()=>{await post(`/api/v1/admin/users/${userId}/wallet/adjust`,{points:direction*points,reason:reason.trim(),idempotencyKey:adjustment.current!.key});adjustment.current=null;setAmount('');},direction===1?'余额已增加，即时生效，无需审核':'余额已减少，即时生效，无需审核');
  }
  async function remove(){if(!window.confirm('删除此用户并撤销所有登录？付款和用量记录会保留。'))return;await run(async()=>{await del(`/api/v1/admin/users/${userId}`);onClose();},'用户已删除');}
  return <dialog ref={dialog} className={`provider-dialog ${styles.dialog}`} aria-label="管理用户" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}><div className={styles.layout}>
    <header className={styles.header}><div><small>用户管理</small><h2>{detail?.user.email??'正在读取用户…'}</h2><p>{detail?.user.role==='ADMIN'?'管理员':'普通用户'} · 用户编号 {userId.slice(0,8)} {detail&&<span className={detail.user.status==='ACTIVE'?styles.active:styles.locked}>{detail.user.status==='ACTIVE'?'正常':'已锁定'}</span>}</p></div><button className="mini-button" aria-label="关闭用户管理" disabled={busy} onClick={onClose}>关闭</button></header>
    <div className={styles.body}>
    {error&&<p className="error-text" role="alert">{error} <button className="mini-button" disabled={busy} onClick={()=>setRevision(value=>value+1)}>重新读取</button></p>}
    {message&&<p className="notice" role="status">{message}</p>}
    {!detail?<p role="status">正在读取…</p>:<>
      <div className={styles.summary}><div><span>可用总余额</span><strong>¥{(detail.wallet.balance/10000).toFixed(4)}</strong><small>{detail.wallet.balance<=0?'余额不足，暂停请求':'正常与奖励余额合计'}</small></div><div><span>当前套餐</span><strong>{detail.plan?.name??'未分配'}</strong><small>套餐决定默认权限</small></div><div><span>在线 / 已授权设备</span><strong>{detail.devices.filter(online).length} / {detail.devices.filter(d=>d.status==='ACTIVE').length}</strong><small>最近 5 分钟活动算在线</small></div><div><span>最大设备数</span><strong>{detail.limits.maxDevices}</strong><small>降低不自动移除设备</small></div></div>
      <nav className={styles.tabs} aria-label="用户管理分类">{[['status','状态'],['balance','余额'],['plan','套餐'],['models','模型'],['devices','设备']].map(([value,label])=><button key={value} aria-pressed={tab===value} onClick={()=>setTab(value)}>{label}</button>)}</nav>
<div hidden={tab!=="status"}><section className="panel"><h3>账户状态</h3><p>锁定后暂停该用户的模型请求；解锁后按余额与权限恢复使用。</p><div className="field"><label htmlFor="user-status">账户状态</label><select id="user-status" disabled={busy} value={statusDraft} onChange={event=>setStatusDraft(event.target.value)}><option value="ACTIVE">正常</option><option value="DISABLED">锁定</option></select></div><button className="button button-small" disabled={busy||statusDraft===detail.user.status} onClick={()=>void run(()=>patch(`/api/v1/admin/users/${userId}`,{status:statusDraft}),statusDraft==='ACTIVE'?'用户已解锁':'用户已锁定，App 会显示锁定状态')}>保存状态</button></section></div>
<div hidden={tab!=="balance"}><section className="panel"><h3>余额构成</h3><div className={styles.balanceParts}><div><span>正常余额</span><strong>{detail.wallet.regularBalance==null?'—':`¥${(detail.wallet.regularBalance/10000).toFixed(4)}`}</strong></div><div><span>奖励余额</span><strong>{detail.wallet.rewardBalance==null?'—':`¥${(detail.wallet.rewardBalance/10000).toFixed(4)}`}</strong></div></div>{detail.wallet.rewardExpiresAt&&<p>其中 ¥{((detail.wallet.rewardExpiringBalance??0)/10000).toFixed(4)} 奖励将于 {new Date(detail.wallet.rewardExpiresAt).toLocaleString("zh-CN",{timeZone:'Asia/Shanghai'})} 到期</p>}
      <h3>调整余额</h3><p>保存后即时生效，并写入审计记录。请输入正数金额。</p><div className="form-grid"><div className="field"><label htmlFor="balance-direction">操作方向</label><select id="balance-direction" value={direction} disabled={busy} onChange={e=>{setDirection(Number(e.target.value) as 1|-1);adjustment.current=null;}}><option value={1}>增加余额</option><option value={-1}>减少余额</option></select></div><div className="field"><label htmlFor="user-balance-amount">金额（元）</label><input id="user-balance-amount" type="number" min={.0001} max={100000} step={.0001} value={amount} disabled={busy} onChange={event=>{setAmount(event.target.value);adjustment.current=null;}}/></div></div><div className="field"><label htmlFor="balance-reason">调整原因（10～500 字）</label><input id="balance-reason" value={reason} maxLength={500} disabled={busy} onChange={e=>{setReason(e.target.value);adjustment.current=null;}} placeholder="填写原因，便于后续核对"/></div><button className="button button-small" disabled={busy||!Number.isSafeInteger(points)||points<=0||points>1_000_000_000||reason.trim().length<10||(direction===-1&&points>detail.wallet.balance)} onClick={()=>void adjust(direction)}>确认{direction===1?'增加':'减少'}余额</button>{direction===-1&&points>detail.wallet.balance&&<p className="error-text">扣减金额不能超过当前余额。</p>}</section></div>
<div hidden={tab!=="plan"}><section className="panel"><h3>套餐类型</h3><div className="field"><label htmlFor="user-plan">套餐</label><select id="user-plan" value={planCode} disabled={busy} onChange={event=>setPlanCode(event.target.value)}><option value="">未分配</option>{plans.map(plan=><option key={plan.id} value={plan.code}>{plan.name}</option>)}</select></div><p>保存后更新用户的套餐权限。正常账号使用资格长期有效；季度套餐赠送额度仍按套餐规则到期。人工开通不代表已付款。</p><button className="mini-button" disabled={busy||!planCode||planCode===detail.plan?.code} onClick={()=>void run(()=>post('/api/v1/admin/subscriptions/grant',{userId,planCode,days:planCode==='QUARTER'?90:30}),'套餐已更新，请核对可使用的模型')}>保存套餐</button></section></div>
<div hidden={tab!=="models"}><section className="panel"><h3>可使用的模型</h3><div className="model-choice-grid">{models.map(model=><label key={model.id} className="model-choice"><input type="checkbox" checked={selected.includes(model.id)} disabled={busy} onChange={event=>setSelected(ids=>event.target.checked?[...ids,model.id]:ids.filter(id=>id!==model.id))}/><span>{model.displayName}<br/><small>{!model.enabled?'模型停用':effective.includes(model.id)?'当前可用':'当前未生效'}</small></span></label>)}</div><button className="mini-button" disabled={busy} onClick={()=>void run(()=>put(`/api/v1/admin/users/${userId}/models`,{modelIds:selected}),'模型权限已保存')}>保存模型</button></section></div>
<div hidden={tab!=="devices"}><section className="panel"><h3>在线设备 / 最大设备</h3><p>在线 {detail.devices.filter(online).length} 台 · 已授权 {detail.devices.filter(device=>device.status==='ACTIVE').length} 台。在线按最近 5 分钟活动判断。</p><div className="field"><label htmlFor="user-max-devices">最大设备数</label><input id="user-max-devices" type="number" min={1} max={100} value={maxDevices} disabled={busy} onChange={event=>setMaxDevices(event.target.value)}/></div><button className="mini-button" disabled={busy||!Number.isInteger(Number(maxDevices))||Number(maxDevices)<1||Number(maxDevices)>100} onClick={()=>void run(()=>put(`/api/v1/admin/users/${userId}/devices-limit`,{maxDevices:Number(maxDevices)}),'最大设备数已保存')}>保存设备上限</button><p>降低上限不自动踢出已有设备；可在下方停用设备。</p>{detail.devices.length?<div className="table-wrap"><table className={`data-table ${styles.deviceTable}`}><thead><tr><th>设备</th><th>状态</th><th>最近活动</th><th>操作</th></tr></thead><tbody>{detail.devices.map(device=><tr key={device.id}><td>{device.deviceName}<br/><small style={{overflowWrap:"anywhere"}}>设备号：{device.deviceId}</small></td><td>{online(device)?'在线':device.status==='ACTIVE'?'离线':'已停用'}</td><td>{device.lastSeenAt?new Date(device.lastSeenAt).toLocaleString('zh-CN'):'—'}</td><td><button className="mini-button" disabled={busy} onClick={()=>void run(()=>patch(`/api/v1/admin/devices/${device.id}`,{status:device.status==='ACTIVE'?'REVOKED':'ACTIVE'}),'设备状态已更新')}>{device.status==='ACTIVE'?'停用':'恢复'}</button></td></tr>)}</tbody></table></div>:<p>暂无设备。</p>}</section></div>
{(tab==='status'||tab==='devices')&&<AdminTerminalEvents key={userId} userId={userId}/>}
<details className={styles.more} onToggle={event=>setShowRecords(event.currentTarget.open)}>
  <summary>网络链路与历史记录</summary>
  {showRecords&&<AdminUserDetails key={`${userId}-${revision}`} userId={userId}/>}
</details>
<details className={styles.more}><summary>账户安全与风险核对</summary><AdminPasswordReset userId={userId} busy={busy} setBusy={setBusy} onChanged={()=>{setRevision(v=>v+1);onChanged();}}/><p>待核对 {Number(detail.billingRisks.pendingReview)} 条 · 待结算 {Number(detail.billingRisks.unpaidRequests)} 条，¥{(Number(detail.billingRisks.unpaidPoints)/10000).toFixed(4)}。异常不会自动锁定账号。</p><AdminUsageReview userId={userId} onReviewed={()=>setRevision(value=>value+1)}/>{detail.user.role!=='ADMIN'&&<button className="mini-button danger" disabled={busy} onClick={()=>void remove()}>删除用户</button>}</details>
    </>}
  </div></div></dialog>;
}

export function CreateUserDialog({onClose,onCreated}:{onClose:()=>void;onCreated:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close();},[]);
  async function create(){if(busy)return;setBusy(true);setError('');try{await post('/api/v1/admin/users',{email,password,role:'USER'});onCreated();onClose();}catch(e){setError((e as Error).message);setBusy(false);}}
  return <dialog ref={dialog} className="provider-dialog" aria-label="创建用户" onCancel={e=>{e.preventDefault();if(!busy)onClose();}}><form className="provider-dialog-content" onSubmit={e=>{e.preventDefault();void create();}}><h2>创建用户</h2><div className="field"><label htmlFor="new-user-email">邮箱</label><input id="new-user-email" type="email" required value={email} onChange={e=>setEmail(e.target.value)}/></div><div className="field"><label htmlFor="new-user-password">初始密码（至少 12 位）</label><input id="new-user-password" type="password" minLength={12} required autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></div><p>创建后可在用户弹窗分配模型；没有有效服务周期的账号不能调用模型。</p>{error&&<p className="error-text" role="alert">{error}</p>}<div className="inline-actions"><button className="button" disabled={busy}>{busy?'正在创建…':'创建用户'}</button><button type="button" className="mini-button" disabled={busy} onClick={onClose}>取消</button></div></form></dialog>;
}
