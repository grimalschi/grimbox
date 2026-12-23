// The page: the list of chats, the open chat, and the files beside it.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Files } from './files';
import { ChatMenu, List, Name } from './list';
import { Icon } from './icons';
import { IconButton } from './parts';
import { attach, connect, stop, useKnown } from './state';
import { Talk } from './talk';
import { Tasks } from './tasks';
import { Write } from './write';

const isNarrow = () => matchMedia('(max-width: 760px)').matches;

function App() {
  const isReady = useKnown((known) => known.isReady);
  const chat = useKnown((known) => known.chat);
  const isTasks = useKnown((known) => known.isTasks);
  const row = useKnown((known) => (known.isTasks ? undefined : known.chats?.find(({ id }) => id === known.chat?.id)));
  const [isListed, setListed] = useState(!isNarrow());
  const [isRenamed, setRenamed] = useState(false);
  // Opening a file that is open already shows it as it is now.
  const [file, setFile] = useState<{ name: string; at: number }>();
  const openFile = (name: string) => setFile({ name, at: Date.now() });
  const [isDropped, setDropped] = useState(false);
  const title = isTasks ? 'Tasks' : row?.title ?? (isReady ? 'New chat' : '');
  useEffect(() => { document.title = title; }, [title]);
  useEffect(() => {
    // Escape stops Claude, unless it is meant for something smaller.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as Element).closest('input, dialog') && !document.querySelector(':popover-open') && chat && chat.state !== 'idle') stop(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [chat]);

  return (
    <div
      className={`app${isListed ? ' listed' : ''}${isDropped ? ' dropped' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setDropped(true); }}
      onDragLeave={(e) => { if (!e.relatedTarget) setDropped(false); }}
      onDrop={(e) => { e.preventDefault(); setDropped(false); void attach(e.dataTransfer.files); }}
    >
      {isListed && <List onOpen={() => { if (isNarrow()) setListed(false); }} onHide={() => setListed(false)} />}
      {isListed && <div className="shade" onClick={() => setListed(false)} />}
      <main>
        <header>
          {!isListed && <IconButton icon="list" label="Show the list" onClick={() => setListed(true)} />}
          {row && isRenamed ? <Name chat={row} onDone={() => setRenamed(false)} />
            : row ? <ChatMenu chat={row} onRename={() => setRenamed(true)} button={(open) => <button type="button" className="title" {...open}><span>{title}</span><Icon name="chevron" /></button>} />
            : <h1>{title}</h1>}
          <IconButton icon="folder" label="Files" onClick={() => (file ? setFile(undefined) : openFile('.'))} />
        </header>
        {isTasks ? <Tasks onFile={openFile} /> : chat ? <Talk key={chat.id} chat={chat} onFile={openFile} /> : <div className="empty">{isReady && <h2>What shall we do?</h2>}</div>}
        {!isTasks && <Write />}
      </main>
      {file && <Files key={file.at} name={file.name} onOpen={openFile} onClose={() => setFile(undefined)} />}
    </div>
  );
}

connect();
createRoot(document.getElementById('root')!).render(<App />);
