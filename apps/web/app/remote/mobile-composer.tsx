import {formats} from './files';
import {useEffect, useRef, useState} from 'react';
import {ArrowUp, Camera, Check, ChevronRight, Image as Photo, Paperclip, Mic, Plus, SlidersHorizontal, Square, X} from 'lucide-react';
import type {Project, Terminal} from './workspace';
import {request} from './request';
import s from './mobile.module.css';

type Dictation = {
  lang: string; start(): void; abort(): void; stop(): void;
  onresult: (event: {results: SpeechRecognitionResultList}) => void;
  onerror: () => void; onend: () => void;
};
type VoiceWindow = Window & {SpeechRecognition?: new () => Dictation; webkitSpeechRecognition?: new () => Dictation};

export type Extras = {file?:File; model?: string; effort?: string; image?: string};
type Model = {model: string; name: string; efforts: string[]; defaultEffort: string};
type Props = {progress:number | null; cancel:() => void; terminal: Terminal; project: Project; sending: boolean; running: boolean;
  draft: string; setDraft: (value: string) => void; send: (extras: Extras) => Promise<boolean | undefined>;
  stop: () => void; error: string};
const labels: Record<string,string> = {none:'关闭', minimal:'最低', low:'低', medium:'中', high:'高', xhigh:'超高', max:'最高'};

async function photo(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('无法处理图片');
    for (const size of [1536, 1024, 768, 512]) {
      const scale = Math.min(1, size / Math.max(bitmap.width,bitmap.height));
      canvas.width = Math.max(1,Math.round(bitmap.width * scale));
      canvas.height = Math.max(1,Math.round(bitmap.height * scale));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const url = canvas.toDataURL('image/jpeg',0.82);
      if (url.length <= 480000) return url;
    }
    throw Error('图片过大');
  } finally {bitmap.close();}
}

