import type { Metadata, Viewport } from 'next';
import { RemoteWorkspace } from './workspace';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fcfcfc' },
    { media: '(prefers-color-scheme: dark)', color: '#181818' },
  ],
};

export const metadata: Metadata = {
  title: 'Bridge 远程工作区',
  description: '在手机或浏览器中远程连接你的电脑 Codex 工作区。',
  manifest: '/remote-manifest.json',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
  appleWebApp: {
    capable: true,
    title: 'Bridge',
    statusBarStyle: 'default',
  },
  icons: {
    apple: '/icons/apple-touch-icon.png',
    icon: '/icons/icon-192.png',
  },
};

export default function RemotePage() {
  return <RemoteWorkspace />;
}
