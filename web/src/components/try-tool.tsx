// The admin in the place of whoever calls a tool of an agent (HA-30): what it takes is a form, and in a
// session the steps that the agent offers at the moment are buttons.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { op, useOp } from '@/lib/api.ts';
import { decideCall } from '@/components/approval.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Choice, Field } from '@/components/fields.tsx';
import { Tag } from '@/components/tag.tsx';

type Step = { name: string; description: string; input?: Record<string, any>; approval?: boolean };
type Said = { is_error: boolean; answer: any };

// What a value has to be, in a few words.
function limits(p: any): string {
  const from = p.minimum ?? p.exclusiveMinimum;
  const to = p.maximum ?? p.exclusiveMaximum;
  const range = from !== undefined && to !== undefined ? `${from} to ${to}` : to !== undefined ? `up to ${to}` : from !== undefined ? `from ${from}` : '';
  return [range, p.format, p.pattern].filter(Boolean).join(', ');
}

// One value of a call. What is no text, number, choice or yes and no is written as JSON.
function Value({ name, p, value, onChange }: { name: string; p: any; value: unknown; onChange: (value: unknown) => void }) {
  if (p.enum) return <Choice name={`value-${name}`} value={JSON.stringify(value ?? p.enum[0])} onChange={(v) => onChange(JSON.parse(v))} options={p.enum.map((v: unknown) => ({ value: JSON.stringify(v), label: String(v) }))} />;
  if (p.type === 'boolean') return <Checkbox name={`value-${name}`} checked={!!value} onCheckedChange={(on) => onChange(!!on)} />;
  const isNumber = ['number', 'integer'].includes(p.type);
  return (
    <Input
      name={`value-${name}`} type={isNumber ? 'number' : p.format === 'date' ? 'date' : 'text'} step="any" placeholder={limits(p) || (isNumber || p.type === 'string' ? undefined : 'JSON')} className="h-8"
      value={value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)}
      onChange={(e) => onChange(e.target.value === '' ? undefined : isNumber ? Number(e.target.value) : e.target.value)}
    />
  );
}

// The values as they are sent: a choice nobody has touched is the first one.
function valuesOf(input: Record<string, any>, given: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).map(([name, p]) => {
    const value = given[name] ?? ('default' in p ? undefined : p.enum ? p.enum[0] : p.type === 'boolean' ? false : undefined);
    if (typeof value === 'string' && !p.enum && !['string', undefined].includes(p.type)) try { return [name, JSON.parse(value)]; } catch { /* The hub says what is wrong with it. */ }
    return [name, value];
  }).filter(([, value]) => value !== undefined));
}

// A tool or a step: what it does, what it asks for, and the button that takes it.
function Call({ step: { name: called, description, input = {}, approval }, label, busy, onTake }: { step: Step; label: string; busy: boolean; onTake: (values: Record<string, unknown>) => void }) {
  const [given, setGiven] = useState<Record<string, unknown>>({});
  const take = (e: FormEvent) => { e.preventDefault(); onTake(valuesOf(input, given)); };
  return (
    <form onSubmit={take} className="flex flex-col gap-2.5 py-3" data-step={called}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 font-mono text-[13px] font-medium">{called}{approval && <Tag color="orange" className="font-sans">Approval</Tag>}</span>
          {description && <span className="line-clamp-2 text-[13px] text-muted-foreground">{description}</span>}
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={busy}>{label}</Button>
      </div>
      {Object.keys(input).length > 0 && (
        <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
          {Object.entries(input).map(([name, p]) => (
            <Field key={name} label={<span className="font-mono text-xs">{name}</span>} group={p.type === 'boolean' || !!p.enum} hint={p.description}>
              <Value name={name} p={p} value={given[name] ?? p.default} onChange={(value) => setGiven({ ...given, [name]: value })} />
            </Field>
          ))}
        </div>
      )}
    </form>
  );
}