export function Composer(p: Props) {
  const {terminal,project,sending,running,draft} = p;
  const [popup, setPopup] = useState<'' | 'add' | 'models' | 'effort'>('');
  const [models, setModels] = useState<Model[] | null>(null);
  const [modelRev, setModelRev] = useState(0);
  const [chosen, setChosen] = useState<Model>();
  const [effort, setEffort] = useState('');
  const [attachment,setAttachment] = useState<File>();
  const picker = useRef<HTMLInputElement>(null);
  const [image, setImage] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [focused, setFocused] = useState(false);
  const speech = useRef<Dictation | null>(null);
  const [listening, setListening] = useState(false);
  const voice = window as VoiceWindow;
  const Recognition = voice.SpeechRecognition ?? voice.webkitSpeechRecognition;
  useEffect(() => () => {
    const current = speech.current;
    speech.current = null;
    current?.abort();
  }, []);
  function dictate() {
    if (speech.current) {speech.current.stop(); return;}
    if (!Recognition) return;
    setIssue('');
    const current = new Recognition();
    current.lang = 'zh-CN';
    current.onresult = event => {
      if (speech.current === current) p.setDraft(event.results[0][0].transcript.slice(0,16000));
    };
    current.onerror = () => {if (speech.current === current) setIssue('未能识别语音，请检查麦克风权限或改用键盘。');};
    current.onend = () => {if (speech.current === current) {speech.current = null; setListening(false);}};
    speech.current = current;
    try {current.start(); setListening(true);} catch {current.onerror(); current.onend();}
  }
  const camera = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const expanded = focused || !!draft || !!popup || !!image || !!attachment || !!chosen || running;
  const steps = chosen?.efforts ?? [];
  const progress = Math.max(0, steps.indexOf(effort)) / Math.max(1, steps.length - 1);
  const disabled = sending || listening || busy || !terminal.ready || !terminal.online;
  useEffect(() => {
    if (!terminal.composer || !terminal.ready) return;
    const controller = new AbortController();
    request<{data: Model[]}>('/workspace/command?terminalId=' + terminal.terminalId,
      {kind:'models',projectId:project.id},controller.signal)
      .then(({data}) => {if (!controller.signal.aborted) setModels(Array.isArray(data) ? data : []);})
      .catch(() => {if (!controller.signal.aborted) setModels([]);});
    return () => controller.abort();
  },[terminal.composer, terminal.ready, terminal.terminalId, project.id, modelRev]);

  function openPopup(next: 'add' | 'models' | 'effort') {
    if (next === 'models' && (!models || models.length === 0)) {
      setModels(null);
      setModelRev(v => v + 1);
    }
    setPopup(next);
    editor.current?.blur();
  }
  useEffect(() => {
    const input = editor.current;
    if (input) {input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px';}
  }, [draft,expanded]);
  async function attach(input: HTMLInputElement, isImage: boolean) {
    const picked = input.files?.[0];
    if (!picked) return;
    input.value = '';
    setBusy(true); setIssue('');
    try {
      if (terminal.files && (isImage || input === picker.current)) {
        if (!picked.size || picked.size > 104857600) throw Error('请选择 100 MB 以内的非空文件。');
        setAttachment(picked);
        setImage('');
      } else if (isImage) setImage(await photo(picked));
      else {
        if (picked.size > 64000) throw Error('文件过大，请选择较短的文本。');
        const text = new TextDecoder('utf-8',{fatal:true}).decode(await picked.arrayBuffer());
        const next = [draft, picked.name + '\n' + text].filter(Boolean).join('\n\n');
        if (text.includes('\0') || next.length > 16000) throw Error('仅支持合计不超过 16000 字的文本。');
        p.setDraft(next);
      }
    } catch (error) {
      setIssue(error instanceof TypeError || error instanceof DOMException ? '无法读取，请换一份文件。' : (error as Error).message);
    } finally {setBusy(false);}
  }
  function pick(input: HTMLInputElement | null) {setPopup('');input?.click();}
  return <form className={s.composer} onSubmit={async event => {
    event.preventDefault();
    if (disabled || running || (!draft.trim() && !attachment)) return;
    setPopup('');setIssue('');
    if (await p.send({file:attachment, model:chosen?.model, effort:effort || undefined, image:image || undefined})) {setImage(''); setAttachment(undefined);}
  }}>
    {(p.error || issue) && <p role="alert">{p.error || issue}</p>}
    {terminal.files && <input hidden ref={picker} type="file" accept={formats} onChange={e => void attach(e.target,false)}/>}
    <input hidden ref={camera} type="file" capture="environment" accept="image/*" onChange={e => void attach(e.target,true)}/>
    <input hidden ref={photos} type="file" accept="image/*" onChange={e => void attach(e.target,true)}/>
    <input hidden ref={file} type="file" accept="text/*,.md,.json,.csv,.log,.js,.py,.ts" onChange={e => void attach(e.target,false)}/>
    {popup && <><button aria-label="关闭菜单" type="button" className={s.dismiss} onClick={() => setPopup('')}/>
      <div className={popup === 'effort' ? s.effort : s.pop} role="dialog" aria-label="输入选项">
        {popup === 'add' ? <>
          {terminal.composer && <>
            <button type="button" onClick={() => pick(camera.current)}><Camera/>相机</button>
            <button type="button" onClick={() => pick(photos.current)}><Photo/>照片</button>
          </>}
          {terminal.files && <button type="button" onClick={() => pick(picker.current)}><Paperclip/>文件、音频或视频</button>}
          <button type="button" onClick={() => pick(file.current)}><Paperclip/>插入文本文件</button>
          {terminal.composer && <button type="button" onClick={() => openPopup('models')}><SlidersHorizontal/>模型与推理强度</button>}
        </> : popup === 'models' ? <>
          <button type="button" onClick={() => {setChosen(undefined);setEffort('');setPopup('');}}>跟随电脑{!chosen && <Check/>}</button>
          {!models?.length && <small>{models ? '暂无可切换模型' : '正在读取模型…'}</small>}
          {models?.map(item => <button type="button" key={item.model} onClick={() => {
            setChosen(item); setEffort(item.efforts.includes(item.defaultEffort) ? item.defaultEffort : item.efforts[0] ?? '');
            setPopup(item.efforts.length ? 'effort' : '');
          }}>{item.name || item.model}{chosen?.model === item.model && !item.efforts.length && <Check/>}{item.efforts.length > 0 && <ChevronRight/>}</button>)}
        </> : chosen && <>
          <button type="button" onClick={() => setPopup('models')}>{chosen.name || chosen.model} <span>{labels[effort] ?? effort}</span><ChevronRight/></button>
          <div className={s.slider}>
            <div className={s.track}>
              <div className={s.dots}>{steps.map(value => <i key={value}/>)}</div>
              <div className={s.fill} style={{width: 'calc(36px + (100% - 36px) * ' + progress + ')'}}/>
              <input aria-label="推理强度" aria-valuetext={labels[effort] ?? effort} type="range" min={0} max={chosen.efforts.length - 1}
              value={chosen.efforts.indexOf(effort)} onChange={e => setEffort(chosen.efforts[Number(e.target.value)])}/>
            </div>
            <div className={s.labels}>{chosen.efforts.map(value => <button type="button" key={value} aria-pressed={value === effort}
              onClick={() => setEffort(value)}>{labels[value] ?? value}</button>)}</div>
          </div>
          <button type="button" onClick={() => setPopup('')}>完成</button>
        </>}
      </div></>}
    {p.progress !== null ? <button type="button" onClick={p.cancel}>上传 {p.progress}% · 取消</button>
      : attachment && <button type="button" disabled={sending} style={{maxWidth:'100%',overflowWrap:'anywhere'}}
        onClick={() => setAttachment(undefined)}><Paperclip size={16}/>{attachment.name}<X size={16}/></button>}
    <div className={s.box} data-expanded={expanded}>
      {image && <button type="button" aria-label="移除图片" disabled={sending} className={s.preview} onClick={() => setImage('')}>
        <img alt="待发送图片" src={image}/><X size={16}/></button>}
      <textarea ref={editor} aria-label="消息" rows={1} placeholder={listening ? '正在听…' : expanded ? '在 ' + terminal.device + ' 上工作' : '向 Codex 提问'}
        value={draft} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        maxLength={16000} onChange={e => p.setDraft(e.target.value)} disabled={disabled}/>
      <button type="button" aria-label="添加" disabled={disabled}
        onPointerDown={e => {if (disabled) return; e.preventDefault(); openPopup('add');}}
        onClick={() => {if (!popup) openPopup('add');}}><Plus/></button>
      {expanded && <button type="button" className={s.model} disabled={!terminal.composer || disabled}
        onPointerDown={e => {if (!terminal.composer || disabled) return; e.preventDefault(); openPopup(effort ? 'effort' : 'models');}}
        onClick={() => {if (!popup) openPopup(effort ? 'effort' : 'models');}}>
        <b>{chosen?.name || chosen?.model || '跟随电脑'}</b>{effort && <span>{labels[effort] ?? effort}</span>}{terminal.composer && <ChevronRight size={14}/>}</button>}
      {running ? <button type="button" className={s.send} aria-label="停止生成" disabled={sending} onClick={p.stop}><Square size={15} fill="currentColor"/></button>
        : Recognition && !attachment && (!draft || listening) ? <button type="button" className={s.mic} aria-label={listening ? '结束听写' : '语音输入'}
          onPointerDown={e => e.preventDefault()} onClick={dictate} disabled={!listening && disabled}>
          {listening ? <Square size={16} fill="currentColor"/> : <Mic size={21}/>}</button>
        : <button className={s.send} aria-label="发送消息" disabled={disabled || (!draft.trim() && !attachment)}><ArrowUp size={21}/></button>}
    </div>
  </form>;
}
