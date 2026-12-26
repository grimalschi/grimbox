// Editors for what a box is made of: files, and a list of sites.
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';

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
          <Textarea name="file-content" aria-label={`Content of ${file.path}`} spellCheck={false} className="max-h-[560px] min-h-[280px] font-mono text-[13px]" value={file.content} onChange={(e) => set({ content: e.target.value })} />
        </div>
      )}
    </div>
  );
}

// Several short texts, one in each line.
export function ListInput({ value, onChange, placeholder, name }: { value: string[]; onChange: (value: string[]) => void; placeholder: string; name: string }) {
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
