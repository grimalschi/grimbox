// An editor for the code and the structured text the admin writes: Python, JSON, a Dockerfile.
import CodeMirror from '@uiw/react-codemirror';
import { python } from '@codemirror/lang-python';
import { json } from '@codemirror/lang-json';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { javascript } from '@codemirror/legacy-modes/mode/javascript';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { cn } from '@/lib/utils.ts';

const LANGUAGES = {
  python: () => python(),
  json: () => json(),
  dockerfile: () => StreamLanguage.define(dockerFile),
  javascript: () => StreamLanguage.define(javascript),
  shell: () => StreamLanguage.define(shell),
  text: () => [],
};

export type Language = keyof typeof LANGUAGES;

// The language of a file, by its name.
export function languageOf(path: string): Language {
  const name = path.split('/').pop() ?? '';
  if (/^Dockerfile/i.test(name)) return 'dockerfile';
  if (/\.py$/.test(name)) return 'python';
  if (/\.json$/.test(name)) return 'json';
  if (/\.(m?js|ts)$/.test(name)) return 'javascript';
  if (/\.sh$/.test(name)) return 'shell';
  return 'text';
}

// Quiet colours that sit well on the page.
const colours = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword], color: '#8259a3' },
  { tag: [tags.string, tags.special(tags.string)], color: '#3d7858' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#c4680f' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#a4a39f', fontStyle: 'italic' },
  { tag: [tags.propertyName, tags.variableName, tags.name], color: '#37352f' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#2f7299' },
  { tag: [tags.punctuation, tags.bracket, tags.separator, tags.operator], color: '#787774' },
]));

const look = EditorView.theme({
  '&': { fontSize: '13px', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': { fontFamily: 'var(--font-mono)', padding: '10px 0' },
  '.cm-line': { padding: '0 12px' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--faint)' },
  '.cm-placeholder': { color: 'var(--faint)' },
});

export function CodeEditor({ value, onChange, language = 'text', placeholder, name, minHeight = '96px', maxHeight = '420px', lineNumbers, className }: {
  value: string;
  onChange: (value: string) => void;
  language?: Language;
  placeholder?: string;
  name?: string;
  minHeight?: string;
  maxHeight?: string;
  lineNumbers?: boolean;
  className?: string;
}) {
  return (
    <div data-name={name} className={cn('overflow-hidden rounded-lg border border-input bg-[#fbfbfa] transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30', className)}>
      <CodeMirror
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        minHeight={minHeight}
        maxHeight={maxHeight}
        theme="light"
        extensions={[LANGUAGES[language](), colours, look, EditorView.lineWrapping]}
        basicSetup={{ lineNumbers: !!lineNumbers, foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false, autocompletion: false, searchKeymap: false }}
      />
    </div>
  );
}
