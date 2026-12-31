// What forms are made of.
import { useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Eye, EyeOff } from 'lucide-react';
import { copy, MASK } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx';

// `group` is for a field of several buttons: pressing its name must not press the first of them.
export function Field({ label, hint, children, className, group }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string; group?: boolean }) {
  const Box = group ? 'div' : 'label';
  return (
    <Box className={cn('flex flex-col gap-1.5', className)}>
      <span className="flex items-center gap-1.5 text-[13px] font-medium">{label}</span>
      {children}
      {hint && <span className="text-[12.5px] leading-relaxed text-muted-foreground">{hint}</span>}
    </Box>
  );
}

// An input for a secret. A stored secret arrives masked; `reveal` fetches it when the admin asks to see it.
export function SecretInput({ value, onChange, name, reveal }: {
  value: string;
  onChange: (value: string) => void;
  name?: string;
  reveal?: () => Promise<{ value: string } | undefined>;
}) {
  const [shown, setShown] = useState(false);
  const toggle = async () => {
    if (!shown && value === MASK && reveal) {
      const real = await reveal();
      if (!real) return;
      onChange(real.value);
    }
    setShown(!shown);
  };
  return (
    <div className="relative">
      <Input type={shown ? 'text' : 'password'} name={name} value={value} autoComplete="off" className="pr-9 font-mono text-[13px]"
        onChange={(e) => onChange(e.target.value)} />
      <Button type="button" variant="ghost" size="icon-xs" className="absolute top-1 right-1 text-muted-foreground" aria-label={shown ? 'Hide' : 'Show'} onClick={toggle}>
        {shown ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}

// A name while it is changed, in the place where it stands. It counts as soon as one goes on, and Escape leaves it as it was.
// Something else can take the keyboard right after it was asked for: the menu that closes, or what a page or an extension of the
// browser does. That is nobody who goes on, and without this the name could never be changed there.
const SETTLES_MS = 800;
export function NameInput({ name, label, field, className, onDone }: { name: string; label: string; field?: string; className?: string; onDone: (given?: string) => void }) {
  const since = useRef(Date.now());
  const isTouched = useRef(false);
  const isOver = useRef(false);
  const end = (given?: string) => {
    if (isOver.current) return;
    isOver.current = true;
    onDone(given?.trim() && given.trim() !== name ? given.trim() : undefined);
  };
  return (
    <input
      autoFocus name={field} aria-label={label} defaultValue={name} className={cn('min-w-0 bg-background ring-2 ring-ring/60 outline-none', className)}
      onFocus={(e) => { if (!isTouched.current) e.currentTarget.select(); }} onInput={() => { isTouched.current = true; }} onPointerDown={() => { isTouched.current = true; }}
      onBlur={({ currentTarget: input }) => {
        if (isTouched.current || Date.now() - since.current > SETTLES_MS) return end(input.value);
        setTimeout(() => { if (input.isConnected) input.focus(); });
      }}
      onKeyDown={(e) => {
        isTouched.current = true;
        if (e.key === 'Enter') { e.preventDefault(); end(e.currentTarget.value); }
        // It is not meant for Claude, whose work it would stop.
        if (e.key === 'Escape') { e.preventDefault(); end(); }
      }}
    />
  );
}

// A small button that copies a text, or one the hub hands out only when asked.
export function CopyButton({ text, label = 'Copy', className }: { text: string | (() => Promise<string | undefined>); label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  const act = async () => {
    const value = typeof text === 'string' ? text : await text();
    if (value === undefined) return;
    await copy(value);
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <Tooltip>
      <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className={cn('text-muted-foreground', className)} aria-label={label} onClick={act} />}>
        {done ? <Check /> : <Copy />}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

// A value shown as code, with a way to copy it.
export function Copyable({ text }: { text: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-0.5">
      <code className="truncate rounded-[4px] bg-muted px-1.5 py-0.5 text-[12.5px]">{text}</code>
      <CopyButton text={text} />
    </span>
  );
}

// A choice of one from a short list.
export function Choice({ value, onChange, options, name, className }: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  name?: string;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(String(v))} items={options} name={name}>
      <SelectTrigger className={cn('w-full', className)} data-name={name}>
        <SelectValue className="min-w-0">{(v: string) => <span className="truncate">{options.find((o) => o.value === v)?.label ?? v}</span>}</SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} align="start" className="w-auto max-w-[min(32rem,92vw)] min-w-(--anchor-width)">
        {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
