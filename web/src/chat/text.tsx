// What Claude writes, as it is meant. It is shown as text and never as code of the page (CH-12).
import { createContext, memo, useContext, useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { CopyButton } from '@/components/fields.tsx';
import type { BoxChats } from './live.ts';

// The chats that are shown, and what opens one of the files of their box beside them.
export const Here = createContext<{ chats: BoxChats; openFile: (name: string) => void }>(undefined!);
export const useHere = () => useContext(Here);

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

// Of the names in it, those in `files` open a file. In a chat a new line is meant as one; in a file it may only be
// there because the lines are kept short.
export const Text = memo(function Text({ text, files = [], onFile, isFile = false }: { text: string; files?: string[]; onFile?: (name: string) => void; isFile?: boolean }) {
  const { chats, openFile } = useHere();
  const highlighted = useHighlight(text.includes('```'));
  const file = (name: string, shown: ReactNode) => <button type="button" className="file" onClick={() => (onFile ?? openFile)(name)}>{shown}</button>;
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
          img: ({ src = '', alt }) => (files.includes(String(src)) ? <img src={chats.addressOf(String(src))} alt={alt} /> : <a href={String(src)} target="_blank" rel="noreferrer">{alt || String(src)}</a>),
          pre: ({ children }) => {
            const { className = '' } = (children as any).props;
            return (
              <div className="code">
                <div><span>{/language-(\S+)/.exec(className)?.[1]}</span><CopyButton text={textOf(children).trimEnd()} /></div>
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
