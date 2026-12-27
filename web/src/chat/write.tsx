// The place to write: the text, attached files, the commands of Claude Code, the model and its effort.
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, File, LoaderCircle, Paperclip, X } from 'lucide-react';
import { Button } from '@/components/ui/button.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { useChats, useTrouble } from './live.ts';
import { useHere } from './text.tsx';

const EFFORTS: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Highest' };
// A phone has no Shift to hold, so Enter makes a new line there.
const hasKeys = matchMedia('(hover: hover)').matches;

function Choices() {
  const { chats } = useHere();
  const { model, effort, models } = useChats(chats, (known) => known.choices);
  if (!models.length) return null;
  const now = models.find(({ value }) => value === (model || 'default'));
  const efforts = now?.supportedEffortLevels ?? [];
  const title = (text: string) => <div className="px-1.5 pt-1.5 pb-1 text-xs text-muted-foreground">{text}</div>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="xs" title="Model and effort" className="text-muted-foreground" />}>
        {model ? now?.displayName : 'Default model'}{effort && efforts.includes(effort) && ` · ${EFFORTS[effort]}`}<ChevronDown />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        {title('Model')}
        <DropdownMenuRadioGroup value={model} onValueChange={(value) => chats.choose({ model: value })}>
          {models.map(({ value, displayName, description }) => (
            <DropdownMenuRadioItem key={value} closeOnClick value={value === 'default' ? '' : value}><span>{value === 'default' ? 'Default' : displayName}<span className="block text-xs text-muted-foreground">{description}</span></span></DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {efforts.length > 0 && title('Effort')}
        {efforts.length > 0 && (
          <DropdownMenuRadioGroup value={effort} onValueChange={(value) => chats.choose({ effort: value })}>
            {['', ...efforts].map((level) => <DropdownMenuRadioItem key={level} closeOnClick value={level}>{level ? EFFORTS[level] ?? level : 'Default'}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// `isShown` says that it is in view.
export function Write({ isShown }: { isShown: boolean }) {
  const { chats } = useHere();
  const id = useChats(chats, (known) => known.chat?.id ?? '');
  const { text, files } = useChats(chats, (known) => known.drafts[id]) ?? { text: '', files: [] };
  const isWorking = useChats(chats, (known) => !!known.chat && known.chat.state !== 'idle');
  const failed = useChats(chats, (known) => known.notice);
  const notice = useTrouble() ?? failed;
  const isReady = useChats(chats, (known) => known.isReady);
  const commands = useChats(chats, (known) => known.choices.commands);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [at, setAt] = useState(0);
  const [isClosed, setClosed] = useState(false);

  useLayoutEffect(() => {
    field.current!.style.height = 'auto';
    field.current!.style.height = `${field.current!.scrollHeight}px`;
  }, [text, isReady]);
  // Whoever opens a chat, or comes back to it, writes at once, unless the keyboard is needed elsewhere.
  useLayoutEffect(() => {
    if (!hasKeys || !isShown || document.querySelector('[data-dragging], input:focus, [role=menu], [role=dialog], [role=alertdialog]')) return;
    const { value } = field.current!;
    field.current!.focus();
    field.current!.setSelectionRange(value.length, value.length);
  }, [id, isShown, isReady]);

  // The commands that begin with what is written.
  const begun = isClosed ? undefined : /^\/(\S*)$/.exec(text)?.[1].toLowerCase();
  const offered = begun === undefined ? [] : commands.filter(({ name }) => name.toLowerCase().includes(begun))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(begun)) - Number(a.name.toLowerCase().startsWith(begun))).slice(0, 40);
  const take = (n: number) => { chats.draft({ text: `/${offered[n].name} ` }); setAt(0); };

  const canSend = (text.trim() || files.length > 0) && files.every(({ file }) => file);
  const send = () => {
    if (!canSend) return;
    if (/^\/(clear|new|reset)\b/.test(text.trim())) { chats.draft({ text: '' }); return chats.blank(); }
    chats.draft({ text: '', files: [] });
    chats.say(text.trim(), files.map(({ file }) => file!));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (offered.length && step) { e.preventDefault(); return setAt((at + step + offered.length) % offered.length); }
    if (offered.length && e.key === 'Escape') { e.stopPropagation(); return setClosed(true); }
    if (offered.length && (e.key === 'Tab' || (e.key === 'Enter' && text !== `/${offered[at].name}`))) { e.preventDefault(); return take(at); }
    if (e.key === 'Enter' && !e.shiftKey && hasKeys) { e.preventDefault(); send(); }
  };

  return (
    <footer>
      {notice && <p className="notice" role="status">{notice.text}{notice.action && <button type="button" onClick={notice.act}>{notice.action}</button>}</p>}
      <form className="write" hidden={!isReady} onSubmit={(e) => { e.preventDefault(); send(); }}>
        {offered.length > 0 && (
          <ul className="commands" role="listbox" aria-label="Commands">
            {offered.map(({ name, description }, n) => (
              <li key={name} role="option" aria-selected={n === at} ref={n === at ? (row) => row?.scrollIntoView({ block: 'nearest' }) : undefined} onMouseDown={(e) => { e.preventDefault(); take(n); }}><b>/{name}</b><span>{description.split('\n')[0]}</span></li>
            ))}
          </ul>
        )}
        {files.length > 0 && (
          <div className="files">
            {files.map((file) => (
              <span key={file.file ?? file.name} className="chip">{file.file ? <File /> : <LoaderCircle className="animate-spin" />}{file.name}<button type="button" title={`Remove ${file.name}`} aria-label={`Remove ${file.name}`} onClick={() => chats.draft({ files: files.filter((other) => other !== file) })}><X /></button></span>
            ))}
          </div>
        )}
        <textarea
          ref={field} rows={1} placeholder="Write a message" aria-label="Message" value={text} onKeyDown={onKeyDown} onBlur={() => setClosed(true)}
          onChange={(e) => { setClosed(false); setAt(0); chats.draft({ text: e.target.value }); }}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void chats.attach(e.clipboardData.files); } }}
        />
        <div className="bar">
          <Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" title="Attach files" aria-label="Attach files" onClick={() => picker.current!.click()}><Paperclip /></Button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { void chats.attach([...e.target.files!]); e.target.value = ''; }} />
          <Choices />
          {isWorking && <button type="button" className="round stop" title="Stop (Esc)" aria-label="Stop" onClick={() => chats.stop()}><span /></button>}
          {(!isWorking || canSend) && <button type="submit" className="round" title="Send (Enter)" aria-label="Send" disabled={!canSend}><ArrowUp /></button>}
        </div>
      </form>
    </footer>
  );
}
