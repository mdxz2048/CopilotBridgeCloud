import {useEffect, useRef, useState} from 'react';
import {Download, Folder, FolderOpen, Share2, X} from 'lucide-react';
import {request} from './request';
import type {Conversation, Project, Terminal} from './workspace';
import styles from './files.module.css';

export const formats = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.rtf,.odt,.ods,.odp,.png,.jpg,.jpeg,.webp,.gif,.heic,.bmp,.mp3,.wav,.m4a,.aac,.ogg,.flac,.mp4,.mov,.m4v,.webm,.avi,.mkv,.zip';
type Target = {terminal: Terminal; project: Project};
type Entry = {name: string; directory: boolean};
type Block = {data: string; size: number; stamp: number};
const chunkSize = 524288;
const limit = 100 * 1024 * 1024;

const MIME_MAP: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  rtf: 'application/rtf',
  zip: 'application/zip',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  bmp: 'image/bmp',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
};

function mimeType(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

function isIosDevice() {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod/i.test(navigator.userAgent || '')
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function triggerAnchorDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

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
  const [readyFile,setReadyFile] = useState<File | null>(null);
  const [tip,setTip] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {active.current?.abort();}, []);
  useEffect(() => () => {if (preview) URL.revokeObjectURL(preview);}, [preview]);
  const name = path.split('/').pop()!;

  async function shareOrSave(file: File, fromFreshClick: boolean) {
    const nav = navigator as Navigator & {
      canShare?: (data: {files?: File[]}) => boolean;
      share?: (data: {files?: File[]; title?: string}) => Promise<void>;
    };
    const canShare = typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({files: [file]});
    if (canShare && (isIosDevice() || fromFreshClick)) {
      try {
        await nav.share({files: [file], title: file.name});
        setTip('');
        return true;
      } catch (err) {
        if ((err as Error).name === 'AbortError') return true;
        if (!fromFreshClick) {
          setTip('文件已就绪，点「保存 / 分享」存入手机或转发。');
          return false;
        }
      }
    }
    triggerAnchorDownload(file, file.name);
    return true;
  }

  async function download() {
    if (active.current) {active.current.abort(); return;}
    const controller = new AbortController();
    active.current = controller;
    setError('');
    setTip('');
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
      const type = mimeType(name);
      const file = new File(blocks, name, {type});
      setReadyFile(file);
      if (type.startsWith('image/') && !type.endsWith('heic')) {
        setPreview(URL.createObjectURL(file));
      }
      await shareOrSave(file, false);
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message);
    } finally {active.current = null; setProgress(null);}
  }

  return <div className={styles.download}>
    {preview && <img src={preview} alt={name}/>}
    <div className={styles.downloadRow}>
      <button type="button" onClick={() => void download()}>{progress === null ? <Download size={17}/> : <X size={17}/>}
        {name}{progress !== null && ' · '+progress+'% · 取消'}</button>
      {readyFile && progress === null && <button type="button" className={styles.shareBtn} onClick={() => void shareOrSave(readyFile, true)}>
        <Share2 size={15}/>保存 / 分享
      </button>}
    </div>
    {tip && <small>{tip}</small>}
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
