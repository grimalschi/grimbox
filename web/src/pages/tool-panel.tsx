// The panel of one tool: its definition as the admin reviews it, and the rules on it.
import { useState, type FormEvent } from 'react';
import { ChevronRight, Play } from 'lucide-react';
import { run } from '@/lib/api.ts';
import { periodText } from '@/lib/format.ts';
import { Button } from '@/components/ui/button.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import { CodeEditor } from '@/components/code-editor.tsx';
import { Choice } from '@/components/fields.tsx';
import { Note } from '@/components/page.tsx';
import { Tag } from '@/components/tag.tsx';
import { TryTool } from '@/components/try-tool.tsx';
import { AgentToolTags, STATE, ToolState } from '@/pages/connection.tsx';

function describe(p: any): string {
  if (!p || typeof p !== 'object') return '';
  const parts: string[] = [];
  if (p.type) parts.push(Array.isArray(p.type) ? p.type.join(' | ') : p.type);
  if (p.enum) parts.push(`one of ${p.enum.map((x: unknown) => JSON.stringify(x)).join(', ')}`);
  if (p.maxLength !== undefined) parts.push(`up to ${p.maxLength} characters`);
  if (p.minimum !== undefined) parts.push(`≥ ${p.minimum}`);
  if (p.maximum !== undefined) parts.push(`≤ ${p.maximum}`);
  if (p.pattern) parts.push(`matches ${p.pattern}`);
  if (p.description) parts.push(p.description);
  return parts.join(', ');
}

function Heading({ children }: { children: React.ReactNode }) {
  return <h3 className="text-[13px] font-semibold">{children}</h3>;
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">{children}</p>;
}

const inline = 'rounded-[4px] bg-muted px-1 py-px text-[12px]';

// What agents send and what the hub adds itself.
function Parameters({ t }: { t: any }) {
  const schema = t.rule_schema || t.definition.inputSchema || {};
  const props = Object.entries<any>(schema.properties || {});
  const required = new Set<string>(schema.required || []);
  if (!props.length) return <p className="mt-2 text-[13px] text-muted-foreground">No parameters.</p>;
  return (
    <div className="mt-2 divide-y rounded-lg border">
      {props.map(([name, p]) => {
        const fixed = p && typeof p === 'object' && 'const' in p;
        return (
          <div key={name} className="flex items-baseline gap-3 px-3 py-2">
            <span className="w-40 shrink-0 truncate font-mono text-[12.5px]">{name}{required.has(name) && !fixed && <span className="text-destructive"> *</span>}</span>
            <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-muted-foreground">
              {fixed ? <code className={inline}>{JSON.stringify(p.const)}</code> : describe(p) || 'Any value'}
            </span>
            {fixed ? <Tag>Fixed</Tag> : <Tag color="blue">From the agent</Tag>}
          </div>
        );
      })}
    </div>
  );
}

const PARTS: Record<string, string> = { title: 'Title', description: 'Description', inputSchema: 'Input schema', outputSchema: 'Output schema', annotations: 'Annotations', agent: 'How it works' };
const shown = (v: unknown) => (v === undefined ? '(none)' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));

