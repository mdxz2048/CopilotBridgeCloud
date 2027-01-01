'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Camera, Download, Share, Smartphone, X } from 'lucide-react';
import jsQR from 'jsqr';
import { request } from './request';
import p from './pwa.module.css';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'bridge.remote.pwa.dismissed';
const PUSH_PROMPT_KEY = 'bridge.remote.push.prompted';
const PAIR_CODE_RE = /^[A-Za-z0-9_-]{43}$/;

function urlBase64ToUint8Array(base64Url: string) {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null) {
  if (!buffer) return '';
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function clearBadge() {
  const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
  if (typeof nav.clearAppBadge === 'function') {
    void nav.clearAppBadge().catch(() => {});
  }
}

export function extractPairCode(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (PAIR_CODE_RE.test(value)) return value;
  const hashIndex = value.indexOf('#');
  if (hashIndex >= 0) {
    const code = new URLSearchParams(value.slice(hashIndex + 1)).get('pair');
    if (code && PAIR_CODE_RE.test(code)) return code;
  }
  const queryIndex = value.indexOf('?');
  if (queryIndex >= 0) {
    const code = new URLSearchParams(value.slice(queryIndex + 1)).get('pair');
    if (code && PAIR_CODE_RE.test(code)) return code;
  }
  const match = value.match(/pair=([A-Za-z0-9_-]{43})/);
  return match ? match[1] : null;
}

export type RemotePwaState = {
  standalone: boolean;
  ios: boolean;
  iosOtherBrowser: boolean;
  canNativeInstall: boolean;
  showInstallEntry: boolean;
  bannerVisible: boolean;
  dismissBanner: () => void;
  triggerInstall: () => Promise<'prompted' | 'guide'>;
};

export function useRemotePwa(): RemotePwaState {
  const [standalone, setStandalone] = useState(false);
  const [ios, setIos] = useState(false);
  const [iosOtherBrowser, setIosOtherBrowser] = useState(false);
  const [mobileUa, setMobileUa] = useState(false);
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    const nav = navigator as Navigator & { standalone?: boolean };
    const ua = navigator.userAgent || '';
    const isIos =
      /iPhone|iPad|iPod/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
    const isOtherIos = isIos && /CriOS|FxiOS|EdgiOS|OPiOS|MicroMessenger|QQ\//i.test(ua);

    setIos(isIos);
    setIosOtherBrowser(isOtherIos);
    setMobileUa(isIos || isAndroid);
    setStandalone(isStandalone);
    try {
      setDismissed(localStorage.getItem(DISMISS_KEY) === '1');
    } catch {
      setDismissed(false);
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/remote-sw.js', { scope: '/remote' }).catch(() => {});
    }

    const media = window.matchMedia('(display-mode: standalone)');
    const onDisplayChange = () => setStandalone(media.matches || nav.standalone === true);
    media.addEventListener?.('change', onDisplayChange);

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferred(null);
      setStandalone(true);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);

    clearBadge();
    const onVisible = () => {
      if (document.visibilityState === 'visible') clearBadge();
    };
    document.addEventListener('visibilitychange', onVisible);

    // Keep iOS / Android status bar theme-color synchronized with the user's light/dark theme.
    const syncThemeColor = () => {
      const dark = document.documentElement.dataset.theme === 'dark';
      const color = dark ? '#181818' : '#fcfcfc';
      let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-bridge-theme]');
      if (!meta) {
        meta = document.createElement('meta');
        meta.name = 'theme-color';
        meta.setAttribute('data-bridge-theme', '1');
        document.head.appendChild(meta);
      }
      meta.content = color;
    };
    syncThemeColor();
    const observer = new MutationObserver(syncThemeColor);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    return () => {
      media.removeEventListener?.('change', onDisplayChange);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
      document.removeEventListener('visibilitychange', onVisible);
      observer.disconnect();
    };
  }, []);

  const dismissBanner = useCallback(() => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {}
  }, []);

  const triggerInstall = useCallback(async (): Promise<'prompted' | 'guide'> => {
    if (deferred) {
      await deferred.prompt();
      const choice = await deferred.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
      if (choice.outcome === 'accepted') setDeferred(null);
      return 'prompted';
    }
    return 'guide';
  }, [deferred]);

  const showInstallEntry = !standalone && (ios || !!deferred || mobileUa);
  const bannerVisible = showInstallEntry && !dismissed;

  return {
    standalone,
    ios,
    iosOtherBrowser,
    canNativeInstall: !!deferred,
    showInstallEntry,
    bannerVisible,
    dismissBanner,
    triggerInstall,
  };
}

