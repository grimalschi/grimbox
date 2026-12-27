// The chats of a box in its panel, and what can be done with one of them.
import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { NavLink, useMatch, useNavigate } from 'react-router';
import { AppWindow, Ellipsis, Pencil, Plus, Search, Split, Trash2 } from 'lucide-react';
import { spanOf } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { useConfirm } from '@/components/confirm.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { addressOf, chatsOf, pageAddressOf, useChats, type Row } from './live.ts';

// The look of what stands in the panel.
export const ROW = 'flex h-7 w-full min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-left text-[13.5px] transition-colors hover:bg-secondary aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium max-md:h-9 [&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground';
const HEADING = 'px-2 pt-2.5 pb-1 text-xs text-faint';
const DOTS = { working: ['bg-primary animate-pulse', 'Working'], asking: ['bg-[#d9730d]', 'Waits for your answer'], unseen: ['bg-primary', 'There is a new answer'] } as const;

// `button` opens the menu.
export function ChatMenu({ box, chat: { id, title }, button, align, onRename }: { box: number; chat: Row; button: ReactElement; align: 'start' | 'end'; onRename: () => void }) {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const fork = () => { navigate(addressOf(box, id)); chatsOf(box).fork(id); };
  const remove = async () => { if (await confirm({ title: `Delete “${title}”?`, description: 'The chat cannot be brought back.', action: 'Delete' })) chatsOf(box).remove(id); };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={button} />
      <DropdownMenuContent align={align} className="w-36">
        <DropdownMenuItem onClick={onRename}><Pencil />Rename</DropdownMenuItem>
        <DropdownMenuItem onClick={fork}><Split />Fork</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={remove}><Trash2 />Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The name of a chat while it is changed. It counts as soon as one goes on, and Escape leaves it as it was.
export function ChatName({ box, chat: { id, title }, onDone }: { box: number; chat: Row; onDone: () => void }) {
  const finish = (name: string) => {
    if (name.trim() && name.trim() !== title) chatsOf(box).rename(id, name.trim());
    onDone();
  };
  return (
    <input
      autoFocus aria-label="Name of the chat" defaultValue={title} className="h-6 w-full min-w-0 rounded-[5px] bg-background px-1.5 ring-2 ring-ring/60 outline-none ring-inset max-md:h-8 max-md:text-base"
      onFocus={(e) => e.target.select()} onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') { e.preventDefault(); onDone(); }
      }}
    />
  );
}

// The pages of the box, above its chats.
function Pages({ box }: { box: number }) {
  const pages = useChats(chatsOf(box), (known) => known.pages);
  if (!pages?.length) return null;
  return (
    <section aria-label="Pages" className="flex flex-col gap-px">
      <h2 className={HEADING}>Pages</h2>
      {pages.map(({ name, title }) => <NavLink key={name} to={pageAddressOf(box, name)} title={title} className={ROW}><AppWindow /><span className="flex-1 truncate">{title}</span></NavLink>)}
    </section>
  );
}

