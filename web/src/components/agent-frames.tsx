// The interfaces of the agents, each in a frame that keeps it apart from the pages of the hub. One that the
// admin leaves stays open for a while, so that whoever is back soon finds it as it was.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMatch } from 'react-router';
import { knowOp, queryClient, useOp } from '@/lib/api.ts';
import { giveKeyboard, takeKeyboard } from '@/lib/keyboard.ts';
import { cn } from '@/lib/utils.ts';
import { SignInBar } from '@/components/claude.tsx';
import { Note } from '@/components/page.tsx';

const KEPT_MS = 30_000;

const addressOf = (id: number) => ({ kind: 'agent_address', id });

// A page that is loaded at an agent has the address of the agent with it (`sendPage` of the hub).
const { openAgent } = window as { openAgent?: { id: number; address: string } };
if (openAgent) knowOp('secret_show', addressOf(openAgent.id), { value: openAgent.address });

const SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';

let opened = 0;

// The agents whose interfaces are open, in the order in which they were opened: a frame that is moved in the
// page is loaded again. Closing the one that is shown opens it anew.
export function useOpenAgents() {
  const shown = useMatch('/agents/:id')?.params.id;
  const [open, setOpen] = useState<{ id: string; key: number }[]>([]);
  if (shown && !open.some(({ id }) => id === shown)) setOpen([...open, { id: shown, key: ++opened }]);
  return { shown, open, close: (id: number) => setOpen((now) => now.filter((it) => Number(it.id) !== id)) };
}

export function AgentFrames({ shown, open, close }: ReturnType<typeof useOpenAgents>) {
  const isAnyLeft = open.some(({ id }) => id !== shown);
  const { data: agents } = useOp<any[]>('agent_list', undefined, { every: isAnyLeft ? 2000 : undefined });
  return open.map(({ id, key }) => (
    <AgentFrame key={key} id={Number(id)} agent={agents?.find((a) => a.id === Number(id))} isShown={id === shown} onClose={() => close(Number(id))} />
  ));
}

// `agent` is what the list says of it.
function AgentFrame({ id, agent, isShown, onClose }: { id: number; agent?: any; isShown: boolean; onClose: () => void }) {
  // The frame does not wait for the list.
  const { data: address, error } = useOp<{ value: string }>('secret_show', addressOf(id), { every: 10_000 });
  const frame = useRef<HTMLIFrameElement>(null);

  // The page in the frame is told whether it is hidden. An interface that knows what that means answers, and so
  // does a page that the hub shows while there is no interface.
  const [content, setContent] = useState<'nothing' | 'interface' | 'aware interface'>('nothing');
  const tell = () => frame.current?.contentWindow?.postMessage({ hidden: !isShown }, '*');
  useEffect(() => {
    const hear = ({ source, data }: MessageEvent) => {
      if (source !== frame.current?.contentWindow) return;
      if (data?.understood) setContent('aware interface');
      if (data?.standIn) setContent('nothing');
    };
    addEventListener('message', hear);
    return () => removeEventListener('message', hear);
  }, []);

  // A hidden frame would keep the keyboard, and what is typed would go to an agent that nobody sees. It is taken
  // from it before another gets it.
  useLayoutEffect(() => { if (!isShown && frame.current && document.activeElement === frame.current) takeKeyboard(frame.current); }, [isShown]);
  // Whether the list has been read since the interface was left.
  const [isFresh, setFresh] = useState(false);
  useEffect(() => {
    if (isShown) giveKeyboard(frame.current);
    tell();
    if (isShown) return;
    let isLeft = true;
    void queryClient.invalidateQueries({ queryKey: ['agent_list'] }).then(() => { if (isLeft) setFresh(true); });
    const end = setTimeout(onClose, KEPT_MS);
    return () => { isLeft = false; setFresh(false); clearTimeout(end); };
  }, [isShown]);
  // An interface that does not know that it is hidden would take what the agent says meanwhile for seen.
  const isGone = !agent || agent.state === 'terminal' || (agent.at_work && content !== 'aware interface');
  const isOver = !isShown && (content === 'nothing' || (isFresh && isGone));
  useEffect(() => { if (isOver) onClose(); }, [isOver]);

  return (
    <div className={cn('absolute inset-0 flex flex-col', !isShown && 'invisible')}>
      {error && <div className="p-4"><Note kind="bad">{error.message}</Note></div>}
      {/* Another key closes its dialog when the page is left. */}
      {!error && agent?.needs_signin && <SignInBar key={String(isShown)} />}
      {!error && address && (
        <iframe
          ref={frame}
          title={agent?.name ?? 'Agent'}
          src={address.value}
          className="block min-h-0 w-full flex-1"
          // At a name of its own the interface is a stranger to the hub anyway, and may use the browser's storage.
          sandbox={new URL(address.value).origin === location.origin ? SANDBOX : `${SANDBOX} allow-same-origin`}
          allow="clipboard-write"
          onLoad={() => {
            setContent('interface');
            tell();
            if (isShown) giveKeyboard(frame.current);
          }}
        />
      )}
    </div>
  );
}
