// The chat of a box that is open, the place to write, and the files beside it.
import './chat.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ChevronDown, FolderOpen } from 'lucide-react';
import { cn } from '@/lib/utils.ts';
import { Header } from '@/components/page.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Files } from './files.tsx';
import { ChatMenu, ChatName } from './list.tsx';
import { addressOf, chatsOf, pageAddressOf, useChats } from './live.ts';
import { Coming, Talk } from './talk.tsx';
import { Here } from './text.tsx';
import { Write } from './write.tsx';

// The name of the chat that is open, with what can be done with it.
function Title({ box }: { box: number }) {
  const row = useChats(chatsOf(box), ({ list, chat }) => list?.find(({ id }) => id === chat?.id));
  const isKnown = useChats(chatsOf(box), ({ list }) => !!list);
  const [renamed, setRenamed] = useState<string>();
  if (!row) return isKnown && 'New chat';
  if (renamed === row.id) return <span className="-ml-1.5 block w-[420px] max-w-full"><ChatName box={box} chat={row} onDone={() => setRenamed(undefined)} /></span>;
  return (
    <ChatMenu box={box} chat={row} align="start" onRename={() => setRenamed(row.id)} button={(
      <button type="button" className="-ml-1.5 flex h-7 max-w-[calc(100%+6px)] items-center gap-1 rounded-md px-1.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent">
        <span className="truncate">{row.title}</span><ChevronDown className="size-3.5 text-faint" />
      </button>
    )} />
  );
}

// `asked` is the chat in the address of the page, if there is one. What is not in view stays as it is while something else of
// the box is looked at (CH-13).
export function ChatView({ box, asked, isShown }: { box: number; asked?: string; isShown: boolean }) {
  const chats = chatsOf(box);
  const chat = useChats(chats, (known) => known.chat);
  const isReady = useChats(chats, (known) => known.isReady);
  const home = useChats(chats, (known) => known.home);
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  // Opening a file that is open already shows it as it is now.
  const [file, setFile] = useState<{ name: string; at: number }>();
  const openFile = (name: string) => setFile({ name, at: Date.now() });
  const here = useMemo(() => ({ chats, openFile }), [chats]);
  const [isDropped, setDropped] = useState(false);

  // The address says which chat is open.
  useEffect(() => {
    if (!isShown || !asked) return;
    chats.leaveHome();
    if (asked !== 'new') chats.open(asked); else if (chats.now.chat || !chats.now.isReady) chats.blank();
  }, [asked, isShown]);
  useEffect(() => {
    chats.join();
    return () => chats.leave();
  }, [chats]);
  useEffect(() => chats.show(isShown), [isShown]);
  // The address follows where it names none, and when another chat has opened by itself, such as a new one in which
  // something was said. Whoever has gone on meanwhile is not brought back. A box can open with one of its pages.
  const address = home && !asked ? pageAddressOf(box, home) : addressOf(box, chat?.id);
  const known = useRef(chat?.id);
  useEffect(() => {
    const isAnother = known.current !== chat?.id;
    known.current = chat?.id;
    if (isShown && (isReady || home) && (!asked || isAnother) && pathname !== address && location.pathname === pathname) navigate(address, { replace: true });
  }, [address, chat?.id, asked, isShown, isReady]);
  // Another page of the box can lead to a file.
  useEffect(() => { if (isShown && state?.file) openFile(state.file); }, [state, isShown]);

  useEffect(() => {
    if (!isShown) return;
    // Escape stops Claude, unless it is meant for something smaller.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && chat && chat.state !== 'idle' && !document.querySelector('[role=menu], [role=dialog], [role=alertdialog], [data-dragging], input:focus')) chats.stop(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [chat, isShown]);

  return (
    <Here value={here}>
      <div
        className={cn('chats absolute inset-0 flex', isDropped && 'dropped', !isShown && 'out-of-sight')}
        onDragOver={(e) => { e.preventDefault(); setDropped(true); }}
        onDragLeave={(e) => { if (!e.relatedTarget) setDropped(false); }}
        onDrop={(e) => { e.preventDefault(); setDropped(false); void chats.attach(e.dataTransfer.files); }}
      >
        <div className="relative flex min-w-0 flex-1 flex-col">
          <Header title={<Title box={box} />}>
            <Button variant="ghost" size="icon-sm" className="text-muted-foreground" title="Files" aria-label="Files" aria-expanded={!!file} onClick={() => (file ? setFile(undefined) : openFile('.'))}><FolderOpen /></Button>
          </Header>
          {chat ? <Talk key={chat.id} chat={chat} /> : isReady ? <div className="grid flex-1 place-items-center text-xl font-semibold">What shall we do?</div> : <div className="log"><div className="talk"><Coming /></div></div>}
          <Write isShown={isShown} />
        </div>
        {file && <Files key={file.at} name={file.name} onClose={() => setFile(undefined)} />}
      </div>
    </Here>
  );
}
