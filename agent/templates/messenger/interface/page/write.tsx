// The place to write: the text, attached files, the commands of Claude Code, the model and its effort.
import { useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { IconButton, Menu } from './parts';
import { attach, blank, choose, draft, say, signIn, stop, useKnown } from './state';
import { SignInCard } from './talk';

const EFFORTS: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Highest' };
// A phone has no Shift to hold, so Enter makes a new line there.
const hasKeys = matchMedia('(hover: hover)').matches;

function Choices() {
  const { model, effort, models } = useKnown((known) => known.offers);
  if (!models.length) return null;
  const now = models.find(({ value }) => value === (model || 'default'));
  const efforts = now?.supportedEffortLevels ?? [];
  return (
    <Menu button={(open) => <button type="button" className="choice" title="Model and effort" {...open}>{model ? now?.displayName : 'Default model'}{effort && efforts.includes(effort) && ` · ${EFFORTS[effort]}`}<Icon name="chevron" /></button>}>
      <h2>Model</h2>
      {models.map(({ value, displayName, description }) => {
        const own = value === 'default' ? '' : value;
        return <button key={value} type="button" aria-pressed={model === own} onClick={() => choose({ model: own })}><span>{own ? displayName : 'Default'}<small>{description}</small></span>{model === own && <Icon name="check" />}</button>;
      })}
      {efforts.length > 0 && <h2>Effort</h2>}
      {efforts.length > 0 && ['', ...efforts].map((level) => <button key={level} type="button" aria-pressed={effort === level} onClick={() => choose({ effort: level })}><span>{level ? EFFORTS[level] ?? level : 'Default'}</span>{effort === level && <Icon name="check" />}</button>)}
    </Menu>
  );
}

export function Write() {
  const id = useKnown((known) => known.chat?.id ?? '');
  const { text, files } = useKnown((known) => known.drafts[id]) ?? { text: '', files: [] };
  const isWorking = useKnown((known) => !!known.chat && known.chat.state !== 'idle');
  const notice = useKnown((known) => known.notice);
  const isReady = useKnown((known) => known.isReady);
  // Somebody asked to sign in, although the agent is signed in.
  const isSigningIn = useKnown((known) => !!known.signIn && !known.signIn.done && ![...known.chat?.items.values() ?? []].at(-1)?.signIn);
  const commands = useKnown((known) => known.offers.commands);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [at, setAt] = useState(0);
  const [isClosed, setClosed] = useState(false);

  useLayoutEffect(() => {
    field.current!.style.height = 'auto';
    field.current!.style.height = `${field.current!.scrollHeight}px`;
  }, [text, isReady]);
  useLayoutEffect(() => { if (hasKeys) field.current!.focus(); }, [id]);

  // The commands that begin with what is written.
  const begun = isClosed ? undefined : /^\/(\S*)$/.exec(text)?.[1].toLowerCase();
  const offered = begun === undefined ? [] : commands.filter(({ name }) => name.toLowerCase().includes(begun))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(begun)) - Number(a.name.toLowerCase().startsWith(begun))).slice(0, 40);
  const take = (n: number) => { draft({ text: `/${offered[n].name} ` }); setAt(0); };

  const canSend = (text.trim() || files.length > 0) && files.every(({ file }) => file);
  const send = () => {
    if (!canSend) return;
    if (/^\/(clear|new|reset)\b/.test(text.trim())) { draft({ text: '' }); return blank(); }
    if (text.trim() === '/login') { draft({ text: '' }); return signIn(); }
    draft({ text: '', files: [] });
    say(text.trim(), files.map(({ file }) => file!));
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
      {isSigningIn && <SignInCard />}
      <form className="write" hidden={!isReady} onSubmit={(e) => { e.preventDefault(); send(); }}>
        {offered.length > 0 && (
          <ul className="menu" role="listbox" aria-label="Commands">
            {offered.map(({ name, description }, n) => (
              <li key={name} role="option" aria-selected={n === at} ref={n === at ? (row) => row?.scrollIntoView({ block: 'nearest' }) : undefined} onMouseDown={(e) => { e.preventDefault(); take(n); }}><b>/{name}</b><span>{description.split('\n')[0]}</span></li>
            ))}
          </ul>
        )}
        {files.length > 0 && (
          <div className="files">
            {files.map((file) => (
              <span key={file.file ?? file.name} className="chip"><Icon name="file" />{file.name}{!file.file && <i className="working" />}<IconButton icon="close" label={`Remove ${file.name}`} onClick={() => draft({ files: files.filter((other) => other !== file) })} /></span>
            ))}
          </div>
        )}
        <textarea
          ref={field} rows={1} placeholder="Write a message" aria-label="Message" value={text} onKeyDown={onKeyDown} onBlur={() => setClosed(true)}
          onChange={(e) => { setClosed(false); setAt(0); draft({ text: e.target.value }); }}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void attach(e.clipboardData.files); } }}
        />
        <div className="bar">
          <IconButton icon="attach" label="Attach files" onClick={() => picker.current!.click()} />
          <input ref={picker} type="file" multiple hidden onChange={(e) => { void attach([...e.target.files!]); e.target.value = ''; }} />
          <Choices />
          {isWorking && <button type="button" className="round stop" title="Stop (Esc)" aria-label="Stop" onClick={stop}><span /></button>}
          {(!isWorking || canSend) && <button type="submit" className="round" title="Send (Enter)" aria-label="Send" disabled={!canSend}><Icon name="up" /></button>}
        </div>
      </form>
    </footer>
  );
}
