'use client';

import {ArrowLeft, ArrowUp, Bell, BellOff, Camera, ChevronRight, Folder, MessageSquare, Monitor, Plus, QrCode, Smartphone, Square} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {AppearanceToggle} from '../../components/appearance';
import {loadActivity, recordActivity, saveActivity, type Activity} from './activity';
import {request, RemoteError} from './request';
import {MobileWorkspace, type Extras} from './mobile';
import {Attachments, ProjectFiles, formats, upload} from './files';
import {InstallGuideModal, PairScannerModal, PushPromptModal, useRemotePush, useRemotePwa} from './pwa';
import styles from './workspace.module.css';

export type Project = {id: string; name: string};
export type Terminal = {terminalId: string; files?:boolean; composer?: boolean; device: string; online: boolean; ready: boolean; expiresAt: string; projects: Project[];
  launch?: 'available' | 'starting' | 'failed' | null};
type Workspace = Terminal & {terminals?: Terminal[]};
export type Thread = {id: string; title: string; updatedAt?: number; running?: boolean; unread?: boolean};
export type Conversation = {messages: {id: string; role: 'user' | 'assistant'; text: string; files?:string[]; image?:string}[]; running: boolean;
  updatedAt?: number; status?: string};
type Pair = {state: string; comparison?: string; expiresAt?: string};
function Spinner({label}: {label: string}) {
  return <span className={styles.spinner} role="img" aria-label={label} title={label} />;
}