export function TryTool({ agent, connection, tool, onClose }: { agent: { id: number; name: string }; connection: string; tool: any; onClose: () => void }) {
  const definition = tool.pending ?? tool.definition;
  const isSession = !!definition.agent.session;
  const [said, setSaid] = useState<Said>();
  const [taken, setTaken] = useState<string>();
  const session: string | undefined = said?.answer?.session;
  const call = async (what: string, args: object) => {
    setTaken(what);
    setSaid((before) => before?.answer?.refused ? { is_error: false, answer: { ...before.answer, refused: undefined } } : before);
    try {
      const r = await op<Said>('agent_tool_call', { agent_id: agent.id, tool: tool.name, arguments: args });
      // What is refused takes nothing away: the steps of before are still possible.
      setSaid((before) => (r.is_error && typeof r.answer === 'string' && before?.answer?.steps ? { is_error: true, answer: { ...before.answer, refused: r.answer.split('\n')[0] } } : r));
    } catch (e) {
      setSaid({ is_error: true, answer: (e as Error).message });
    }
    setTaken(undefined);
  };
  // Whoever closes the window ends the session.
  const last = useRef(session);
  last.current = session;
  useEffect(() => () => { if (last.current) op('agent_tool_call', { agent_id: agent.id, tool: tool.name, arguments: { step: 'end', session: last.current } }).catch(() => {}); }, []);
  // The request for approval would lie behind this window.
  const { data: approvals } = useOp<{ waiting: any[] }>('approval_list', undefined, { every: taken ? 700 : undefined, enabled: !!taken });
  const waiting = taken && approvals?.waiting.find((a) => a.request.key === 'Admin' && a.request.connection === connection && a.request.tool === tool.name);
  const answer = said?.answer;
  // A session tells its last result and what can come next; another tool answers with its result alone.
  const isTold = isSession && typeof answer === 'object';
  const steps: Step[] | undefined = isTold ? answer.steps : undefined;
  const result = isTold ? answer.error ?? answer.result : answer;
  const first = { name: isSession ? 'start' : tool.name, description: '', input: definition.inputSchema.properties };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[88vh] gap-4 overflow-y-auto sm:max-w-[620px]" data-testid="try-tool">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-mono text-base">{tool.name}{isSession && <Tag color="blue" className="font-sans">Session</Tag>}</DialogTitle>
          <DialogDescription>You are in the place of whoever calls it: {agent.name} does what you choose, and the rules hold for you too.</DialogDescription>
        </DialogHeader>
        {result !== undefined && (
          <div data-testid="answer" className={`max-h-72 overflow-auto text-[13.5px] leading-relaxed whitespace-pre-wrap wrap-anywhere ${said?.is_error && !steps ? 'text-destructive' : ''}`}>
            {typeof result === 'string' ? result : <pre className="rounded-lg bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap">{JSON.stringify(result, null, 2)}</pre>}
          </div>
        )}
        {isTold && answer.refused && <p className="text-[13px] text-destructive" data-testid="refused">{answer.refused}</p>}
        {isTold && !steps && <p className="text-[13px] text-muted-foreground">The session has ended.</p>}
        {waiting && (
          <div className="flex items-center gap-1.5 rounded-lg bg-muted px-3 py-2 text-[13px]" data-testid="needs-approval">
            <span className="mr-auto">This needs approval, as it would from any caller.</span>
            <Button size="sm" variant="destructive" onClick={() => decideCall(waiting, 'reject')}>Reject</Button>
            <Button size="sm" onClick={() => decideCall(waiting, 'approve')}>Approve</Button>
          </div>
        )}
        {taken && !waiting && <p className="animate-pulse text-[13px] text-muted-foreground">{agent.name} is at work{taken === tool.name || taken === 'start' ? '' : `: ${taken}`}…</p>}
        <div className="divide-y border-y">
          {(steps ?? [first]).map((step) => (
            <Call
              key={`${session ?? ''} ${step.name}`} step={step} busy={!!taken} label={steps ? 'Choose' : said ? (isSession ? 'Start again' : 'Call again') : isSession ? 'Start' : 'Call'}
              onTake={(values) => call(step.name, isSession ? { step: step.name, ...(steps && { session }), arguments: values } : values)}
            />
          ))}
        </div>
        {steps && <div><Button size="sm" variant="ghost" disabled={!!taken} onClick={() => call('end', { step: 'end', session }).then(() => setSaid({ is_error: false, answer: {} }))}>End the session</Button></div>}
      </DialogContent>
    </Dialog>
  );
}
