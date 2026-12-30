"use client";

import {useEffect, useRef, useState} from 'react';
import {Radar, RefreshCw, X} from 'lucide-react';
import {useLanguage} from '@/lib/language';
import AuroraRim from './aurora-rim';

export function MemeRadarButton({className,onOpen}: {className:string;onOpen:()=>void}) {
  const {t} = useLanguage();
  return <div className={className}>
    <button type="button" className="meme-radar-button" aria-haspopup="dialog" onClick={onOpen}>
      <Radar size={16} aria-hidden="true"/>{t('Meme 雷达','Meme radar')}
    </button>
  </div>;
}

export default function MemeRadarPanel({dismiss}: {dismiss: () => void}) {
  const {t} = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'connecting' | 'ready' | 'unavailable'>('connecting');

  useEffect(() => {
    const panel = dialog.current;
    const child = frame.current;
    if (!panel || !child) return;
    if (!panel.open) panel.showModal();
    const controller = new AbortController();
    const {signal} = controller;
    const fail = () => {
      if (signal.aborted) return;
      controller.abort();
      setStatus('unavailable');
    };
    const timeout = window.setTimeout(fail, 12000);

    // The desktop host starts its own radar on a fresh loopback port.
    fetch('/api/meme-radar', {signal,cache:'no-store',redirect:'error'})
      .then(response => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then(({origin}) => {
        if (signal.aborted) return;
        if (typeof origin !== 'string') return fail();
        const url = new URL(origin);
        if (url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
            || Number(url.port) < 1024 || origin === location.origin) return fail();
        window.addEventListener('message', event => {
          if (event.origin !== origin || event.source !== child.contentWindow) return;
          if (event.data?.type === 'meme-radar-ready') {
            window.clearTimeout(timeout);
            setStatus('ready');
          } else if (event.data?.type === 'meme-radar-close') {
            panel.close();
          }
        }, {signal});
        child.src = url.href;
      }).catch(fail);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt]);

  return <dialog ref={dialog} data-tool="meme-radar" className="meme-radar-dialog" aria-labelledby="meme-radar-title"
    onClose={dismiss} onKeyDown={event => event.stopPropagation()}>
    <AuroraRim/>
    <header>
      <h2 id="meme-radar-title"><Radar size={21} aria-hidden="true"/>{t('Meme 雷达','Meme radar')}</h2>
      <button type="button" className="icon-button" aria-label={t('关闭面板','Close panel')} onClick={()=>dialog.current?.close()}><X size={17}/></button>
    </header>
    {status !== 'ready' && <div className="meme-radar-status" role="status">
      {status === 'connecting' ? t('正在连接 Meme 雷达…','Connecting to Meme radar…') : <>
        <p>{t('暂时无法连接本机 Meme 雷达服务。','The local Meme radar service is unavailable.')}</p>
        <button type="button" className="meme-radar-button" onClick={()=>{setStatus('connecting'); setAttempt(n=>n+1);}}>
          <RefreshCw size={15}/>{t('重新连接','Reconnect')}
        </button>
      </>}
    </div>}
    {status !== 'unavailable' && <iframe key={attempt} ref={frame} hidden={status !== 'ready'}
      title={t('Meme 雷达操作面板','Meme radar controls')} allow="clipboard-write"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
      referrerPolicy="no-referrer"/>}
  </dialog>;
}
