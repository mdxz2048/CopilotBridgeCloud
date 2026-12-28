'use client';
import {useEffect,useState} from 'react';
import {ChevronDown,Monitor,RefreshCw} from 'lucide-react';
import {api} from '../lib/api';
import styles from './admin-users.module.css';

type Entry = {
  id:string; createdAt:string; source:string; deviceName:string; deviceId:string|null;
  platform:string; osVersion:string; appVersion:string; ipAddress:string|null;
  previousBilling:{points:number;startedAt:string|null;endedAt:string}|null;
};
type Page={data:Entry[];total:number};
const sources:Record<string,string>={APP_LOGIN:'登录',APP_START:'启动',APP_RECONNECT:'恢复上线'};
const stamp=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const date=(value:string)=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});

export function AdminTerminalEvents({userId}:{userId:string}) {
  const [page,setPage]=useState(1);
  const [revision,refresh]=useState(0);
  const [events,setEvents]=useState<Page|null>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    setFailed(false);
    setEvents(null);
    void api<Page>(`/api/v1/admin/online-events?terminalUserId=${userId}&page=${page}&pageSize=3`,{signal:controller.signal})
      .then(rows=>{if(!controller.signal.aborted)setEvents(rows);})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[userId,page,revision]);
  return <section className={styles.recent} aria-label="最近终端上线">
    <header><h3>最近终端上线</h3><span>北京时间</span>
      <button type="button" className="mini-button" aria-label="刷新终端上线记录" onClick={()=>{setPage(1);refresh(n=>n+1);}}><RefreshCw size={14}/></button>
    </header>
    {failed?<p role="alert">上线记录暂时无法加载，请刷新重试。</p>:!events?<p role="status">正在读取上线记录…</p>:<>
      {!events.data.length&&<p>暂无终端上线记录</p>}
      {events.data.map(row=><details key={row.id} className={styles.event}>
        <summary>
          <Monitor size={16} aria-hidden/>
          <strong title={row.deviceName}>{row.deviceName}</strong>
          <span className={styles.eventType}>{sources[row.source]??'上线'}</span>
          <span>{row.appVersion?'v'+row.appVersion:'版本未知'}</span>
          <time dateTime={row.createdAt} title={date(row.createdAt)}>{stamp.format(new Date(row.createdAt))}</time>
          <ChevronDown size={14} aria-hidden/>
        </summary>
        <dl>
          <div><dt>上线时间</dt><dd>{date(row.createdAt)}</dd></div>
          <div><dt>系统</dt><dd>{[row.platform,row.osVersion].filter(Boolean).join(' ')||'—'}</dd></div>
          <div><dt>连接 IP</dt><dd>{row.ipAddress||'未记录'}</dd></div>
          <div><dt>设备号</dt><dd>{row.deviceId||'未记录'}</dd></div>
          {row.previousBilling&&<div><dt>上一段消耗</dt><dd>¥{(row.previousBilling.points/10000).toFixed(4)}</dd></div>}
        </dl>
      </details>)}
      {(page>1||events.total>3)&&<footer><span>共 {events.total} 条</span>
        <button className="mini-button" disabled={page===1} onClick={()=>setPage(page-1)}>上一页</button>
        <span>{page} / {Math.max(1,Math.ceil(events.total/3))}</span>
        <button className="mini-button" disabled={page*3>=events.total} onClick={()=>setPage(page+1)}>下一页</button>
      </footer>}
    </>}
  </section>;
}
