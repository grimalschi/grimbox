// A page of the box (PG-1), which a program in it makes: a stranger to the hub, in a frame of its own that has all the room.
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { chatsOf, useChats } from '@/chat/live.ts';
import { Loading, Note } from '@/components/page.tsx';
import { SideButtons } from '@/components/sides.tsx';
import { Button } from '@/components/ui/button.tsx';

export function BoxPagePage() {
  const { id, page: name = '' } = useParams();
  const chats = chatsOf(Number(id));
  const page = useChats(chats, (known) => known.page);
  const title = useChats(chats, (known) => known.pages?.find((page) => page.name === name)?.title) ?? name;
  const [loaded, setLoaded] = useState(0);
  const open = () => chats.openPage(name);
  useEffect(() => {
    open();
    return () => chats.leavePage();
  }, [chats, name]);
  const { state = 'starting', address, why, times = 0 } = page ?? {};
  const cover = 'absolute inset-0 overflow-auto bg-background p-6';
  return (
    <div className="relative h-full">
      {address && <iframe key={times} title={title} src={address} className="block size-full" sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads" referrerPolicy="no-referrer" onLoad={() => setLoaded(times)} />}
      {(state === 'starting' || (state === 'open' && loaded !== times)) && <div className={cover} role="status" aria-label="Loading"><Loading /></div>}
      {state === 'asleep' && <button type="button" className={`${cover} text-muted-foreground`} onClick={open}>The box sleeps. <span className="font-medium text-foreground underline underline-offset-4">Wake it up</span></button>}
      {state === 'failed' && <div className={cover}><Note kind="bad" title="The page does not work." action={<Button size="sm" variant="outline" onClick={open}>Try again</Button>}><pre className="mt-2 text-xs whitespace-pre-wrap">{why}</pre></Note></div>}
      <SideButtons />
    </div>
  );
}