function ChatRow({ box, chat }: { box: number; chat: Row }) {
  const { id, title, state = 'idle', unseen } = chat;
  const [isRenamed, setRenamed] = useState(false);
  if (isRenamed) return <div className={cn(ROW, 'px-0.5 hover:bg-transparent')}><ChatName box={box} chat={chat} onDone={() => setRenamed(false)} /></div>;
  const dot = state !== 'idle' ? DOTS[state] : unseen ? DOTS.unseen : undefined;
  return (
    <div className="group/chat relative" data-testid="chat">
      <NavLink to={addressOf(box, id)} title={title} className={cn(ROW, 'group-hover/chat:bg-secondary group-hover/chat:pr-8 group-has-focus-visible/chat:pr-8 group-has-data-popup-open/chat:pr-8 group-hover/chat:aria-[current=page]:bg-sidebar-accent pointer-coarse:aria-[current=page]:pr-8')}>
        <span className="flex-1 truncate">{title}</span>
        {dot && <span role="img" aria-label={dot[1]} title={dot[1]} className={cn('size-[7px] shrink-0 rounded-full group-hover/chat:hidden group-has-data-popup-open/chat:hidden', dot[0])} />}
      </NavLink>
      <ChatMenu box={box} chat={chat} align="end" onRename={() => setRenamed(true)} button={(
        <button type="button" aria-label={`More about ${title}`} className="absolute inset-y-0 right-0.5 my-auto grid size-6 place-items-center rounded-[5px] text-muted-foreground opacity-0 outline-none group-hover/chat:opacity-100 group-has-focus-visible/chat:opacity-100 hover:bg-foreground/8 hover:text-foreground data-popup-open:opacity-100 pointer-coarse:group-has-aria-[current=page]/chat:opacity-100">
          <Ellipsis className="size-4" />
        </button>
      )} />
    </div>
  );
}

// A box can have thousands of them. So many are drawn at first, and as many more whenever one comes near the end.
const AT_ONCE = 100;

// `children` stands beside the beginning of a new chat.
export function ChatList({ box, children }: { box: number; children: ReactNode }) {
  const list = useChats(chatsOf(box), (known) => known.list);
  const open = useMatch('/boxes/:id/chats/:chat')?.params.chat;
  const [sought, setSought] = useState<string>();
  const [drawn, setDrawn] = useState(AT_ONCE);
  const rows = useRef<HTMLDivElement>(null);
  // What is found is seen from the first one on.
  const seek = (sought?: string) => { setSought(sought); setDrawn(AT_ONCE); rows.current!.scrollTop = 0; };
  const text = sought?.trim().toLowerCase();
  // One in which a task was done is here until it was seen; after that it is found with the task.
  const found = list?.filter(({ id, title, isRun, unseen, state = 'idle' }) => (text ? title.toLowerCase().includes(text) : !isRun || unseen || state !== 'idle' || id === open));
  return (
    <>
      <div className="flex shrink-0 flex-col gap-px px-2 pt-2 pb-0.5">
        <div className="flex items-center gap-1"><NavLink to={addressOf(box)} className={cn(ROW, 'w-auto flex-1')}><Plus />New chat</NavLink>{children}</div>
        {sought === undefined ? <button type="button" className={ROW} onClick={() => setSought('')}><Search />Search</button> : (
          <label className={cn(ROW, 'hover:bg-transparent')}>
            <Search />
            <input
              autoFocus aria-label="Search the chats" placeholder="Search" value={sought} className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint max-md:text-base"
              onChange={(e) => seek(e.target.value)} onBlur={() => { if (!text) setSought(undefined); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); seek(); } }}
            />
          </label>
        )}
      </div>
      <div
        ref={rows} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" data-testid="chats"
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => { if (found && drawn < found.length && scrollHeight - scrollTop - clientHeight < 1000) setDrawn(drawn + AT_ONCE); }}
      >
        {!text && <Pages box={box} />}
        {[...Map.groupBy(found?.slice(0, drawn) ?? [], ({ at }) => spanOf(at))].map(([span, chats]) => (
          <section key={span} className="flex flex-col gap-px">
            <h2 className={HEADING}>{span}</h2>
            {chats.map((chat) => <ChatRow key={chat.id} box={box} chat={chat} />)}
          </section>
        ))}
        {!found && <div className="flex animate-pulse flex-col gap-4 px-2 pt-4" role="status" aria-label="Loading">{['w-4/5', 'w-3/5', 'w-2/3'].map((wide) => <i key={wide} className={cn('h-3 rounded bg-sidebar-accent', wide)} />)}</div>}
        {found?.length === 0 && <p className="px-2 pt-2.5 text-xs text-faint">{text ? 'Nothing is found' : 'No chats yet'}</p>}
      </div>
    </>
  );
}
