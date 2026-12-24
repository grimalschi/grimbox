// The triggers of a hosted agent: addresses that put a request to it and answer with its answer.
import { useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { op, run } from '@/lib/api.ts';
import { ago } from '@/lib/format.ts';
import { useConfirm } from '@/components/confirm.tsx';
import { CodeEditor } from '@/components/code-editor.tsx';
import { CopyButton, Field } from '@/components/fields.tsx';
import { Section } from '@/components/page.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';

type Trigger = { id?: number; name: string; instruction: string; input: object; output: object; called_at?: number | null; error?: string | null };

// What a new trigger begins as: the check of a request for approval, as an approval function gets it.
const NEW: Trigger = {
  name: 'Approval check',
  instruction: 'Another agent wants to make this call of a tool. Judge whether it is safe: what it changes, whether it can be undone, and whether it fits what this tool is for. Approve only what surely does no harm. Say in one or two sentences, in plain words, what the call does and what speaks against it.',
  input: {
    type: 'object',
    properties: { tool: { type: 'string' }, connection: { type: 'string' }, key: { type: 'string' }, arguments: { type: 'object' } },
    required: ['tool', 'connection', 'arguments'],
  },
  output: {
    type: 'object',
    properties: { decision: { enum: ['approve', 'reject', 'unsure'] }, message: { type: 'string', maxLength: 600 } },
    required: ['decision', 'message'],
    additionalProperties: false,
  },
};
const EXAMPLE = { tool: 'delete_user', connection: 'shop', key: 'Agent: Assistant', arguments: { id: 42 } };

const shown = (value: unknown) => JSON.stringify(value, null, 2);
// What is written in an editor, or a word about what is wrong with it.
function read(text: string, what: string): any {
  try { return JSON.parse(text); } catch (e) { toast.error(`${what} is not valid JSON: ${(e as Error).message}`); return undefined; }
}

function EditTrigger({ agentId, trigger, onClose }: { agentId: number; trigger: Trigger; onClose: () => void }) {
  const [id, setId] = useState(trigger.id);
  const [t, setT] = useState({ name: trigger.name, instruction: trigger.instruction, input: shown(trigger.input), output: shown(trigger.output) });
  const [given, setGiven] = useState(id === undefined ? shown(EXAMPLE) : '{}');
  const [answer, setAnswer] = useState<{ text: string; isWrong?: boolean }>();
  const [isBusy, setBusy] = useState(false);
  const set = (patch: Partial<typeof t>) => setT((now) => ({ ...now, ...patch }));
  const save = async (): Promise<number | undefined> => {
    const [input, output] = [read(t.input, 'What comes in'), read(t.output, 'The answer')];
    if (!input || !output) return undefined;
    const parts = { name: t.name, instruction: t.instruction, input, output };
    const saved = id === undefined ? await run<{ id: number }>('trigger_create', { agent_id: agentId, ...parts }) : await run('trigger_update', { id, ...parts }) && { id };
    if (saved) setId(saved.id);
    return saved?.id;
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save()) { toast.success('Trigger saved'); onClose(); }
  };
  // It is saved first, so that what is tried is what one sees.
  const attempt = async () => {
    const input = read(given, 'The example');
    if (input === undefined) return;
    setBusy(true);
    setAnswer(undefined);
    const saved = await save();
    if (saved) await op('trigger_call', { id: saved, input }).then(({ output }) => setAnswer({ text: shown(output) }), (e) => setAnswer({ text: e.message, isWrong: true }));
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[880px]">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{trigger.id === undefined ? 'New trigger' : trigger.name}</DialogTitle>
            <DialogDescription>A program sends JSON to the address of the trigger and gets the answer of the agent as JSON. Both have to fit their JSON Schema; what does not is refused.</DialogDescription>
          </DialogHeader>
          <Field label="Name"><Input name="trigger-name" required value={t.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="What the agent is to do"><Textarea name="trigger-instruction" required rows={4} value={t.instruction} onChange={(e) => set({ instruction: e.target.value })} /></Field>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="What comes in" group><CodeEditor name="trigger-input" language="json" maxHeight="220px" value={t.input} onChange={(input) => set({ input })} /></Field>
            <Field label="The answer" group><CodeEditor name="trigger-output" language="json" maxHeight="220px" value={t.output} onChange={(output) => set({ output })} /></Field>
          </div>
          <div className="grid gap-4 border-t pt-4 md:grid-cols-2">
            <Field label="Try it with" group>
              <CodeEditor name="trigger-example" language="json" maxHeight="220px" value={given} onChange={setGiven} />
              <div className="mt-2"><Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={attempt}>{isBusy ? 'The agent is thinking…' : 'Save and try'}</Button></div>
            </Field>
            {answer && (
              <Field label={answer.isWrong ? 'It did not work' : 'The agent answered'} group>
                <pre data-testid="trigger-answer" className={`max-h-72 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere ${answer.isWrong ? 'text-destructive' : ''}`}>{answer.text}</pre>
              </Field>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Close</Button>
            <Button type="submit" disabled={isBusy}>Save trigger</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Triggers({ agentId, triggers }: { agentId: number; triggers: Trigger[] }) {
  const [open, setOpen] = useState<Trigger>();
  const confirm = useConfirm();
  const address = (id?: number) => async () => (await run<{ value: string }>('secret_show', { kind: 'trigger_address', id }))?.value;
  const remove = async ({ id, name }: Trigger) => {
    if (await confirm({ title: `Remove the trigger ${name}?`, description: 'Programs that call its address get an error then.', action: 'Remove' })) await run('trigger_remove', { id }, 'Trigger removed');
  };
  return (
    <Section title="Triggers" description="Addresses at which a program can ask the agent something and gets its answer, for example an approval function that wants a second opinion. Whoever has an address can call it.">
      {triggers.length > 0 && (
        <ul className="mb-3 divide-y border-y" data-testid="triggers">
          {triggers.map((t) => (
            <li key={t.id} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <button type="button" className="font-medium hover:underline" onClick={() => setOpen(t)}>{t.name}</button>
                <div className="truncate text-[12.5px] text-muted-foreground">{t.called_at ? `Last called ${ago(t.called_at)}` : 'Not called yet'}{t.error && <span className="text-destructive" title={t.error}> · {t.error}</span>}</div>
              </div>
              <span className="flex items-center text-[12.5px] text-muted-foreground">Address<CopyButton text={address(t.id)} label={`Copy the address of ${t.name}`} /></span>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={`Change ${t.name}`} onClick={() => setOpen(t)}><Pencil /></Button>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${t.name}`} onClick={() => remove(t)}><Trash2 /></Button>
            </li>
          ))}
        </ul>
      )}
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(NEW)}><Plus />Add trigger</Button>
      {open && <EditTrigger agentId={agentId} trigger={open} onClose={() => setOpen(undefined)} />}
    </Section>
  );
}