export function RemoteWorkspace() {
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const query = matchMedia('(max-width: 850px)');
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [selected, setSelected] = useState('');
  const terminals = workspace?.terminals ?? (workspace ? [workspace] : []);
  const currentTerminal = terminals.find(item => item.terminalId === selected) ?? terminals[0];
  const terminalId = currentTerminal?.terminalId;
  const commandPath = '/workspace/command' + (terminalId ? '?terminalId=' + terminalId : '');
  const [gate, setGate] = useState('loading');
  const [pair, setPair] = useState<Pair | null>(null);
  const pwa = useRemotePwa();
  const sessionSignature = terminals.map(item => item.terminalId).join(',');
  const push = useRemotePush(pwa, Boolean(currentTerminal), sessionSignature);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [mobileTitle, setMobileTitle] = useState('');
  const [threadId, setThreadId] = useState<string | null>(null);
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [draft, setDraft] = useState('');
  const [file,setFile] = useState<File>();
  const [progress,setProgress] = useState<number | null>(null);
  const transfer = useRef<AbortController | null>(null);
  useEffect(() => {
    setFile(undefined);
    return () => transfer.current?.abort();
  }, [threadId,projectId,terminalId]);
  const [sending, setSending] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const initial = useRef<Promise<void> | null>(null);
  const messageList = useRef<HTMLDivElement>(null);
  const followReplies = useRef(true);
  const activity = useRef<Map<string, Activity> | null>(null);
  const [projectTerminal, setProjectTerminal] = useState('');
  const project = projectTerminal === terminalId ? currentTerminal?.projects.find(item => item.id === projectId) : undefined;
  const activeProjectId = project?.id;
  const inThread = threadId !== null && Boolean(project);
  const ready = Boolean(currentTerminal?.online && currentTerminal.ready);

  useEffect(() => {
    const list = messageList.current;
    if (list && followReplies.current) list.scrollTop = list.scrollHeight;
  }, [conversation, threadId]);

  const failure = useCallback((err: unknown, workspaceRequest = false) => {
    if (err instanceof RemoteError && err.status === 401) {
      setWorkspace(null);
      setConversation(null);
      setThreads(null);
      setThreadId(null);
      setDraft('');
      setGate(current => current === 'open' ? 'expired' : 'scan');
      return;
    }
    if (workspaceRequest) setWorkspace(current => current ? {...current, online: false, ready: false,
      terminals: current.terminals?.map(item => ({...item, online: false, ready: false}))} : current);
    setError(err instanceof Error ? err.message : '连接失败。');
  }, []);

  const open = useCallback(async (signal?: AbortSignal) => {
    const current = await request<Workspace>('/workspace', undefined, signal);
    if (signal?.aborted) return;
    setSelected(previous => current.terminals?.some(item => item.terminalId === previous)
      ? previous : current.terminalId);
    setWorkspace(current);
    setGate('open');
  }, []);

  const claimCode = useCallback(async (code: string) => {
    setScannerOpen(false);
    setError('');
    try {
      const status = {...await request<Pair>('/pair/claim', {code}), state: 'WAITING'};
      setPair(status);
      setGate('waiting');
    } catch (err) {
      failure(err);
    }
  }, [failure]);

  useEffect(() => {
    initial.current ??= (async () => {
      const code = new URLSearchParams(location.hash.slice(1)).get('pair');
      if (location.hash) history.replaceState(null, '', location.pathname);
      try {
        const status = code
          ? {...await request<Pair>('/pair/claim', {code}), state: 'WAITING'}
          : await request<Pair>('/pair/status', {});
        if (status.state === 'WAITING') {
          setPair(status);
          setGate('waiting');
          return;
        }
        await open();
      } catch (err) {
        setGate('scan');
        failure(err);
      }
    })();
  }, [open, failure]);

  const hasWorkspace = Boolean(workspace);
  useEffect(() => {
    if (gate !== 'waiting' && gate !== 'open') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (gate === 'waiting') {
          const status = await request<Pair>('/pair/status', {}, controller.signal);
          setPair(status);
          if (status.state === 'CONNECTED') await open(controller.signal);
          else if (status.state !== 'WAITING') {
            if (hasWorkspace) {
              setGate('open');
              setError(status.state === 'DENIED' ? '电脑拒绝了本次连接。' : '配对已过期，请重新扫码。');
            } else {
              setGate(status.state === 'DENIED' ? 'denied' : 'scan');
            }
          }
        } else await open(controller.signal);
      } catch (err) {
        if (!controller.signal.aborted) failure(err, gate === 'open');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, gate === 'waiting' ? 2200 : 5000);
      }
    }
    timer = setTimeout(poll, gate === 'waiting' ? 1000 : 5000);
    return () => {controller.abort(); clearTimeout(timer);};
  }, [gate, hasWorkspace, open, failure]);

  useEffect(() => {
    if (mobile || !activeProjectId || !ready) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refreshThreads() {
      try {
        const response = await request<{data: Thread[]}>(commandPath, {kind: 'threads', projectId: activeProjectId}, controller.signal);
        if (controller.signal.aborted) return;
        const records = activity.current ??= loadActivity();
        setThreads(response.data.map(thread => ({...thread, ...(typeof thread.running === 'boolean'
          ? recordActivity(records, terminalId + thread.id, {running: thread.running, updatedAt: thread.updatedAt})
          : records.get(terminalId + thread.id))})));
        saveActivity(records);
      } catch (err) {
        if (!controller.signal.aborted) failure(err);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refreshThreads, 6000);
      }
    }
    void refreshThreads();
    return () => {controller.abort(); clearTimeout(timer);};
  }, [mobile, activeProjectId, ready, revision, failure, commandPath, terminalId]);

  useEffect(() => {
    if (!activeProjectId || !threadId || !ready) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      let delay = 6000;
      try {
        const response = await request<{data: Conversation}>(commandPath,
          {kind: 'read', projectId: activeProjectId, threadId}, controller.signal);
        if (controller.signal.aborted) return;
        setConversation(response.data);
        const records = activity.current ??= loadActivity();
        const {running, updatedAt} = response.data;
        const state = recordActivity(records, terminalId + threadId!, {running, updatedAt}, document.visibilityState === 'visible');
        saveActivity(records);
        setThreads(current => current?.map(thread => thread.id === threadId ? {...thread, ...state} : thread) ?? null);
        if (response.data.running) delay = 900;
      } catch (err) {
        if (!controller.signal.aborted) failure(err);
      }
      if (!controller.signal.aborted) timer = setTimeout(read, delay);
    }
    void read();
    return () => {controller.abort(); clearTimeout(timer);};
  }, [activeProjectId, threadId, ready, revision, failure, commandPath, terminalId]);

  useEffect(() => {
    if (projectTerminal === terminalId && activeProjectId) return;
    setProjectId('');
    setThreadId(null);
    setThreads(null);
    setConversation(null);
    setDraft('');
    setLaunchError('');
    setError('');
  }, [terminalId, projectTerminal, activeProjectId]);

  function selectProject(id: string) {
    setProjectTerminal(terminalId);
    setProjectId(id);
    setThreads(null);
    selectThread(null);
  }

  function selectThread(id: string | null) {
    followReplies.current = true;
    setThreadId(id);
    setConversation(null);
    setDraft('');
    setError('');
  }

  async function sendMessage(extras: Extras = {}) {
    const selectedFile = extras.file ?? file;
    if (!project || !ready || (!draft.trim() && !selectedFile) || sending || conversation?.running) return;
    const text = draft.trim() || '请查看附件 ' + selectedFile?.name;
    const controller = new AbortController();
    transfer.current = controller;
    setSending(true);
    setError('');
    try {
      let attachment: string | undefined;
      if (selectedFile) {
        setProgress(0);
        attachment = await upload({terminal:currentTerminal,project},selectedFile,setProgress,controller.signal);
        setProgress(null);
      }
      if (controller.signal.aborted) return;
      const {data} = await request<{data: Thread}>(commandPath, {
        kind: 'send', model: extras.model, effort: extras.effort, image: extras.image, attachment, projectId: project.id, threadId: threadId || undefined, text,
      });
      followReplies.current = true;
      if (!threadId) setMobileTitle(data.title || text);
      setFile(undefined);
      setDraft('');
      setThreadId(data.id);
      setConversation(current => ({messages: [...(current?.messages ?? []),
        {id: 'pending-' + Date.now(), role: 'user', text, files:attachment ? [attachment] : []}], running: true}));
      setRevision(value => value + 1);
      return true;
    } catch (err) {
      if (!controller.signal.aborted) failure(err);
    } finally {
      transfer.current = null;
      setProgress(null);
      setSending(false);
    }
  }

  async function stop() {
    if (!project || !threadId || !conversation?.running || sending) return;
    setSending(true);
    try {
      await request(commandPath, {kind: 'stop', projectId: project.id, threadId});
      setRevision(value => value + 1);
    } catch (err) {
      failure(err);
    } finally {
      setSending(false);
    }
  }

  async function launchChatGpt(target = currentTerminal) {
    if (!target?.online || target.ready || !target.launch || target.launch === 'starting' || launching) return;
    setLaunching(true);
    setLaunchError('');
    try {
      await request('/workspace/command?terminalId=' + target.terminalId, {kind: 'launch'});
      await open();
    } catch (err) {
      if (err instanceof RemoteError && err.status === 401) failure(err);
      else setLaunchError(err instanceof Error ? err.message : '启动请求失败，请重试。');
    } finally {
      setLaunching(false);
    }
  }

  const overlays = <>
    {scannerOpen && <PairScannerModal onCode={code => void claimCode(code)} onClose={() => setScannerOpen(false)} />}
    {guideOpen && <InstallGuideModal pwa={pwa} onClose={() => setGuideOpen(false)} />}
    {!scannerOpen && !guideOpen && <PushPromptModal push={push} />}
  </>;

  if (mobile && currentTerminal && gate !== 'waiting') return <>
    <MobileWorkspace
      terminals={terminals} selected={currentTerminal} project={project} title={mobileTitle || threads?.find(t => t.id === threadId)?.title || ''}
      threadId={threadId} conversation={conversation} sending={sending} draft={draft} setDraft={setDraft}
      activity={activity} messageList={messageList} followReplies={followReplies} error={error || launchError} failure={failure}
      progress={progress} cancel={() => transfer.current?.abort()} send={sendMessage} stop={stop} launch={launchChatGpt} launching={launching}
      pwa={pwa} push={push} onScan={() => setScannerOpen(true)} onOpenGuide={() => setGuideOpen(true)}
      choose={(terminal, target, thread) => {
        setSelected(terminal.terminalId);
        setProjectTerminal(terminal.terminalId);
        setProjectId(target.id);
        setThreads(null);
        setMobileTitle(thread?.title ?? '');
        selectThread(thread?.id ?? '');
      }} back={() => selectProject('')} />
    {overlays}
  </>;

  return <main className={styles.surface}>
    <header className={styles.header}>
      <span className={styles.mark}><Monitor size={18} /></span>
      <strong>Bridge 远程工作区</strong>
      <div className={styles.appearance}>
        {currentTerminal && push.available && <button type="button" className={styles.pushBtn} disabled={push.busy}
          title={push.subscribed ? '关闭任务完成通知' : '开启任务完成通知'}
          aria-label={push.subscribed ? '关闭任务完成通知' : '开启任务完成通知'}
          onClick={async () => {if ((await push.toggle()) === 'need-install') setGuideOpen(true);}}>
          {push.subscribed ? <BellOff size={16}/> : <Bell size={16}/>}
        </button>}
        <AppearanceToggle />
      </div>
      {currentTerminal && <span className={styles.device}>
        <i data-online={ready} aria-hidden="true" /><select aria-label="切换终端" className={styles.deviceName} value={terminalId} disabled={sending || launching}
          onChange={event => {selectProject(''); setSelected(event.target.value);}}>
          {terminals.map(item => <option key={item.terminalId} value={item.terminalId}>
            {item.device}{terminals.filter(other => other.device === item.device).length > 1 ? ' · ' + item.terminalId.slice(0, 6) : ''}
            {item.online ? item.ready ? '' : ' · 未就绪' : ' · 离线'}
          </option>)}
        </select>
        {ready && <span className={styles.deviceStatus}>在线</span>}
      </span>}
    </header>
    {currentTerminal?.online && !ready && currentTerminal.launch && <div className={styles.launchBar}>
      <button type="button" onClick={() => void launchChatGpt()} disabled={launching || currentTerminal.launch === 'starting'}>
        {launching || currentTerminal.launch === 'starting' ? '正在启动 ChatGPT…' : '远程启动 ChatGPT 客户端'}
      </button>
      {launchError && <span role="alert" className={styles.error}>{launchError}</span>}
      {!launchError && currentTerminal.launch === 'failed' && <span role="status">ChatGPT 尚未连接，请重试或查看电脑。</span>}
    </div>}
    {!currentTerminal || gate === 'waiting' ? <div className={styles.gate}>
      <span className={styles.gateIcon}><QrCode size={30} /></span>
      <h1>{gate === 'waiting' ? '回到电脑确认连接' : gate === 'loading' ? '正在检查授权' : '连接你的电脑'}</h1>
      {gate === 'waiting' ? <>
        <p>核对 Copilot Bridge 弹窗中的配对码，然后允许此设备。</p>
        <output className={styles.code}>{pair?.comparison}</output>
        {currentTerminal && <div className={styles.gateActions}>
          <button type="button" className={styles.gateSecondary} onClick={() => setGate('open')}>返回工作区</button>
        </div>}
      </> : gate !== 'loading' && <>
        <p>
          {gate === 'expired' ? '授权已到期或被撤销。' : gate === 'denied' ? '电脑拒绝了本次连接。' : ''}
          {pwa.standalone
            ? '在电脑版 Copilot Bridge 打开「远程连接」，点击下方按钮扫电脑二维码即可连接。'
            : '在电脑版 Copilot Bridge 打开「远程连接」，用手机相机扫码，或点下方按钮直接扫码。'}
        </p>
        <div className={styles.gateActions}>
          <button type="button" className={styles.gatePrimary} onClick={() => setScannerOpen(true)}>
            <Camera size={17} />扫电脑二维码
          </button>
          {pwa.showInstallEntry && <button type="button" className={styles.gateSecondary} onClick={async () => {
            if ((await pwa.triggerInstall()) === 'guide') setGuideOpen(true);
          }}>
            <Smartphone size={17} />添加到主屏幕
          </button>}
        </div>
      </>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </div> : <div className={styles.layout} data-stage={inThread ? 'thread' : project ? 'project' : 'projects'}>
      <aside className={styles.sidebar} aria-label="项目">
        <h2>项目</h2>
        {currentTerminal.projects.map(item => <button key={item.id} className={styles.project}
          type="button" aria-current={item.id === projectId} disabled={sending} onClick={() => selectProject(item.id)}>
          <Folder size={18} /><span>{item.name}</span><ChevronRight size={16} />
        </button>)}
        {!currentTerminal.projects.length && <p className={styles.muted}>
          {ready ? '在电脑的「远程连接」中勾选要开放的项目。' : currentTerminal.online ? '电脑上的 ChatGPT 尚未连接。' : '电脑当前离线。'}
        </p>}
        <footer>用同一浏览器扫码添加其他电脑。<br />授权到期 {new Date(currentTerminal.expiresAt).toLocaleDateString('zh-CN')}</footer>
      </aside>
      <section className={styles.list} aria-label="会话列表">
        {project ? <>
          <button className={styles.mobileBack} disabled={sending} onClick={() => selectProject('')}><ArrowLeft size={18} />项目</button>
          <div className={styles.listHeading}><h1>{project.name}</h1>
            <button className={styles.new} disabled={!ready || sending} onClick={() => selectThread('')}><Plus size={17} />新建会话</button>
          </div>
          {!ready && <p className={styles.muted}>电脑上的 Codex 尚未就绪。</p>}
          {ready && !threads && <p className={styles.muted}>正在读取会话…</p>}
          {ready && threads?.length === 0 && <p className={styles.muted}>此项目还没有会话。</p>}
          {threads?.map(thread => <button type="button" key={thread.id} className={styles.threadItem}
            aria-current={thread.id === threadId} onClick={() => selectThread(thread.id)} disabled={!ready || sending}>
            <MessageSquare size={16} /><span className={styles.threadTitle}>{thread.title}</span>
            {thread.running ? <Spinner label="进行中" /> : thread.unread
              ? <i className={styles.unread} role="img" aria-label="待读" title="待读" /> : <ChevronRight size={15} />}
          </button>)}
        </> : <p className={styles.muted}>选择项目以查看会话。</p>}
        {!inThread && error && <p className={styles.error} role="alert">{error}</p>}
      </section>
      {inThread && project && <section className={styles.chat} aria-label="会话">
        <div className={styles.chatHeading}>
          <button className={styles.mobileBack} disabled={sending} onClick={() => selectThread(null)}><ArrowLeft size={18} />会话</button>
          <h2>{threads?.find(item => item.id === threadId)?.title ?? (threadId ? '会话详情' : '新建会话')}</h2>
          <p>{project?.name}</p>
          <ProjectFiles key={project.id} terminal={currentTerminal} project={project}/>
        </div>
        <div className={styles.messages} ref={messageList} onScroll={event => {
          const list = event.currentTarget;
          followReplies.current = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
        }}>
          {!threadId && <p className={styles.empty}>想在这个项目里做什么？</p>}
          {threadId && !conversation && <p className={styles.muted}>{ready ? '正在读取消息…' : '电脑上的 Codex 尚未就绪。'}</p>}
          {conversation?.messages.map(line => <div key={line.id} className={styles.message} data-role={line.role}>{line.text}<Attachments line={line} target={{terminal:currentTerminal,project}}/></div>)}
          {conversation?.running && <div className={styles.running} role="status"><Spinner label="正在运行" /></div>}
          {conversation?.status && <p className={styles.muted} role="status">{conversation.status}</p>}
        </div>
        <form className={styles.composer} onSubmit={event => {event.preventDefault(); void sendMessage();}}>
          {error && <p className={styles.error} role="alert">{error}</p>}
          {currentTerminal.files && <div>
            <input key={project.id+threadId+(file ? "selected":"empty")} aria-label="添加文件" type="file" disabled={sending} accept={formats}
              onChange={event => setFile(event.target.files?.[0])}/>
            {file && <button type="button" disabled={sending} onClick={() => setFile(undefined)}>{file.name} · 移除附件</button>}
            {progress !== null && <button type="button" onClick={() => transfer.current?.abort()}>上传 {progress}% · 取消</button>}
          </div>}
          <div className={styles.inputRow}>
            <textarea aria-label="消息" placeholder={ready ? '给 Codex 发送消息' : '等待电脑连接'} rows={2}
              value={draft} maxLength={16000} onChange={event => setDraft(event.target.value)} disabled={!ready || sending} />
            {conversation?.running
              ? <button type="button" aria-label="停止生成" onClick={() => void stop()} disabled={!ready || sending}><Square size={15} fill="currentColor" /></button>
              : <button aria-label="发送消息" disabled={!ready || sending || (!draft.trim() && !file)}><ArrowUp size={20} /></button>}
          </div>
        </form>
      </section>}
    </div>}
    {overlays}
  </main>;
}
