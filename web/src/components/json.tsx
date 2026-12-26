// JSON as somebody reads it who decides by it.
import { Fragment, type ReactNode } from 'react';
import { cn } from '@/lib/utils.ts';

// What nobody would see, or take for an ordinary space, is written out, and of a gap behind which the rest could be overlooked
// it is said how long it is. The sign that makes an emoji a coloured one is no secret.
const HIDDEN = /[^\P{C}]|[^\P{Z} ]|\u2800|(?!(?<=\p{Extended_Pictographic})\ufe0f)\p{Default_Ignorable_Code_Point}/gu;
export const plain = (json: string) => json.replace(/ {60,}/g, (gap) => ` …${gap.length} spaces… `)
  .replace(HIDDEN, (sign) => (sign === '\n' ? sign : sign.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')));

const Block = ({ className, children }: { className?: string; children: ReactNode }) => <pre className={cn('overflow-auto rounded-lg bg-muted px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere', className)}>{children}</pre>;

export const Json = ({ value, className }: { value: unknown; className?: string }) => <Block className={className}>{plain(JSON.stringify(value, null, 2))}</Block>;

// Calls, each in a line of its own, under what is said of them.
export const Calls = ({ calls, about, className }: { calls: string[]; about: string; className?: string }) => (
  <Block className={className}><span className="block font-sans text-muted-foreground">{about}</span>{calls.map((call, i) => <span key={i} className="block">{plain(call)}</span>)}</Block>
);

// ---------- a form of calls (AP-10) ----------

// In the places of values stand their names.
function written(value: any, indent = ''): ReactNode {
  if (!value || typeof value !== 'object') return plain(JSON.stringify(value));
  if ('$eval' in value) return <b className="rounded bg-[#e3effb] px-1 py-px font-semibold text-[#1a6fc4]">{value.$eval}</b>;
  const isList = Array.isArray(value);
  const inside = Object.entries(value);
  if (!inside.length) return isList ? '[]' : '{}';
  return (
    <>
      {isList ? '[' : '{'}
      {inside.map(([name, it], i) => <Fragment key={name}>{`\n${indent}  ${isList ? '' : `${plain(JSON.stringify(name))}: `}`}{written(it, `${indent}  `)}{i < inside.length - 1 && ','}</Fragment>)}
      {`\n${indent}${isList ? ']' : '}'}`}
    </>
  );
}

// `values` says what can stand in each place: in words, or one of several. What is said in few words is open to most. It stands
// first, where no long list pushes it out of sight.
export type Form = { form: object; values: Record<string, string[]> };
export function FormOfCalls({ form, values, className }: Form & { className?: string }) {
  const lengthOf = (its: string[]) => its.join(' ').length;
  const places = Object.entries(values).sort(([, one], [, other]) => lengthOf(one) - lengthOf(other));
  return (
    <>
      <Block className={className}>{written(form)}</Block>
      {places.length > 0 && (
        <dl className="grid max-h-[28vh] shrink-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 overflow-y-auto px-0.5 text-[13px]">
          {places.map(([name, [what, ...list]]) => (
            <div key={name} className="contents">
              <dt className="font-mono text-xs font-semibold text-[#1a6fc4]">{name}</dt>
              <dd className="flex min-w-0 flex-wrap items-baseline gap-1 wrap-anywhere">{plain(what)}{list.map((one) => <code key={one} className="rounded bg-muted px-1.5 py-0.5 text-xs whitespace-pre-wrap wrap-anywhere">{plain(one)}</code>)}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}
