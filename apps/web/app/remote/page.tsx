import type {Metadata} from 'next';
import {RemoteWorkspace} from './workspace';

export const metadata: Metadata = {
  title: '远程工作区',
  robots: {index: false, follow: false},
  referrer: 'no-referrer',
};

export default function RemotePage() {
  return <RemoteWorkspace />;
}