// The parts of a definition that differ, the confirmed one beside the reported one.
function Difference({ before, after }: { before: any; after: any }) {
  const changed = Object.keys(PARTS).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return (
    <div className="mt-3 flex flex-col gap-3">
      {changed.map((k) => (
        <div key={k}>
          <div className="mb-1 text-xs font-medium">{PARTS[k]}</div>
          <div className="grid grid-cols-2 gap-2">
            {[['Confirmed', before[k]], ['Reported now', after[k]]].map(([label, value]) => (
              <div key={label as string} className="min-w-0">
                <div className="mb-1 text-[11.5px] opacity-80">{label as string}</div>
                <pre className="max-h-48 overflow-auto rounded-md bg-background/70 p-2 text-[11.5px] leading-relaxed break-words whitespace-pre-wrap">{shown(value)}</pre>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const PERIODS: [number, string][] = [[60, 'per minute'], [3600, 'per hour'], [86400, 'per day']];

function Rules({ c, t }: { c: any; t: any }) {
  const [schema, setSchema] = useState<string>(t.rule_schema ? JSON.stringify(t.rule_schema, null, 2) : '');
  const [code, setCode] = useState<string>(t.rule_code ?? '');
  const [count, setCount] = useState<string>(t.rate_count === null ? '' : String(t.rate_count));
  const [period, setPeriod] = useState<number>(t.rate_period_s || 3600);
  const [approval, setApproval] = useState<boolean>(t.approval);
  const isSession = !!t.definition.agent?.session;
  const isDemanded = !!t.definition.agent?.approval;
  const periods = PERIODS.some(([s]) => s === period) ? PERIODS : [...PERIODS, [period, `per ${periodText(period)}`] as [number, string]];
  const save = async (e: FormEvent) => {
    e.preventDefault();
    let narrowed = null;
    if (schema.trim()) {
      try { narrowed = JSON.parse(schema); } catch { return run('tool_rules_set', { connection_id: c.id, name: t.name, rule_schema: schema }); }
    }
    await run('tool_rules_set', {
      connection_id: c.id, name: t.name, rule_schema: narrowed, rule_code: code.trim() ? code : null,
      rate_count: count === '' ? null : Number(count), rate_period_s: period, approval,
    }, `Rules of ${t.name} saved`);
  };
  return (
    <form onSubmit={save} data-testid="rules-form" className="flex flex-col gap-6">
      <div>
        <Heading>Restriction by schema</Heading>
        <Hint>{isSession ? 'A narrowed JSON Schema for what the first step, start, takes.' : 'A narrowed JSON Schema for the arguments.'} Agents see it instead of the original. A top-level property with <code className={inline}>const</code> is a fixed value: agents do not see it, and the hub adds it to every call.</Hint>
        <CodeEditor name="rule-schema" language="json" className="mt-2" value={schema} onChange={setSchema} placeholder="No restriction" />
        <div className="mt-2 flex gap-1.5">
          <Button type="button" size="xs" variant="outline" onClick={() => setSchema(JSON.stringify(t.definition.inputSchema, null, 2))}>Start from the original schema</Button>
          {schema && <Button type="button" size="xs" variant="ghost" onClick={() => setSchema('')}>Remove</Button>}
        </div>
      </div>
      <div>
        <Heading>Restriction by code</Heading>
        <Hint>Python that sees <code className={inline}>tool</code>{isSession && <>, <code className={inline}>step</code></>} and <code className={inline}>arguments</code>{isSession ? ' of every step' : ', fixed values included'}. To refuse a call, <code className={inline}>return</code> a text: the agent receives it. Returning nothing allows the call. Errors and limits (2 s, 32 MB) refuse.</Hint>
        <CodeEditor name="rule-code" language="python" className="mt-2" value={code} onChange={setCode}
          placeholder={isSession ? 'if step == "refund" and arguments["amount"] > 1000:\n    return "Not more than 1000."' : 'if "@all" in arguments.get("text", ""):\n    return "@all is not allowed."'} />
      </div>
      <div>
        <Heading>Rate limit</Heading>
        <Hint>Counted back from the present moment, shared by every endpoint and key.</Hint>
        <div className="mt-2 flex max-w-[340px] gap-2">
          <Input type="number" min={1} name="rate-count" placeholder="No limit" value={count} onChange={(e) => setCount(e.target.value)} />
          <Choice name="rate-period" value={String(period)} onChange={(v) => setPeriod(Number(v))} options={periods.map(([s, label]) => ({ value: String(s), label }))} />
        </div>
      </div>
      <div>
        <Heading>Approval</Heading>
        <label className="mt-2 flex items-center gap-2.5">
          <Switch name="approval" checked={approval || isDemanded} disabled={isDemanded} onCheckedChange={setApproval} />
          <span>Required for every {isSession ? 'step' : 'call'}</span>
        </label>
        {isDemanded && <Hint>The agent demands it in the file of the tool.</Hint>}
        {isSession && !approval && !isDemanded && <Hint>Until then you are asked only about the steps that the agent marks.</Hint>}
        <Hint>Who is asked is set for the whole connection, on its page.</Hint>
      </div>
      <div className="sticky bottom-0 -mx-6 -mb-6 flex justify-end border-t bg-popover/95 px-6 py-3 backdrop-blur-sm">
        <Button type="submit">Save rules</Button>
      </div>
    </form>
  );
}

export function ToolPanel({ c, name, onClose }: { c: any; name: string | null; onClose: () => void }) {
  const t = c.tools.find((x: any) => x.name === name);
  const one = { connection_id: c.id, names: [name] };
  const [trying, setTrying] = useState(false);
  const isAgents = !!c.agent;
  const confirm = () => run('tool_confirm', { ...one, review: c.review }, `${name} confirmed`);
  return (
    <Sheet open={!!t} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="gap-0 overflow-y-auto p-0 shadow-[0_0_0_1px_rgb(15_15_15/0.04),-8px_0_32px_rgb(15_15_15/0.08)] data-[side=right]:w-[680px] data-[side=right]:max-w-[94vw] data-[side=right]:border-l-0 data-[side=right]:sm:max-w-[680px]" data-testid="tool-detail">
        {t && (
          <div className="flex flex-col gap-6 p-6">
            <div>
              <div className="flex flex-wrap items-center gap-2 pr-10">
                <SheetTitle className="font-mono text-lg font-semibold">{t.name}</SheetTitle>
                {isAgents && <AgentToolTags t={t} />}
                <ToolState t={t} />
                {t.available && <Tag color="green">Available to agents</Tag>}
              </div>
              <SheetDescription className="mt-2 text-sm leading-relaxed text-foreground">
                {t.definition.title && <b className="font-semibold">{t.definition.title}. </b>}
                {t.definition.description || <span className="text-muted-foreground">No description.</span>}
              </SheetDescription>
              {isAgents && <p className="mt-1.5 text-[13px] text-muted-foreground">{STATE[(t.pending ?? t.definition).agent.state]}</p>}
              {isAgents && !t.missing && <Button size="sm" variant="outline" className="mt-4" onClick={() => setTrying(true)}><Play />Try it</Button>}
              {trying && <TryTool agent={c.agent} connection={c.name} tool={t} onClose={() => setTrying(false)} />}
              {t.confirmed && !t.missing && (
                <label className="mt-4 flex items-center gap-2.5">
                  <Switch checked={t.enabled} onCheckedChange={(on) => run(on ? 'tool_enable' : 'tool_disable', one, on ? `${t.name} enabled` : `${t.name} disabled`)} />
                  <span>Enabled</span>
                </label>
              )}
            </div>

            {t.missing && <Note kind="warn">{isAgents ? 'The agent no longer declares this tool, or its file is not understood; then the settings of the agent say why.' : 'The server no longer reports this tool.'} It cannot be called.</Note>}
            {!t.confirmed && !t.missing && (
              <Note kind="info" action={<Button size="sm" onClick={confirm}>Confirm definition</Button>}>
                {isAgents ? 'The agent has made this tool.' : 'The server reported this tool for the first time.'} Review its definition and confirm it; then enable it.
              </Note>
            )}
            {t.pending && (
              <Note kind="warn" title={isAgents ? 'The agent has changed how it declares this tool.' : 'The server now reports a different definition.'} action={<Button size="sm" onClick={confirm}>Confirm new definition</Button>}>
                Agents cannot use this tool until you confirm the new one. Until then the confirmed one is kept.
                <Difference before={t.definition} after={t.pending} />
              </Note>
            )}

            {t.definition.annotations && (
              <div className="flex flex-wrap gap-1">
                {Object.entries(t.definition.annotations).filter(([, v]) => v !== undefined).map(([k, v]) => <Tag key={k} mono>{k}: {String(v)}</Tag>)}
              </div>
            )}

            <div>
              <Heading>{t.definition.agent?.session ? 'What start takes' : 'Parameters'}</Heading>
              <Parameters t={t} />
              <Collapsible className="mt-2">
                <CollapsibleTrigger className="group flex items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground">
                  <ChevronRight className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
                  Definition as stored
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap">{JSON.stringify(t.definition, null, 2)}</pre>
                </CollapsibleContent>
              </Collapsible>
            </div>

            <div className="border-t pt-6">
              <Rules key={`${t.id}:${JSON.stringify([t.rule_schema, t.rule_code, t.rate_count, t.rate_period_s, t.approval])}`} c={c} t={t} />
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
