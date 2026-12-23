// Small parts that are used in several places.
import { memo, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { Icon, type IconName } from './icons';
import { addressOf } from './state';

export function IconButton({ icon, label, ...rest }: { icon: IconName; label: string } & ComponentProps<'button'>) {
  return <button type="button" className="icon" title={label} aria-label={label} {...rest}><Icon name={icon} /></button>;
}

// A button that opens a menu beside it. What is chosen in the menu closes it.
export function Menu({ button, children }: { button: (open: { popoverTarget: string }) => ReactNode; children: ReactNode }) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const place = (e: React.ToggleEvent) => {
    if (e.newState !== 'open') return;
    const near = document.querySelector(`[popovertarget="${id}"]`)!.getBoundingClientRect();
    const { offsetWidth, offsetHeight, style } = menu.current!;
    style.left = `${Math.max(8, Math.min(near.left, innerWidth - offsetWidth - 8))}px`;
    style.top = `${near.bottom + 4 + offsetHeight < innerHeight ? near.bottom + 4 : near.top - offsetHeight - 4}px`;
  };
  return (
    <>
      {button({ popoverTarget: id })}
      <div ref={menu} id={id} popover="auto" className="menu" onToggle={place} onClick={() => menu.current?.hidePopover()}>{children}</div>
    </>
  );
}

export function Copy({ text }: { text: string }) {
  const [isDone, setDone] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text).catch(() => {
      // A browser may keep the clipboard from a page in a frame, but not from what is selected in it.
      const area = Object.assign(document.createElement('textarea'), { value: text });
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    });
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return <IconButton icon={isDone ? 'check' : 'copy'} label={isDone ? 'Copied' : 'Copy'} onClick={copy} />;
}

const textOf = (node: any): string => (typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : '');
// A short text in a table, such as a sum or a name, stays on one line.
const cell = (children: ReactNode) => (textOf(children).length <= 24 ? 'short' : undefined);
// What colours code is large, so it is loaded only when there is code to be shown.
let highlight: ComponentProps<typeof Markdown>['rehypePlugins'];
function useHighlight(hasCode: boolean) {
  const [plugins, setPlugins] = useState(highlight);
  useEffect(() => {
    if (hasCode && !plugins) void import('rehype-highlight').then(({ default: plugin }) => setPlugins(highlight ??= [[plugin, { detect: false }]]));
  }, [hasCode, plugins]);
  return plugins;
}
const [IN_CHAT, IN_FILE] = [[remarkGfm, remarkBreaks], [remarkGfm]];

// A text as it is meant. Of the names in it, those in `files` open a file. In a chat a new line is
// meant as one; in a file it may only be there because the lines are kept short.
export const Text = memo(function Text({ text, files = [], onFile, isFile = false }: { text: string; files?: string[]; onFile?: (name: string) => void; isFile?: boolean }) {
  const highlighted = useHighlight(text.includes('```'));
  const file = (name: string, shown: ReactNode) => <button type="button" className="file" onClick={() => onFile?.(name)}>{shown}</button>;
  return (
    <div className="text">
      <Markdown
        remarkPlugins={isFile ? IN_FILE : IN_CHAT}
        rehypePlugins={highlighted}
        urlTransform={(url) => (/^(https?:|mailto:|#)/.test(url) || files.includes(url) ? url : '')}
        components={{
          a: ({ href = '', children }) => (files.includes(href) ? file(href, children) : <a href={href} target="_blank" rel="noreferrer">{children}</a>),
          code: ({ className, children }) => {
            const name = String(children);
            return !className && files.includes(name) ? file(name, name) : <code className={className}>{children}</code>;
          },
          // Pictures from elsewhere are not loaded: the address of one can carry away what is said here.
          img: ({ src = '', alt }) => (files.includes(String(src)) ? <img src={addressOf(String(src))} alt={alt} /> : <a href={String(src)} target="_blank" rel="noreferrer">{alt || String(src)}</a>),
          pre: ({ children }) => {
            const { className = '' } = (children as any).props;
            return (
              <div className="code">
                <div><span>{/language-(\S+)/.exec(className)?.[1]}</span><Copy text={textOf(children).trimEnd()} /></div>
                <pre>{children}</pre>
              </div>
            );
          },
          th: ({ children, style }) => <th className={cell(children)} style={style}>{children}</th>,
          td: ({ children, style }) => <td className={cell(children)} style={style}>{children}</td>,
          table: ({ children }) => <div className="table"><table>{children}</table></div>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});
