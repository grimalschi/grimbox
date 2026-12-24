// The screen of the browser of an agent (HA-31), with the keys and the mouse of whoever looks at it.
import { useEffect, useRef } from 'react';
import type Viewer from '@novnc/novnc';

// Keys by their numbers in X11.
const CONTROL = 0xffe3;
const ALT = 0xffe9;
const V = 0x76;
// One that was closed lets nobody in. A line that is down for a moment is not that.
const TRIES = 3;

export function Screen({ path, onClosed }: { path: string; onClosed: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const it = box.current!;
    let viewer: Viewer | undefined;
    let isLeft = false;
    let failed = 0;
    const look = async () => {
      const { default: Viewer } = await import('@novnc/novnc');
      if (isLeft) return;
      viewer = new Viewer(it, new URL(path, location.origin.replace(/^http/, 'ws')).href);
      viewer.resizeSession = true;
      viewer.background = 'transparent';
      viewer.addEventListener('connect', () => { failed = 0; viewer!.focus(); });
      viewer.addEventListener('disconnect', () => {
        if (isLeft) return;
        if (++failed < TRIES) setTimeout(look, 1000); else onClosed();
      });
    };
    void look();
    // What is pasted goes to the clipboard of the screen first, and then the keys do what they do there.
    // The viewer would keep the browser from telling that something is pasted.
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyV' || e.key === 'v')) e.stopPropagation(); };
    const onPaste = (e: ClipboardEvent) => {
      if (!it.contains(document.activeElement)) return;
      e.preventDefault();
      viewer?.clipboardPasteFrom(e.clipboardData?.getData('text') ?? '');
      setTimeout(() => {
        // On a Mac the key that is held is this one to the screen.
        viewer?.sendKey(ALT, 'MetaLeft', false);
        viewer?.sendKey(CONTROL, 'ControlLeft', true);
        viewer?.sendKey(V, 'KeyV');
        viewer?.sendKey(CONTROL, 'ControlLeft', false);
      }, 100);
    };
    it.addEventListener('keydown', onKey, true);
    document.addEventListener('paste', onPaste);
    return () => {
      isLeft = true;
      it.removeEventListener('keydown', onKey, true);
      document.removeEventListener('paste', onPaste);
      viewer?.disconnect();
    };
  }, [path]);
  return <div ref={box} className="min-h-0 flex-1" data-testid="screen" />;
}
