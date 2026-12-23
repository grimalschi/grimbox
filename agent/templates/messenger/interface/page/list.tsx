// The list of chats.
import { useRef, useState } from 'react';
import { Icon } from './icons';
import { IconButton, Menu } from './parts';
import { blank, fork, openChat, remove, rename, type Row, showTasks, useKnown } from './state';

const STATES = { working: 'Working', asking: 'Waits for your answer', idle: undefined };

function dayOf(at: number): string {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return days < 7 ? 'This week' : new Date(at).toLocaleDateString('en', { month: 'long', year: 'numeric' });
}

export function ChatMenu({ chat, onRename, button }: { chat: Row; onRename: () => void } & Pick<Parameters<typeof Menu>[0], 'button'>) {
  // A window of the browser would not do: some do not show one that a page in a frame asks for.
  const question = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Menu button={button}>
        <button type="button" onClick={onRename}><Icon name="pencil" />Rename</button>
        <button type="button" onClick={() => fork(chat.id)}><Icon name="fork" />Fork</button>
        <button type="button" className="bad" onClick={() => question.current!.showModal()}><Icon name="trash" />Delete</button>
      </Menu>
      <dialog ref={question} aria-label="Delete the chat">
        <p>Delete “{chat.title}”? It cannot be brought back.</p>
        <form method="dialog" className="buttons"><button>Cancel</button><button className="main bad" onClick={() => remove(chat.id)}>Delete</button></form>
      </dialog>
    </>
  );
}

export function Name({ chat, onDone }: { chat: Row; onDone: () => void }) {
  const finish = (title: string) => {
    if (title.trim() && title !== chat.title) rename(chat.id, title.trim());
    onDone();
  };
  return (
    <input
      autoFocus aria-label="Name of the chat" defaultValue={chat.title} onFocus={(e) => e.target.select()} onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') finish(e.currentTarget.value); if (e.key === 'Escape') finish(''); }}
    />
  );
}

export function List({ onOpen, onHide }: { onOpen: () => void; onHide: () => void }) {
  const chats = useKnown((known) => known.chats);
  const isTasks = useKnown((known) => known.isTasks);
  const open = useKnown((known) => (known.isTasks ? undefined : known.chat?.id));
  const [sought, setSought] = useState<string>();
  const [renamed, setRenamed] = useState<string>();
  // One in which a task was done is here until it was seen; after that it is found with the task.
  const found = chats?.filter(({ id, title, isRun, unseen, state = 'idle' }) => (sought?.trim() ? title.toLowerCase().includes(sought.trim().toLowerCase()) : !isRun || unseen || state !== 'idle' || id === open));
  let day: string | undefined;
  return (
    <aside>
      <div className="top">
        <button type="button" className="row" onClick={() => { blank(); onOpen(); }}><Icon name="plus" />New chat</button>
        {sought === undefined
          ? <button type="button" className="row" onClick={() => setSought('')}><Icon name="search" />Search</button>
          : <label className="row"><Icon name="search" /><input autoFocus placeholder="Search" value={sought} onChange={(e) => setSought(e.target.value)} onBlur={() => { if (!sought) setSought(undefined); }} onKeyDown={(e) => { if (e.key === 'Escape') setSought(undefined); }} /></label>}
        <IconButton icon="list" label="Hide the list" onClick={onHide} />
      </div>
      <ul>
        {found?.map((chat) => {
          const isFirst = day !== (day = dayOf(chat.at));
          return [
            isFirst && <li key={day} className="day">{day}</li>,
            <li key={chat.id} className="chat" aria-current={chat.id === open || undefined}>
              {renamed === chat.id ? <Name chat={chat} onDone={() => setRenamed(undefined)} /> : (
                <>
                  <button type="button" className="row" title={chat.title} onClick={() => { openChat(chat.id); onOpen(); }}><span>{chat.title}</span></button>
                  {STATES[chat.state ?? 'idle'] ? <i className={chat.state} title={STATES[chat.state!]} /> : chat.unseen && <i className="unseen" title="There is a new answer" />}
                  <ChatMenu chat={chat} onRename={() => setRenamed(chat.id)} button={(open) => <IconButton icon="more" label={`More about ${chat.title}`} {...open} />} />
                </>
              )}
            </li>,
          ];
        })}
        {found?.length === 0 && <li className="day">{sought ? 'Nothing is found' : 'No chats yet'}</li>}
      </ul>
      <div className="bottom">
        <button type="button" className="row" aria-current={isTasks || undefined} onClick={() => { showTasks(); onOpen(); }}><Icon name="clock" />Tasks</button>
      </div>
    </aside>
  );
}
