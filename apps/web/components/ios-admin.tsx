'use client';
import {useEffect, useState} from 'react';
import {api, post} from '../lib/api';

type Phone = {id:string; email:string; suffix:string; team:string|null; teams:string[];
  revoked:boolean; version?:string; build?:number; expiresAt?:string};
type Log = {id:string; trace:string; application:string|null; email:string; at:string;
  operation:string; step:string; result:string; detail:string; version:string};
type Page = {data:Log[]; next:string|null};
const labels:Record<string,string> = {
  scan:'检测 USB',apply:'申请并安装',check:'检查版本',usb:'USB 安装',pair:'无线配对',wireless:'无线更新',
  auto:'自动更新设置',forget:'解除配对',wait:'等待首装',scheduled:'自动更新',operation:'操作',
  application:'提交申请',eligibility:'匹配签名包',download:'下载',verify:'校验',start:'开始',ok:'完成',
  error:'失败',pending:'待审核',signing:'等待签名',ready:'可安装',revoked:'已撤销',
  decision:'管理员审批',publish:'发布',sign:'签名',approve:'绑定',revoke:'撤销',
};
const label=(key:string)=>labels[key]??key;

export function IosAdmin() {
  const [phones,setPhones]=useState<Phone[]>([]);
  const [query,setQuery]=useState('');
  const [page,setPage]=useState<Page>({data:[],next:null});
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [selected,setSelected]=useState('');
  const [team,setTeam]=useState('');
  const [filter,setFilter]=useState('');
  const current=phones.find(p=>p.id===selected);
  const matches=phones.filter(p=>(p.email+' '+p.suffix).toLowerCase().includes(query.trim().toLowerCase()));

  async function load(email='',before?:string) {
    setBusy(true);
    setError('');
    try {
      const params=new URLSearchParams({email});
      if(before)params.set('before',before);
      const [rows,events]=await Promise.all([
        api<Phone[]>('/api/v1/admin/ios/applications?summary=1'),
        api<Page>('/api/v1/admin/ios/logs?'+params),
      ]);
      setPhones(rows);
      setFilter(email);
      setPage(prev=>before?{...events,data:[...prev.data,...events.data]}:events);
    } catch {setError('读取失败，请刷新重试。');}
    finally {setBusy(false);}
  }
  useEffect(()=>{void load();},[]);

  async function save(value:string|null) {
    if(!current || busy)return;
    if(!value && !window.confirm('撤销 '+current.email+' 的设备 '+current.suffix+' 的下载授权？'))return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await post('/api/v1/admin/ios/decision',{id:current.id,team:value});
      setMessage(current.email+' · '+current.suffix+(value?' 已绑定 '+value:' 已撤销'));
      setSelected('');
      await load(filter);
    } catch {setError('保存失败，请刷新后核对授权状态。');}
    finally {setBusy(false);}
  }

  return <>
    <div className="toolbar"><h2>设备与签名团队</h2>
      <input className="search-input" placeholder="邮箱或设备尾号" aria-label="查找内测申请" value={query}
        onChange={e=>{setQuery(e.target.value);setSelected('');}}/>
      <button className="mini-button" disabled={busy} onClick={()=>load(filter)}>刷新</button>
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    {message && <p className="notice" role="status">{message}</p>}
    <section className="panel"><div className="table-wrap"><table className="data-table">
      <thead><tr><th>登录邮箱</th><th>设备尾号</th><th>Team ID</th><th>状态 / 版本</th><th>操作</th></tr></thead>
      <tbody>{matches.map(phone=><tr key={phone.id}>
        <td>{phone.email}</td><td>{phone.suffix}</td><td>{phone.team??'—'}</td>
        <td>{phone.revoked?'已撤销':!phone.team?'待审批':phone.version?
          '可安装 '+phone.version+' ('+phone.build+')':'已绑定，等待签名'}</td>
        <td><div className="inline-actions">
          <button className="mini-button" disabled={busy} onClick={()=>{
            setSelected(phone.id);setTeam(phone.team??(phone.teams.length===1?phone.teams[0]:''));setMessage('');
          }}>{phone.team && !phone.revoked?'管理':'绑定'}</button>
          <button className="mini-button" disabled={busy} onClick={()=>load(phone.email)}>查日志</button>
        </div></td>
      </tr>)}</tbody>
    </table></div>
    {!matches.length && <p>{busy?'正在读取…':query?'没有匹配的设备。':'请先在 Windows Bridge 通过 USB 提交内测申请。'}</p>}
    </section>
    {current && <section className="panel"><h2>{current.email} · {current.suffix}</h2>
      <div className="field"><label htmlFor="ios-team">签名团队 Team ID</label>
        <input id="ios-team" list="ios-teams" value={team} maxLength={10} disabled={busy}
          onChange={e=>setTeam(e.target.value.toUpperCase().trim())}/>
        <datalist id="ios-teams">{current.teams.map(t=><option value={t} key={t}/>)}</datalist>
      </div>
      <p>{current.teams.includes(team)?'已有覆盖此设备的有效安装包。':'绑定后需发布包含此设备的签名包。'}
        {current.team && current.team!==team?' 更换团队可能导致无法覆盖更新。':''}</p>
      <div className="inline-actions">
        <button className="button button-small" disabled={busy||!/^[A-Z0-9]{10}$/.test(team)} onClick={()=>save(team)}>确认绑定</button>
        {current.team && !current.revoked && <button className="mini-button danger" disabled={busy} onClick={()=>save(null)}>撤销授权</button>}
        <button className="mini-button" disabled={busy} onClick={()=>setSelected('')}>取消</button>
      </div>
    </section>}
    <section className="panel">
      <div className="toolbar"><h2>操作日志</h2>
        <button className="mini-button" disabled={busy} onClick={()=>load(query.trim())}>按邮箱查询</button>
        {filter && <button className="mini-button" disabled={busy} onClick={()=>load()}>全部日志</button>}
      </div>
      {filter && <p>正在查看 {filter}</p>}
      <div className="table-wrap"><table className="data-table"><thead><tr>
        <th>操作时间</th><th>账号 / 设备</th><th>操作 / 步骤</th><th>结果</th><th>详情</th><th>版本</th><th>追踪号</th>
      </tr></thead><tbody>{page.data.map(row=><tr key={row.id}>
        <td>{new Date(row.at).toLocaleString('zh-CN')}</td>
        <td>{row.email} {phones.find(p=>p.id===row.application)?.suffix}</td>
        <td>{label(row.operation)} · {label(row.step)}</td>
        <td className={row.result==='error'?'error-text':''}>{label(row.result)}</td>
        <td>{row.detail||'—'}</td><td>{row.version}</td><td title={row.trace}>{row.trace.slice(0,8)}</td>
      </tr>)}</tbody></table></div>
      {!page.data.length && <p>暂无操作记录</p>}
      {page.next && <button className="mini-button" disabled={busy} onClick={()=>load(filter,page.next!)}>加载更早记录</button>}
    </section>
  </>;
}