export type RemotePushState = {
  available: boolean;
  needsHomeScreen: boolean;
  subscribed: boolean;
  promptVisible: boolean;
  busy: boolean;
  message: string;
  dismissPrompt: () => void;
  toggle: () => Promise<'need-install' | 'ok'>;
  sendTest: () => Promise<void>;
};

async function serializeSubscription(sub: PushSubscription) {
  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : null;
  const p256dh = json?.keys?.p256dh || arrayBufferToBase64Url(sub.getKey('p256dh'));
  const auth = json?.keys?.auth || arrayBufferToBase64Url(sub.getKey('auth'));
  if (!p256dh || !auth) throw new Error('浏览器未返回有效的推送密钥。');
  return { endpoint: sub.endpoint, keys: { p256dh, auth } };
}

export function useRemotePush(pwa: RemotePwaState, active: boolean, sessionSignature: string): RemotePushState {
  const [serverEnabled, setServerEnabled] = useState(false);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [checked, setChecked] = useState(false);
  const [prompted, setPrompted] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const browserSupported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;
  const needsHomeScreen = pwa.ios && !pwa.standalone;

  useEffect(() => {
    try {
      setPrompted(localStorage.getItem(PUSH_PROMPT_KEY) === '1');
    } catch {
      setPrompted(false);
    }
  }, []);

  const dismissPrompt = useCallback(() => {
    setPrompted(true);
    try {
      localStorage.setItem(PUSH_PROMPT_KEY, '1');
    } catch {}
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    async function sync() {
      try {
        const cfg = await request<{ enabled: boolean; publicKey: string | null; subscribed: boolean }>('/push/config');
        if (cancelled) return;
        setServerEnabled(cfg.enabled);
        setPublicKey(cfg.publicKey);
        if (!cfg.enabled || !browserSupported) {
          setSubscribed(false);
          setChecked(true);
          return;
        }
        const reg = await navigator.serviceWorker.getRegistration('/remote');
        const existing = await reg?.pushManager.getSubscription();
        if (cancelled) return;
        if (existing) {
          const payload = await serializeSubscription(existing);
          await request('/push/subscribe', payload);
          if (!cancelled) setSubscribed(true);
        } else {
          setSubscribed(false);
        }
        if (!cancelled) setChecked(true);
      } catch {}
    }
    void sync();
    return () => {
      cancelled = true;
    };
  }, [active, sessionSignature, browserSupported]);

  const toggle = useCallback(async (): Promise<'need-install' | 'ok'> => {
    if (needsHomeScreen) {
      setMessage('iPhone 请先添加到主屏幕，从桌面 Bridge 图标打开后再开启通知。');
      return 'need-install';
    }
    if (!serverEnabled || !publicKey) {
      setMessage('服务端暂未开启推送通知。');
      return 'ok';
    }
    if (!browserSupported) {
      setMessage('当前浏览器不支持网页推送通知。');
      return 'ok';
    }
    setBusy(true);
    setMessage('');
    try {
      const reg =
        (await navigator.serviceWorker.getRegistration('/remote')) ??
        (await navigator.serviceWorker.register('/remote-sw.js', { scope: '/remote' }));
      await navigator.serviceWorker.ready;
      const current = await reg.pushManager.getSubscription();
      if (subscribed && current) {
        await request('/push/unsubscribe', { endpoint: current.endpoint }).catch(() => {});
        await current.unsubscribe().catch(() => {});
        setSubscribed(false);
        setMessage('已关闭任务完成通知。');
        return 'ok';
      }
      const permission =
        Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') {
        setMessage('通知权限未开启，请在系统「设置 → 通知」中允许 Bridge 发送通知。');
        return 'ok';
      }
      let sub = current;
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }
      const payload = await serializeSubscription(sub);
      await request('/push/subscribe', payload);
      setSubscribed(true);
      dismissPrompt();
      setMessage('已开启任务完成通知，后台与锁屏时也会提醒。');
      return 'ok';
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '开启通知失败，请稍后重试。');
      return 'ok';
    } finally {
      setBusy(false);
    }
  }, [needsHomeScreen, serverEnabled, publicKey, browserSupported, subscribed, dismissPrompt]);

  const sendTest = useCallback(async () => {
    setBusy(true);
    setMessage('');
    try {
      const res = await request<{ ok: boolean; sent: number; failed: number }>('/push/test', {});
      setMessage(res.ok ? '测试通知已发送，请留意通知栏。' : '测试通知发送失败，请重新关闭再开启通知。');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '测试通知发送失败。');
    } finally {
      setBusy(false);
    }
  }, []);

  const canAskInPwa =
    active &&
    checked &&
    pwa.standalone &&
    serverEnabled &&
    browserSupported &&
    !subscribed &&
    !prompted &&
    typeof Notification !== 'undefined' &&
    Notification.permission !== 'denied';

  return {
    available: serverEnabled && (browserSupported || needsHomeScreen),
    needsHomeScreen,
    subscribed,
    promptVisible: canAskInPwa,
    busy,
    message,
    dismissPrompt,
    toggle,
    sendTest,
  };
}

