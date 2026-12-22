// The files of the agent beside the conversation: a folder, or one file as it is meant to be seen.
import { useEffect, useState } from 'react';
import { Icon } from './icons';
import { IconButton, Text } from './parts';
import { addressOf } from './state';

const up = (name: string) => name.split('/').slice(0, -1).join('/') || (name.startsWith('/') ? '/' : '.');
const nameOf = (name: string) => name.split('/').at(-1)!;
const typeOf = (name: string) => /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? '';
const LONGEST = 500_000;

function Folder({ name, onOpen }: { name: string; onOpen: (name: string) => void }) {
  const [entries, setEntries] = useState<{ name: string; isFolder: boolean }[]>();
  useEffect(() => { void fetch(`folder?name=${encodeURIComponent(name)}`).then(async (reply) => setEntries(reply.ok ? await reply.json() : [])); }, [name]);
  if (entries?.length === 0) return <p className="dim">There is nothing here.</p>;
  return (
    <ul className="folder">
      {entries?.map((entry) => (
        <li key={entry.name}><button type="button" className="row" onClick={() => onOpen(`${name === '.' ? '' : `${name}/`}${entry.name}${entry.isFolder ? '/' : ''}`)}><Icon name={entry.isFolder ? 'folder' : 'file'} /><span>{entry.name}</span></button></li>
      ))}
    </ul>
  );
}

// A web page may be from a stranger. It runs apart from this page, and from an address that does not
// tell where the agent is: whoever knows that can command the agent.
function WebPage({ name, text }: { name: string; text: string }) {
  const [address, setAddress] = useState<string>();
  useEffect(() => {
    const own = URL.createObjectURL(new Blob([text], { type: 'text/html' }));
    setAddress(own);
    return () => URL.revokeObjectURL(own);
  }, [text]);
  return <iframe title={nameOf(name)} src={address} sandbox="allow-scripts allow-popups" referrerPolicy="no-referrer" />;
}

function File({ name, onOpen }: { name: string; onOpen: (name: string) => void }) {
  const type = typeOf(name);
  const isText = !/^(png|jpe?g|gif|webp|avif|svg|mp4|webm|mov|mp3|m4a|wav|ogg|pdf|docx?|xlsx?|pptx?|zip|gz|tar|7z|woff2?|ttf|sqlite|db)$/.test(type);
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (isText) void fetch(addressOf(name)).then(async (reply) => setText(reply.ok ? await reply.text() : 'The file cannot be read.'));
  }, [name]);
  if (/^(png|jpe?g|gif|webp|avif|svg)$/.test(type)) return <img src={addressOf(name)} alt={nameOf(name)} />;
  if (/^(mp4|webm|mov)$/.test(type)) return <video src={addressOf(name)} controls />;
  if (/^(mp3|m4a|wav|ogg)$/.test(type)) return <audio src={addressOf(name)} controls />;
  if (!isText || text?.includes('\0')) return <p className="dim">This kind of file cannot be shown here. You can download it.</p>;
  if (text === undefined) return null;
  if (/^html?$/.test(type)) return <WebPage name={name} text={text} />;
  if (text.length > LONGEST) return <pre>{text.slice(0, LONGEST)}{'\n… The file is longer. Download it to see the rest.'}</pre>;
  // Links in a text lead from the folder that it is in.
  const linked = [...text.matchAll(/\]\((?!\w+:|#)([^)\s]+)/g)].map(([, link]) => link);
  if (/^(md|markdown)$/.test(type)) return <Text isFile text={text} files={linked} onFile={(link) => onOpen(link.startsWith('/') ? link : `${up(name)}/${link}`)} />;
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([marks]) => marks.length + 1)));
  return <Text text={`${fence}${type || 'text'}\n${text}\n${fence}`} />;
}

export function Files({ name, onOpen, onClose }: { name: string; onOpen: (name: string) => void; onClose: () => void }) {
  const isFolder = name === '.' || name.endsWith('/');
  const shown = name.replace(/\/$/, '').replace(/^\/workspace\/?/, '') || '.';
  return (
    <div className="panel" role="complementary" aria-label="Files">
      <header>
        {shown !== '.' && <IconButton icon="folder" label="To its folder" onClick={() => onOpen(up(shown) === '.' ? '.' : `${up(shown)}/`)} />}
        <h1 title={shown}>{shown === '.' ? 'Files' : shown}</h1>
        {!isFolder && <a className="icon" title="Download" aria-label="Download" href={addressOf(name, true)} download><Icon name="download" /></a>}
        <IconButton icon="close" label="Close the files" onClick={onClose} />
      </header>
      <div className="content">{isFolder ? <Folder key={shown} name={shown} onOpen={onOpen} /> : <File key={name} name={name} onOpen={onOpen} />}</div>
    </div>
  );
}
