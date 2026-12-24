// Editors for what servers, functions and agents are made of: files, lists of words, names with values.
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { CodeEditor, languageOf } from '@/components/code-editor.tsx';

export type FileEntry = { path: string; content: string };

// The files from which an image is built: the list on the left, the chosen file on the right.
export function FilesEditor({ files, onChange }: { files: FileEntry[]; onChange: (files: FileEntry[]) => void }) {
  const [current, setCurrent] = useState(0);
  const i = Math.min(current, files.length - 1);
  const file = files[i];
  const set = (patch: Partial<FileEntry>) => onChange(files.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const add = () => {
    onChange([...files, { path: `file${files.length}.txt`, content: '' }]);
    setCurrent(files.length);
  };
  return (
    <div className="grid grid-cols-[200px_minmax(0,1fr)] gap-4" data-testid="files-editor">
      <div className="flex flex-col gap-px">
        {files.map((f, j) => (
          <button key={j} type="button" onClick={() => setCurrent(j)}
            className={cn('truncate rounded-md px-2 py-1.5 text-left font-mono text-[12.5px] transition-colors hover:bg-accent', j === i && 'bg-accent font-medium')}>
            {f.path || '(no name)'}
          </button>
        ))}
        <Button type="button" variant="ghost" size="sm" className="mt-1 justify-start text-muted-foreground" onClick={add}><Plus />Add file</Button>
      </div>
      {file && (
        <div className="min-w-0">
          <div className="mb-2 flex gap-2">
            <Input name="file-path" className="font-mono text-[13px]" value={file.path} onChange={(e) => set({ path: e.target.value })} />
            {files.length > 1 && (
              <Button type="button" variant="ghost" onClick={() => { onChange(files.filter((_, j) => j !== i)); setCurrent(0); }}>Remove file</Button>
            )}
          </div>
          <CodeEditor key={i} name="file-content" language={languageOf(file.path)} lineNumbers minHeight="280px" maxHeight="560px" value={file.content} onChange={(content) => set({ content })} />
        </div>
      )}
    </div>
  );
}

// Several short texts, such as the words of a command line, one per line.
export function ListInput({ value, onChange, placeholder, name }: { value: string[]; onChange: (value: string[]) => void; placeholder?: string; name?: string }) {
  const [text, setText] = useState(value.join('\n'));
  const [known, setKnown] = useState(value);
  // What is typed stays as it is typed, unless the list is changed from elsewhere.
  if (value.join('\n') !== known.join('\n')) {
    setKnown(value);
    setText(value.join('\n'));
  }
  const type = (typed: string) => {
    const items = typed.split('\n').map((x) => x.trim()).filter(Boolean);
    setText(typed);
    setKnown(items);
    onChange(items);
  };
  return (
    <Textarea name={name} rows={3} spellCheck={false} placeholder={placeholder} className="min-h-[72px] font-mono text-[13px]" value={text}
      onChange={(e) => type(e.target.value)} />
  );
}

export type NameValue = { name: string; value: string };

export function NameValues({ rows, onChange, namePlaceholder, valuePlaceholder, testid }: {
  rows: NameValue[];
  onChange: (rows: NameValue[]) => void;
  namePlaceholder: string;
  valuePlaceholder: string;
  testid?: string;
}) {
  const set = (i: number, patch: Partial<NameValue>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-2" data-testid={testid}>
      {rows.map((r, i) => (
        <div key={i} className="flex gap-2">
          <Input className="max-w-[240px] font-mono text-[13px]" placeholder={namePlaceholder} value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
          <Input className="font-mono text-[13px]" placeholder={valuePlaceholder} value={r.value} onChange={(e) => set(i, { value: e.target.value })} />
          <Button type="button" variant="ghost" size="icon" aria-label="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))}><X /></Button>
        </div>
      ))}
      <div><Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, { name: '', value: '' }])}><Plus />Add</Button></div>
    </div>
  );
}

// A choice between a few kinds, all in view.
export function Segmented<T extends string>({ value, onChange, options, name }: { value: T; onChange: (value: T) => void; options: [T, string][]; name?: string }) {
  return (
    <div className="inline-flex w-fit rounded-lg bg-secondary p-0.5" role="radiogroup" data-name={name}>
      {options.map(([v, label]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={cn('h-7 rounded-md px-3 text-[13px] font-medium text-muted-foreground transition-colors', value === v && 'bg-background text-foreground shadow-[0_1px_2px_rgb(15_15_15/0.1)]')}>
          {label}
        </button>
      ))}
    </div>
  );
}
