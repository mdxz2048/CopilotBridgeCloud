import {useEffect, useRef, useState} from 'react';
import {Download, Folder, FolderOpen, X} from 'lucide-react';
import {request} from './request';
import type {Conversation, Project, Terminal} from './workspace';
import styles from './files.module.css';

export const formats = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.rtf,.odt,.ods,.odp,.png,.jpg,.jpeg,.webp,.gif,.heic,.bmp,.mp3,.wav,.m4a,.aac,.ogg,.flac,.mp4,.mov,.m4v,.webm,.avi,.mkv,.zip';
type Target = {terminal: Terminal; project: Project};
type Entry = {name: string; directory: boolean};
type Block = {data: string; size: number; stamp: number};
const chunkSize = 524288;
const limit = 100 * 1024 * 1024;

async function command<T>(target: Target, body: object, signal?: AbortSignal) {
  const response = await request<{data:T}>('/workspace/command?terminalId=' + target.terminal.terminalId,
    {...body, projectId: target.project.id}, signal);
  return response.data;
}

export async function upload(target: Target, file: File, progress: (value: number) => void, signal: AbortSignal) {
  if (!file.size || file.size > limit) throw Error('请选择 100 MB 以内的非空文件。');
  if (!formats.split(',').some(ext => file.name.toLowerCase().endsWith(ext))) throw Error('暂不支持此文件格式。');
  const uploadId = crypto.randomUUID();
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i+8192));
    const result = await command<{offset:number; path?:string}>(target, {kind:'upload', uploadId, name:file.name,
      size:file.size, offset, data:btoa(binary)}, signal);
    if (result.offset !== offset + bytes.length) throw Error('上传进度异常，请重新发送。');
    progress(Math.floor(100 * result.offset / file.size));
    if (result.offset === file.size && result.path) return result.path;
  }
  throw Error('文件上传未完成。');
}

function DownloadFile({target,path}: {target:Target; path:string}) {
  const [progress,setProgress] = useState<number | null>(null);
  const [error,setError] = useState('');
  const [preview,setPreview] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {active.current?.abort();}, []);
  useEffect(() => () => {if (preview) URL.revokeObjectURL(preview);}, [preview]);
  const name = path.split('/').pop()!;
  async function download() {
    if (active.current) {active.current.abort(); return;}
    const controller = new AbortController();
    active.current = controller;
    setError('');
    setProgress(0);
    try {
      const blocks: BlobPart[] = [];
      let offset = 0;
      let stamp = 0;
      let size = 0;
      do {
        const block = await command<Block>(target, {kind:'download',path,offset,stamp}, controller.signal);
        const bytes = Uint8Array.from(atob(block.data), c => c.charCodeAt(0));
        if (block.size > limit || block.size < 0 || (offset && (block.size !== size || block.stamp !== stamp))
          || bytes.length !== Math.min(chunkSize, block.size-offset)) throw Error('文件已变化，请重试。');
        size = block.size;
        stamp = block.stamp;
        blocks.push(bytes);
        offset += bytes.length;
        setProgress(size ? Math.floor(100*offset/size) : 100);
      } while (offset < size);
      const image = /\.(png|jpg|jpeg|webp|gif)$/i.exec(name)?.[1].toLowerCase();
      const url = URL.createObjectURL(new Blob(blocks, {type:image ? 'image/'+(image==='jpg'?'jpeg':image) : 'application/octet-stream'}));
      if (image) setPreview(url);
      else setTimeout(() => URL.revokeObjectURL(url), 60000);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message);
    } finally {active.current = null; setProgress(null);}
  }
  return <div className={styles.download}>
    {preview && <img src={preview} alt={name}/>}
    <button type="button" onClick={() => void download()}>{progress === null ? <Download size={17}/> : <X size={17}/>}
      {name}{progress !== null && ' · '+progress+'% · 取消'}</button>
    {error && <small role="alert">{error}</small>}
  </div>;
}

export function Attachments({target,line}: {target:Target; line:Conversation['messages'][number]}) {
  return <>
    {line.image && <img className={styles.picture} src={line.image} alt="图片附件"/>}
    {target.terminal.files && line.files?.map(path => <DownloadFile key={path} target={target} path={path}/>)}
  </>;
}

export function ProjectFiles({terminal,project}: Target) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [folder,setFolder] = useState<string | null>(null);
  const [entries,setEntries] = useState<Entry[] | null>(null);
  const [error,setError] = useState('');
  useEffect(() => {
    if (folder === null) return;
    const controller = new AbortController();
    setEntries(null);
    setError('');
    command<Entry[]>({terminal,project}, {kind:'files',folder}, controller.signal)
      .then(items => {if (!controller.signal.aborted) setEntries(items);})
      .catch(err => {if (!controller.signal.aborted) setError(err.message);});
    return () => controller.abort();
  },[folder,terminal.terminalId,project.id]);
  if (!terminal.files) return null;
  return <>
    <button type="button" aria-label="项目文件" title="项目文件" onClick={() => {setFolder('');dialog.current?.showModal();}}>
      <FolderOpen size={20}/>
    </button>
    <dialog ref={dialog} className={styles.dialog} onClose={() => {setFolder(null);setEntries(null);}}>
      <header><strong>{project.name}{folder && ' / '+folder}</strong>
        <button type="button" aria-label="关闭文件列表" onClick={() => dialog.current?.close()}><X size={18}/></button></header>
      {folder && <button type="button" onClick={() => setFolder(folder.split('/').slice(0,-1).join('/'))}>返回上一级</button>}
      {error ? <p role="alert">{error}</p> : !entries ? <p>正在读取…</p> : !entries.length && <p>没有可下载的文件</p>}
      {entries?.map(item => {
        const path = folder ? folder+'/'+item.name : item.name;
        return item.directory ? <button type="button" key={path} onClick={() => setFolder(path)}><Folder size={17}/>{item.name}</button>
          : <DownloadFile key={path} target={{terminal,project}} path={path}/>;
      })}
      <small>显示当前目录的前 500 个文件夹和支持的文件，单个文件最大 100 MB。</small>
    </dialog>
  </>;
}
