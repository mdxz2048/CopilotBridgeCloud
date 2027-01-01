import {Attachments, ProjectFiles} from './files';
import {useEffect, useRef, useState, type RefObject} from 'react';
import {Bell, BellOff, BellRing, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Ellipsis, Folder, Monitor,
  Pin, PinOff, Plus, QrCode, RefreshCw, Search, Smartphone, SquarePen, Volume2, X, AudioLines, LayoutGrid, MessagesSquare} from 'lucide-react';
import Markdown from 'react-markdown';
import {AppearanceToggle} from '../../components/appearance';
import {loadActivity, recordActivity, saveActivity, type Activity} from './activity';
import {request, RemoteError} from './request';
import type {Conversation, Project, Terminal, Thread} from './workspace';
import {Composer, type Extras} from './mobile-composer';
import {InstallBanner, type RemotePushState, type RemotePwaState} from './pwa';
import s from './mobile.module.css';
export type {Extras} from './mobile-composer';

type Target = {terminal: Terminal; project: Project};
type Row = Target & {thread: Thread};
type Props = {
  terminals: Terminal[]; selected: Terminal; project?: Project; title: string; threadId: string | null;
  progress: number | null; cancel: () => void; conversation: Conversation | null; sending: boolean; draft: string; setDraft: (value: string) => void;
  activity: RefObject<Map<string,Activity> | null>;
  messageList: RefObject<HTMLDivElement | null>; followReplies: RefObject<boolean>;
  error: string; failure: (error: unknown) => void; send: (extras: Extras) => Promise<boolean | undefined>;
  stop: () => void; launch: (terminal: Terminal) => void; launching: boolean;
  pwa: RemotePwaState; push: RemotePushState; onScan: () => void; onOpenGuide: () => void;
  choose: (terminal: Terminal, project: Project, thread?: Thread) => void; back: () => void;
};
const key = ({terminal, project}: Target) => terminal.terminalId + ':' + project.id;
const groups = ['置顶', '今天', '过去 7 天', '过去 30 天', '更早'];
const pinKey = 'bridge.remote.pins';
function age(seconds?: number) {
  if (!seconds) return 4;
  const day = new Date(seconds * 1000);
  const today = new Date();
  const date = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = (date(today) - date(day)) / 86400000;
  return days <= 0 ? 1 : days <= 7 ? 2 : days <= 30 ? 3 : 4;
}

function useIndex(targets: Target[], paused: boolean, failure: Props['failure'], revision: number, activity: Props['activity']) {
  const [pages, setPages] = useState<Record<string, Thread[]>>({});
  const [failed, setFailed] = useState(false);
  const signature = JSON.stringify(targets.map(key));
  useEffect(() => {
    if (paused) return;
    const controller = new AbortController();
    const {signal} = controller;
    let timer: ReturnType<typeof setTimeout>;
    const ids = JSON.parse(signature) as string[];
    async function load() {
      if (document.hidden || !ids.length) return;
      let cursor = 0;
      let partial = false;
      async function worker() {
        while (!signal.aborted && cursor < ids.length) {
          const id = ids[cursor++];
          const [terminalId, projectId] = id.split(':');
          try {
            const {data} = await request<{data: Thread[]}>('/workspace/command?terminalId=' + terminalId,
              {kind: 'threads', projectId}, signal);
            if (signal.aborted) return;
            const records = activity.current ??= loadActivity();
            const threads = data.map(thread => ({...thread, ...(typeof thread.running === 'boolean'
              ? recordActivity(records, terminalId + thread.id, {running:thread.running, updatedAt:thread.updatedAt})
              : records.get(terminalId + thread.id))}));
            saveActivity(records);
            setPages(previous => ({...previous, [id]: threads}));
          } catch (error) {
            if (signal.aborted) return;
            if (error instanceof RemoteError && error.status === 401) failure(error);
            partial = true;
          }
        }
      }
      await Promise.all([worker(), worker(), worker()]);
      if (!signal.aborted) setFailed(partial);
    }
    async function tick() {
      await load();
      if (!signal.aborted) timer = setTimeout(tick, 15000);
    }
    void tick();
    return () => {controller.abort(); clearTimeout(timer);};
  }, [signature, paused, revision, failure, activity]);
  const rows = targets.flatMap(target => (pages[key(target)] ?? []).map(thread => ({...target, thread})));
  return {rows: rows.sort((a,b) => (b.thread.updatedAt ?? 0) - (a.thread.updatedAt ?? 0)), failed,
    loading: !failed && targets.some(target => !pages[key(target)])};
}