export function PushPromptModal({ push }: { push: RemotePushState }) {
  if (!push.promptVisible) return null;
  return (
    <div className={p.backdrop} onClick={push.dismissPrompt}>
      <section
        className={p.dialog}
        role="dialog"
        aria-modal="true"
        aria-label="开启任务完成通知"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={p.head}>
          <strong>
            <Bell size={17} style={{ display: 'inline', verticalAlign: '-3px', marginRight: 6 }} />
            开启任务完成通知？
          </strong>
          <button type="button" className={p.close} aria-label="关闭" onClick={push.dismissPrompt}>
            <X size={18} />
          </button>
        </div>
        <p className={p.hint}>
          开启后，把 Bridge 切到后台或锁屏时，电脑上的 Codex 任务完成后会直接推送通知并显示桌面红点，随时可在右上角「···」里关闭。
        </p>
        {push.message && (
          <p className={p.error} role="alert">
            {push.message}
          </p>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button
            type="button"
            className={`${p.primary} ${p.full}`}
            disabled={push.busy}
            onClick={() => void push.toggle()}
          >
            <Bell size={16} />
            {push.busy ? '正在开启…' : '开启通知'}
          </button>
          <button
            type="button"
            className={`${p.close} ${p.full}`}
            style={{ width: '100%', height: 42, borderRadius: 12, fontSize: 14 }}
            disabled={push.busy}
            onClick={push.dismissPrompt}
          >
            暂不开启
          </button>
        </div>
      </section>
    </div>
  );
}

export function InstallBanner({
  pwa,
  onOpenGuide,
}: {
  pwa: RemotePwaState;
  onOpenGuide: () => void;
}) {
  if (!pwa.bannerVisible) return null;
  return (
    <div className={p.banner} role="region" aria-label="添加到主屏幕">
      <Smartphone size={18} />
      <div className={p.bannerText}>
        <strong>添加到主屏幕</strong>
        <span>像原生 App 一样全屏打开，无需每次找网页</span>
      </div>
      <button
        type="button"
        className={p.bannerAction}
        onClick={async () => {
          if ((await pwa.triggerInstall()) === 'guide') onOpenGuide();
        }}
      >
        {pwa.canNativeInstall ? '安装' : '添加'}
      </button>
      <button
        type="button"
        className={p.bannerClose}
        aria-label="关闭提示"
        onClick={pwa.dismissBanner}
      >
        <X size={16} />
      </button>
    </div>
  );
}

export function InstallGuideModal({
  pwa,
  onClose,
}: {
  pwa: RemotePwaState;
  onClose: () => void;
}) {
  return (
    <div className={p.backdrop} onClick={onClose}>
      <section
        className={p.dialog}
        role="dialog"
        aria-modal="true"
        aria-label="添加到手机主屏幕"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={p.head}>
          <strong>添加到主屏幕</strong>
          <button type="button" className={p.close} aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {pwa.canNativeInstall ? (
          <>
            <p className={p.hint}>将 Bridge 添加到手机桌面后，可全屏独立运行，打开即可使用。</p>
            <button
              type="button"
              className={`${p.primary} ${p.full}`}
              onClick={async () => {
                await pwa.triggerInstall();
                onClose();
              }}
            >
              <Download size={17} />
              立即安装到桌面
            </button>
          </>
        ) : pwa.ios ? (
          <>
            {pwa.iosOtherBrowser && (
              <p className={p.error}>
                当前不是 Safari。请先复制本页网址到 Safari 打开，再按以下步骤添加。
              </p>
            )}
            <ol className={p.steps}>
              <li>
                点击 Safari 底部工具栏的 <strong>「分享」</strong> 图标（<Share size={14} style={{ display: 'inline', verticalAlign: '-2px' }} />）
              </li>
              <li>
                向下滑动，选择 <strong>「添加到主屏幕」</strong>，再点右上角 <strong>「添加」</strong>
              </li>
              <li>
                从桌面打开 <strong>Bridge</strong> 图标，点 <strong>「扫电脑二维码」</strong> 完成首次绑定即可全屏使用
              </li>
            </ol>
            <button type="button" className={`${p.primary} ${p.full}`} onClick={onClose}>
              我知道了
            </button>
          </>
        ) : (
          <>
            <ol className={p.steps}>
              <li>
                点击浏览器右上角或底部的 <strong>菜单</strong> 按钮
              </li>
              <li>
                选择 <strong>「添加到主屏幕」</strong> 或 <strong>「安装应用」</strong>
              </li>
              <li>
                之后从手机桌面打开 <strong>Bridge</strong> 图标即可全屏使用
              </li>
            </ol>
            <button type="button" className={`${p.primary} ${p.full}`} onClick={onClose}>
              我知道了
            </button>
          </>
        )}
      </section>
    </div>
  );
}

export function PairScannerModal({
  onCode,
  onClose,
}: {
  onCode: (code: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [cameraError, setCameraError] = useState('');
  const [manual, setManual] = useState('');
  const [manualError, setManualError] = useState('');
  const doneRef = useRef(false);

  const accept = useCallback(
    (raw: string) => {
      const code = extractPairCode(raw);
      if (!code || doneRef.current) return false;
      doneRef.current = true;
      onCode(code);
      return true;
    },
    [onCode],
  );

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout>;

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('当前浏览器不支持直接调用相机，请粘贴电脑端配对链接。');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const scan = () => {
          if (!active || doneRef.current) return;
          const canvas = canvasRef.current;
          if (video.readyState >= 2 && canvas && video.videoWidth > 0 && video.videoHeight > 0) {
            const width = Math.min(480, video.videoWidth);
            const height = Math.round((video.videoHeight / video.videoWidth) * width);
            if (canvas.width !== width || canvas.height !== height) {
              canvas.width = width;
              canvas.height = height;
            }
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, width, height);
              const image = ctx.getImageData(0, 0, width, height);
              const decoded = jsQR(image.data, width, height, { inversionAttempts: 'dontInvert' });
              if (decoded?.data && accept(decoded.data)) return;
            }
          }
          timer = setTimeout(scan, 160);
        };
        timer = setTimeout(scan, 200);
      } catch {
        if (active) setCameraError('无法打开相机，请允许相机权限，或粘贴电脑端配对链接。');
      }
    }

    void startCamera();
    return () => {
      active = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [accept]);

  function submitManual(event: React.FormEvent) {
    event.preventDefault();
    if (!accept(manual)) {
      setManualError('未识别到有效的配对链接，请从电脑端「远程连接」复制最新链接。');
    }
  }

  return (
    <div className={p.backdrop} onClick={onClose}>
      <section
        className={p.dialog}
        role="dialog"
        aria-modal="true"
        aria-label="扫描电脑二维码"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={p.head}>
          <strong>
            <Camera size={17} style={{ display: 'inline', verticalAlign: '-3px', marginRight: 6 }} />
            扫电脑二维码
          </strong>
          <button type="button" className={p.close} aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {!cameraError ? (
          <div className={p.cameraBox}>
            <video ref={videoRef} playsInline muted />
            <div className={p.frame} aria-hidden="true" />
            <canvas ref={canvasRef} hidden />
          </div>
        ) : (
          <p className={p.error} role="alert">
            {cameraError}
          </p>
        )}
        <p className={p.hint}>将取景框对准电脑 Copilot Bridge「远程连接」中的二维码。</p>
        <form className={p.manual} onSubmit={submitManual}>
          <input
            aria-label="粘贴配对链接"
            placeholder="或粘贴电脑端配对链接"
            value={manual}
            onChange={(e) => {
              setManual(e.target.value);
              setManualError('');
            }}
          />
          <button type="submit" className={p.primary} disabled={!manual.trim()}>
            连接
          </button>
        </form>
        {manualError && (
          <p className={p.error} role="alert" style={{ marginTop: 8 }}>
            {manualError}
          </p>
        )}
      </section>
    </div>
  );
}
