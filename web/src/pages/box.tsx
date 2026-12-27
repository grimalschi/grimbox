// The page of a box, with its panel: its chats, and what it does later, what it is connected to, what was done for it and
// others, and its settings.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, NavLink, useMatch, useNavigate, useParams } from 'react-router';
import { Cable, Clock, RotateCw, ScrollText, Settings } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { ChatList, ROW } from '@/chat/list.tsx';
import { chatsOf, useChats } from '@/chat/live.ts';
import { ChatView } from '@/chat/view.tsx';
import { SignInBar } from '@/components/claude.tsx';
import type { Used } from '@/components/connections.tsx';
import { Field } from '@/components/fields.tsx';
import type { Slot, Webhook } from '@/components/offers.tsx';
import { Empty, Loading, Note, Page } from '@/components/page.tsx';
import { PanelButton, useSides } from '@/components/sides.tsx';
import { RunDot } from '@/components/tag.tsx';
import type { Task } from '@/components/tasks.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { ContainerChoice, type Kind } from '@/pages/box-settings.tsx';

export type Box = {
  id: number; name: string; state: string; error: string | null; needs_signin: boolean; container: Kind; files: { path: string; content: string }[]; env: { name: string; value: string; secret: boolean }[]; idle_s: number;
  sites: string[] | null; mailboxes: { id: number; name: string; address: string; emails: number; last_at: number | null }[];
  published_at: number | null; can_go_back: boolean; connections: Used[]; slots: Slot[]; webhooks: Webhook[]; tasks: Task[];
};

// The box in the address of the page, as it is now.
export const useBox = () => useOp<Box>('box_get', { id: Number(useParams().id) }, { every: 4000 });

// What a box has beside its chats.
const PARTS = [['tasks', 'Tasks', Clock], ['connections', 'Connections', Cable], ['journal', 'Journal', ScrollText], ['settings', 'Settings', Settings]] as const;

// The panel beside the page of a box: its chats, and below them its other parts.
function Panel({ id, box }: { id: number; box?: Box }) {
  const { over, isPutAway, turn } = useSides();
  const hasTrouble = {
    tasks: box?.tasks.some(({ problem, error }) => problem || error),
    connections: box && [...box.connections, ...box.webhooks, ...box.slots.flatMap(({ connections, tools }) => [...connections, ...tools.map(({ problem }) => ({ error: problem }))])].some((it) => it.error || ('signin_needed' in it && it.signin_needed)),
  } as Record<string, boolean | undefined>;
  return (
    <>
      {over === 'panel' && <div className="absolute inset-0 z-10 bg-black/30 lg:hidden" onClick={() => turn('panel')} />}
      <nav aria-label="The box" className={cn('flex w-[232px] shrink-0 flex-col border-r bg-[#fbfbfa] max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-20 max-lg:w-[min(300px,84vw)]', over !== 'panel' && 'max-lg:hidden', isPutAway && 'lg:hidden')}>
        {/* Where the sidebar is hidden, nothing else says which box it is. */}
        <div className="flex h-10 shrink-0 items-center gap-2 px-4 pt-2 font-semibold md:hidden">{box && <RunDot state={box.state} error={box.error} />}<span className="truncate">{box?.name}</span></div>
        <ChatList box={id}><PanelButton isInside /></ChatList>
        <div className="flex shrink-0 flex-col gap-px border-t px-2 py-2">
          {PARTS.map(([part, label, Icon]) => (
            <NavLink key={part} to={`/boxes/${id}/${part}`} className={cn(ROW, 'md:h-[30px]')}>
              <Icon />{label}
              {hasTrouble[part] && <span role="img" aria-label="Something does not work" title="Something does not work" className="ml-auto size-[7px] rounded-full bg-destructive" />}
            </NavLink>
          ))}
        </div>
      </nav>
    </>
  );
}

// `part` is what is open of it.
export function BoxPage({ id, part, children }: { id: number; part: string; children: ReactNode }) {
  const { data: box, error } = useOp<Box>('box_get', { id }, { every: 4000 });
  const title = useChats(chatsOf(id), (known) => known.list?.find((chat) => chat.id === known.chat?.id)?.title);
  const chat = useMatch('/boxes/:id/chats/:chat')?.params.chat;
  const page = useMatch('/boxes/:id/pages/:page')?.params.page;
  const pageTitle = useChats(chatsOf(id), (known) => known.pages?.find(({ name }) => name === page)?.title);
  useEffect(() => {
    localStorage.setItem(LAST, String(id));
    document.title = [page ? pageTitle : part === 'chats' && title, box?.name].filter(Boolean).join(' · ') || 'grimbox';
  }, [part, page, pageTitle, title, box?.name]);
  if (error) return <Page title="Box"><Note kind="bad">{error.message}</Note></Page>;
  return (
    <div className="absolute inset-0 flex bg-background">
      <Panel id={id} box={box} />
      <div className="flex min-w-0 flex-1 flex-col">
        {box?.needs_signin && !box.error && <SignInBar />}
        {box?.error && (
          <div className="max-h-[40%] shrink-0 overflow-y-auto border-b p-3" data-testid="box-error">
            <Note kind="bad" title="The box could not be built or started." action={<Button size="sm" variant="outline" onClick={() => run('box_restart', { id })}><RotateCw />Try again</Button>}>
              <pre className="mt-2 text-xs whitespace-pre-wrap">{box.error}</pre>
            </Note>
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          <ChatView box={id} asked={chat} isShown={part === 'chats'} />
          {part !== 'chats' && <div className="absolute inset-0">{children}</div>}
        </div>
      </div>
    </div>
  );
}

// ---------- the first one, and a new one ----------

const LAST = 'last-box';

// The hub opens with the box that was open last. One that is made while this page is there is opened by whoever makes it.
export function LastBox() {
  const { data, error } = useOp<{ id: number }[]>('box_list');
  const first = useRef(data);
  const boxes = first.current ??= data;
  if (error) return <Page title="Boxes"><Note kind="bad">{error.message}</Note></Page>;
  if (!boxes) return <Loading />;
  const last = boxes.find(({ id }) => String(id) === localStorage.getItem(LAST)) ?? boxes[0];
  return last ? <Navigate to={`/boxes/${last.id}`} replace /> : <Page title="Boxes"><Empty title="No boxes yet">A box is a folder with everything that belongs to one piece of work, and a container in which Claude works in it. Make the first one with the plus above.</Empty></Page>;
}

export function NewBox({ folder, onClose }: { folder: number | null; onClose: () => void }) {
  const [name, setName] = useState('');
  const [container, setContainer] = useState<Kind>('standard');
  const navigate = useNavigate();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // One of your own is written in the settings of the box, and built when it is saved there.
    const isOwn = container === 'own';
    const created = await run<{ id: number }>('box_create', { name, container: isOwn ? 'standard' : container });
    if (!created) return;
    if (folder) await run('box_move', { id: created.id, folder_id: folder }, undefined, 'folder_list');
    onClose();
    if (isOwn) navigate(`/boxes/${created.id}/settings`, { state: { isOwn } }); else navigate(`/boxes/${created.id}`);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>New box</DialogTitle>
            <DialogDescription>A folder for one piece of work, and a container in which Claude works in it. Tell it in the first chat what it is for.</DialogDescription>
          </DialogHeader>
          <Field label="Name"><Input name="box-name" autoFocus required placeholder="Assistant" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Container" group hint="You can change it later."><ContainerChoice value={container} onChange={setContainer} /></Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">Create box</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