export function MobileWorkspace(p: Props) {
  const {selected, project, threadId, conversation, terminals} = p;
  const chat = !!project && threadId !== null;
  const [scope, setScope] = useState(selected.terminalId);
  const [popup, setPopup] = useState<'' | 'more' | 'projects' | 'computers' | 'filter'>('');
  const [filterKey, setFilterKey] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState(false);
  const [revision, setRevision] = useState(0);
  const [collapsed, setCollapsed] = useState<number[]>([]);
  const [pins, setPins] = useState<string[]>(() => {
    try {const list = JSON.parse(localStorage.getItem(pinKey) ?? '[]'); return Array.isArray(list) ? list : [];} catch {return [];}
  });
  const [copied, setCopied] = useState('');
  const [speaking, setSpeaking] = useState('');
  const [notice, setNotice] = useState('');
  const listPosition = useRef(0);
  const surface = useRef<HTMLElement>(null);
  const filter = terminals.find(t => t.terminalId === scope);
  const visible = filter ? [filter] : terminals;
  const available = visible.flatMap(terminal => terminal.online && terminal.ready
    ? terminal.projects.map(project => ({terminal, project})) : []);
  const active = available.find(target => key(target) === filterKey);
  const targets = active ? [active] : available;
  const {rows, failed, loading} = useIndex(targets, chat, p.failure, revision, p.activity);
  const pin = selected.terminalId + ':' + threadId;
  const name = (t: Terminal) => t.device + (terminals.some(o => o !== t && o.device === t.device) ? ' · ' + t.terminalId.slice(0, 5) : '');
  const grouped: Row[][] = groups.map(() => []);
  for (const row of rows) {
    if (!row.thread.title.toLowerCase().includes(query.trim().toLowerCase())) continue;
    grouped[pins.includes(row.terminal.terminalId + ':' + row.thread.id) ? 0 : age(row.thread.updatedAt)].push(row);
  }
  useEffect(() => {
    const view = window.visualViewport;
    function fit() {
      if (!surface.current || !view || view.scale !== 1) return;
      surface.current.style.height = view.height + 'px';
      surface.current.style.top = view.offsetTop + 'px';
      const list = p.messageList.current;
      if (list && p.followReplies.current) list.scrollTop = list.scrollHeight;
    }
    fit();
    view?.addEventListener('resize', fit);
    view?.addEventListener('scroll', fit);
    return () => {view?.removeEventListener('resize', fit); view?.removeEventListener('scroll', fit);};
  }, [p.messageList, p.followReplies]);
  useEffect(() => {
    setNotice(''); setSpeaking(''); setCopied(''); setPopup('');
    return () => window.speechSynthesis?.cancel();
  }, [threadId, selected.terminalId]);
  function speak(id: string, text: string) {
    window.speechSynthesis.cancel();
    if (speaking === id) {setSpeaking(''); return;}
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'zh-CN';
    utterance.onend = utterance.onerror = () => setSpeaking(prev => prev === id ? '' : prev);
    setSpeaking(id);
    window.speechSynthesis.speak(utterance);
  }
  function start() {
    if (targets.length === 1) p.choose(targets[0].terminal, targets[0].project);
    else setPopup('projects');
  }
  useEffect(() => {
    if (!chat) surface.current?.querySelector('[data-index]')?.scrollTo(0, listPosition.current);
  }, [chat]);
  function change(id: string) {
    setScope(id); setFilterKey(''); setPopup(''); setQuery(''); setCollapsed([]);
    surface.current?.querySelector('[data-index]')?.scrollTo(0, 0);
  }
  const last = conversation?.messages.findLast(message => message.role === 'assistant');
  return <main ref={surface} className={s.mobile}>
    <header className={s.top}>
      <button className={s.circle} disabled={p.sending} aria-label={chat ? '返回会话列表' : '选择电脑'}
        onClick={() => chat ? p.back() : setPopup('computers')}>{chat ? <ChevronLeft/> : <Monitor size={20}/>}</button>
      {chat ? <div className={s.title}><strong>{p.title || (threadId ? '会话详情' : '新建会话')}</strong>
        <small>{selected.device} · {project.name}</small></div> : <strong className={s.center}>Codex</strong>}
      {chat && <ProjectFiles key={project.id} terminal={selected} project={project}/>}
      <div className={s.circle}>
        {chat && last && window.speechSynthesis && <button aria-label="朗读最新回复" onClick={() => speak(last.id,last.text)}><AudioLines size={20}/></button>}
        <button aria-label="更多" onClick={() => setPopup('more')}><Ellipsis/></button>
      </div>
    </header>
    {!chat ? <>
      <nav className={s.tabs} aria-label="切换终端">
        <button aria-pressed={!filter} onClick={() => change('')}>全部</button>
        {terminals.map(t => <button key={t.terminalId} aria-pressed={filter === t} onClick={e => {
          change(t.terminalId); e.currentTarget.scrollIntoView({inline:'center', block:'nearest'});
        }}><i data-ready={t.online && t.ready}/><Monitor size={16}/>{name(t)}{!t.online ? ' · 离线' : !t.ready ? ' · 未就绪' : ''}</button>)}
      </nav>
      {active && <button className={s.activeProject} onClick={() => setFilterKey('')}><Folder size={16}/>{active.project.name}<X size={16}/></button>}
      <InstallBanner pwa={p.pwa} onOpenGuide={p.onOpenGuide} />
      {search && <div className={s.search}><Search size={18}/><input autoFocus aria-label="搜索会话" placeholder="搜索会话" value={query} onChange={e => setQuery(e.target.value)}/>
        <button aria-label="关闭搜索" onClick={() => {setQuery('');setSearch(false);}}><X size={18}/></button></div>}
      <section data-index onScroll={event => {listPosition.current = event.currentTarget.scrollTop;}} className={s.index} aria-label="会话列表">
        {p.error && <p role="alert">{p.error}</p>}
        {!targets.length && <div className={s.hint}>{filter && !filter.online ? '电脑当前离线' : visible.some(t => t.ready)
          ? '在电脑的「远程连接」中勾选要开放的项目。' : '等待电脑连接 ChatGPT'}
          {filter?.online && !filter.ready && filter.launch && <button disabled={p.launching || filter.launch === 'starting'}
            onClick={() => p.launch(filter)}>启动 ChatGPT</button>}</div>}
        {groups.map((group, i) => grouped[i].length > 0 && <section key={group}>
          <button className={s.group} aria-expanded={!collapsed.includes(i)} onClick={() =>
            setCollapsed(prev => prev.includes(i) ? prev.filter(x => x !== i) : [...prev,i])}>
            {group}{collapsed.includes(i) ? <ChevronRight/> : <ChevronDown/>}</button>
          {!collapsed.includes(i) && grouped[i].map(({thread,terminal,project}) =>
            <button key={key({terminal,project}) + thread.id} className={s.row} onClick={() => p.choose(terminal,project,thread)}>
              <span>{thread.title || '新会话'}{!filter && <small>{name(terminal)} · {project.name}</small>}</span>
              {thread.running ? <i data-ready="true" aria-label="进行中"/> : thread.unread && <i className={s.unread} aria-label="待读"/>}
            </button>)}
        </section>)}
        {loading && <p className={s.hint}>正在读取会话…</p>}
        {failed && <button className={s.hint} onClick={() => setRevision(v => v+1)}>部分会话未能加载，点此重试</button>}
        {targets.length > 0 && !failed && !loading && !grouped.some(list => list.length) &&
          <p className={s.hint}>{query ? '没有匹配的会话' : '还没有会话，向 Codex 提问吧'}</p>}
      </section>
      <footer className={s.dock}>
        <button className={s.ask} disabled={!targets.length} onClick={start}><Plus/><span>向 Codex 提问</span><SquarePen size={19}/></button>
        <nav><button aria-label="搜索" onClick={() => setSearch(true)}><Search/></button>
          <button aria-label="按项目筛选" disabled={!available.length} onClick={() => setPopup('filter')}><Folder/></button>
          <button aria-label="全部会话" aria-current="page" onClick={() => change('')}><LayoutGrid/></button></nav>
      </footer>
    </> : <>
      <section className={s.messages} aria-label="会话" ref={p.messageList} onScroll={e => {
        const list = e.currentTarget;
        p.followReplies.current = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
      }}>
        {!threadId && <div className={s.empty}><MessagesSquare/><strong>想在这个项目里做什么？</strong><small>{project.name}</small></div>}
        {threadId && !conversation && <p className={s.hint}>正在读取消息…</p>}
        {conversation?.messages.map(line => line.role === 'user' ? <div key={line.id} className={s.bubble}>{line.text.replace(/\n\n\[[^\n]+\]\(Bridge Files\/upload-.+\)$/, "")}<Attachments target={{terminal:selected,project}} line={line}/></div> :
          <article key={line.id}><Markdown skipHtml disallowedElements={['img']} components={{a: ({children, href}) =>
            href?.startsWith('https://') ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>}}>{line.text}</Markdown>
            <Attachments target={{terminal:selected,project}} line={line}/>
            <div className={s.actions}><button aria-label="复制回复" onClick={async () => {
              try {await navigator.clipboard.writeText(line.text); setCopied(line.id);} catch {setNotice('请长按回复选择并复制文字。');}
            }}>{copied === line.id ? <Check/> : <Copy/>}</button>
            {window.speechSynthesis && <button aria-label="朗读回复" aria-pressed={speaking === line.id} onClick={() => speak(line.id,line.text)}><Volume2/></button>}
            {last?.id === line.id && conversation.updatedAt && <small>{new Date(conversation.updatedAt * 1000).toLocaleString('zh-CN',
              {month:'long', day:'numeric', hour:'2-digit', minute:'2-digit'})}</small>}</div></article>)}
        {conversation?.running && <small role="status">正在处理…</small>}
        {conversation?.status && <small>{conversation.status}</small>}
      </section>
      <Composer progress={p.progress} cancel={p.cancel} key={key({terminal:selected,project})+threadId} terminal={selected} project={project}
        sending={p.sending} running={!!conversation?.running} draft={p.draft} setDraft={p.setDraft}
        send={p.send} stop={p.stop} error={p.error || notice}/>
    </>}
    {popup && <div className={s.overlay} onClick={() => setPopup('')}>
      <section className={s.sheet} role="dialog" aria-label="工作区选项" onClick={e => e.stopPropagation()}>
        {popup === 'more' ? <>
          {chat && threadId && <button onClick={() => {
            const next = pins.includes(pin) ? pins.filter(id => id !== pin) : [...pins,pin].slice(-300);
            setPins(next); try {localStorage.setItem(pinKey, JSON.stringify(next));} catch {} setPopup('');
          }}>{pins.includes(pin) ? <PinOff/> : <Pin/>}{pins.includes(pin) ? '取消置顶' : '置顶会话'}</button>}
          {!chat && <button onClick={() => {setRevision(v=>v+1);setPopup('');}}><RefreshCw/>刷新会话</button>}
          <button onClick={() => {setPopup(''); p.onScan();}}><QrCode/>扫码添加电脑</button>
          {p.push.available && <button disabled={p.push.busy} onClick={async () => {
            if ((await p.push.toggle()) === 'need-install') {
              setPopup('');
              p.onOpenGuide();
            }
          }}>
            {p.push.subscribed ? <BellOff/> : <Bell/>}
            <span>{p.push.subscribed ? '关闭任务完成通知' : '开启任务完成通知'}
              <small>{p.push.subscribed ? '已开启 · 后台与锁屏可提醒' : p.push.needsHomeScreen ? '添加到主屏幕后可开启' : '任务完成时推送到手机'}</small>
            </span>
          </button>}
          {p.push.available && p.push.subscribed && <button disabled={p.push.busy} onClick={() => void p.push.sendTest()}>
            <BellRing/>发送测试通知
          </button>}
          {p.push.message && <small role="status">{p.push.message}</small>}
          {p.pwa.showInstallEntry && <button onClick={async () => {
            setPopup('');
            if ((await p.pwa.triggerInstall()) === 'guide') p.onOpenGuide();
          }}><Smartphone/>添加到主屏幕</button>}
          <div className={s.theme}><AppearanceToggle/>切换外观</div>
        </> : popup === 'computers' ? <>
          <strong>选择远程电脑</strong>
          {terminals.map(t => <button key={t.terminalId} onClick={() => change(t.terminalId)}><Monitor/>
            <span>{name(t)}<small>{!t.online ? '离线' : t.ready ? '在线' : '未就绪'} · 授权至 {new Date(t.expiresAt).toLocaleDateString('zh-CN')}</small></span>
            {filter === t && <Check/>}</button>)}
        </> : <>
          <strong>{popup === 'filter' ? '按项目筛选' : '选择新会话的项目'}</strong>
          {popup === 'filter' && <button onClick={() => {setFilterKey('');setPopup('');}}>全部项目</button>}
          {available.map(target => <button key={key(target)} onClick={() => {
            if (popup === 'filter') {setFilterKey(key(target)); setPopup('');}
            else p.choose(target.terminal,target.project);
          }}>
            <Folder/><span>{target.project.name}<small>{name(target.terminal)}</small></span></button>)}
        </>}
        <button onClick={() => setPopup('')}>取消</button>
      </section>
    </div>}
  </main>;
}
