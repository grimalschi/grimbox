// The files of the box beside the conversation: a folder, or one file as it is meant to be seen.
import { useEffect, useState } from 'react';
import { Download, File as FileIcon, Folder as FolderIcon, FolderUp, X } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button.tsx';
import { cn } from '@/lib/utils.ts';
import { Coming } from './talk.tsx';
import { Text, useHere } from './text.tsx';

const up = (name: string) => name.split('/').slice(0, -1).join('/') || (name.startsWith('/') ? '/' : '.');
const nameOf = (name: string) => name.split('/').at(-1)!;
const typeOf = (name: string) => /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? '';
const LONGEST = 500_000;

function Folder({ name }: { name: string }) {
  const { chats, openFile } = useHere();
  const [entries, setEntries] = useState<{ name: string; isFolder: boolean }[]>();
  useEffect(() => { void fetch(`/api/files/${chats.box}/folder?name=${encodeURIComponent(name)}`).then(async (reply) => setEntries(reply.ok ? await reply.json() : [])); }, [name]);
  if (!entries) return <Coming />;
  if (!entries.length) return <p className="dim">There is nothing here.</p>;
  return (
    <ul className="folder">
      {entries.map((entry) => (
        <li key={entry.name}><button type="button" onClick={() => openFile(`${name === '.' ? '' : `${name}/`}${entry.name}${entry.isFolder ? '/' : ''}`)}>{entry.isFolder ? <FolderIcon /> : <FileIcon />}<span>{entry.name}</span></button></li>
      ))}
    </ul>
  );
}

function File({ name }: { name: string }) {
  const { chats, openFile } = useHere();
  const type = typeOf(name);
  const isText = !/^(png|jpe?g|gif|webp|avif|svg|mp4|webm|mov|mp3|m4a|wav|ogg|pdf|docx?|xlsx?|pptx?|zip|gz|tar|7z|woff2?|ttf|sqlite|db)$/.test(type);
  const isWeb = /^html?$/.test(type);
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (isText && !isWeb) void fetch(chats.addressOf(name)).then(async (reply) => setText(reply.ok ? await reply.text() : 'The file cannot be read.'));
  }, [name]);
  // It may be from a stranger, so it is at work apart from this page.
  if (isWeb) return <iframe title={nameOf(name)} src={chats.addressOf(name, 'run')} sandbox="allow-scripts allow-popups" referrerPolicy="no-referrer" />;
  if (/^(png|jpe?g|gif|webp|avif|svg)$/.test(type)) return <img src={chats.addressOf(name)} alt={nameOf(name)} />;
  if (/^(mp4|webm|mov)$/.test(type)) return <video src={chats.addressOf(name)} controls />;
  if (/^(mp3|m4a|wav|ogg)$/.test(type)) return <audio src={chats.addressOf(name)} controls />;
  if (!isText || text?.includes('\0')) return <p className="dim">This kind of file cannot be shown here. You can download it.</p>;
  if (text === undefined) return <Coming />;
  if (text.length > LONGEST) return <pre>{text.slice(0, LONGEST)}{'\n… The file is longer. Download it to see the rest.'}</pre>;
  // Links in a text lead from the folder that it is in.
  const linked = [...text.matchAll(/\]\((?!\w+:|#)([^)\s]+)/g)].map(([, link]) => link);
  if (/^(md|markdown)$/.test(type)) return <Text isFile text={text} files={linked} onFile={(link) => openFile(link.startsWith('/') ? link : `${up(name)}/${link}`)} />;
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([marks]) => marks.length + 1)));
  return <Text text={`${fence}${type || 'text'}\n${text}\n${fence}`} />;
}

export function Files({ name, onClose }: { name: string; onClose: () => void }) {
  const { chats, openFile } = useHere();
  const isFolder = name === '.' || name.endsWith('/');
  const shown = name.replace(/\/$/, '').replace(/^\/workspace\/?/, '') || '.';
  const small = { variant: 'ghost', size: 'icon-sm' } as const;
  return (
    <div className="panel" role="complementary" aria-label="Files">
      <header>
        {shown !== '.' && <Button {...small} title="To its folder" aria-label="To its folder" onClick={() => openFile(up(shown) === '.' ? '.' : `${up(shown)}/`)}><FolderUp /></Button>}
        <h2 title={shown}>{shown === '.' ? 'Files' : shown}</h2>
        {!isFolder && <a className={cn(buttonVariants(small), 'text-inherit')} title="Download" aria-label="Download" href={chats.addressOf(name, 'download')} download><Download /></a>}
        <Button {...small} title="Close the files" aria-label="Close the files" onClick={onClose}><X /></Button>
      </header>
      <div className="content">{isFolder ? <Folder key={shown} name={shown} /> : <File key={name} name={name} />}</div>
    </div>
  );
}
