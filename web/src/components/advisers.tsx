// Who gives advice about calls that need approval (AP-12): about those of a slot, whichever box makes them, and besides about those
// of one connection.
import { useState } from 'react';
import { Link } from 'react-router';
import { run, useOp } from '@/lib/api.ts';
import type { Slot } from '@/components/connections.tsx';
import { Dialogue } from '@/components/dialogue.tsx';
import { Loading } from '@/components/page.tsx';
import { Tag } from '@/components/tag.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';

type Named = { id: number; name: string };
// One that is not offered any more has no title.
export type OtherSlot = { id: number; name: string; title: string | null; box: Named };
// What an adviser is asked about. With a caller it is only what this box calls. The hub itself is of no box.
export type About = Omit<OtherSlot, 'box'> & { box: Named | null; caller: Named | null };
// Whose advisers are chosen: those of a slot, or those of the connection of a box, the caller.
type Of = { what: 'slot' | 'connection'; id: number; name: string; title: string; caller?: Named };

const LINK = 'inline-flex items-center gap-1.5 text-foreground hover:underline';
const LINE = 'mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground';

// Those for all boxes are chosen with the slot. Here they are only seen.
function Choose({ of: { what, id, title, caller }, advisers, forAll, onClose }: { of: Of; advisers: OtherSlot[]; forAll: OtherSlot[]; onClose: () => void }) {
  // A box is not asked about its own calls.
  const offered = useOp<Slot[]>('slot_list').data?.filter((s) => s.for_approvals && s.box!.id !== caller?.id) as OtherSlot[] | undefined;
  const [chosen, setChosen] = useState(advisers.map((it) => it.id));
  const [isBusy, setBusy] = useState(false);
  // One that is not offered any more can be taken out.
  const all = offered && [...offered, ...[...advisers, ...forAll].filter((it, i, its) => ![...offered, ...its.slice(0, i)].some((other) => other.id === it.id))];
  const isForAll = (it: OtherSlot) => forAll.some((other) => other.id === it.id);
  const save = async () => {
    setBusy(true);
    const saved = await run(`${what}_advisers_set`, { id, advisers: chosen });
    setBusy(false);
    if (saved) onClose();
  };
  return (
    <Dialogue
      title={caller ? `Advice about ${title}, called by ${caller.name}` : `Advice about ${title}`} action="Save" isBusy={isBusy} canSubmit={!!all?.length} onSubmit={save} onClose={onClose}
      description={`They look into every call ${caller ? `of ${caller.name}` : 'of every box'} that needs your approval, and what they say stands in the request. You still decide. Each sees all that the call contains.`}
    >
      {!all ? <Loading /> : (
        <div className="flex max-h-72 flex-col gap-3 overflow-y-auto p-1" data-testid="advisers">
          {!all.length && <p className="text-[13px] text-muted-foreground">No {caller ? 'other ' : ''}box gives advice yet. Tell one in a chat what it is to look at before you approve something: it publishes a slot with <code>for: approvals</code>.</p>}
          {all.map((it) => (
            <label key={it.id} className="flex cursor-pointer items-start gap-2.5 has-disabled:cursor-default">
              <Checkbox name={`adviser-${it.id}`} className="mt-0.5" disabled={isForAll(it)} checked={isForAll(it) || chosen.includes(it.id)} onCheckedChange={(on) => setChosen(on ? [...chosen, it.id] : chosen.filter((other) => other !== it.id))} />
              <span className="min-w-0 leading-snug"><span className="font-medium">{it.title ?? it.name}</span> <span className="text-[12.5px] text-muted-foreground">{it.box.name}{!it.title && ', not offered any more'}{isForAll(it) && ', asked about the calls of every box'}</span></span>
            </label>
          ))}
        </div>
      )}
    </Dialogue>
  );
}

// Who is asked, and choosing it. `forAll` are those of the slot, which are asked about the calls of a connection as well.
export function Advisers({ of, advisers, forAll = [] }: { of: Of; advisers: OtherSlot[]; forAll?: OtherSlot[] }) {
  const [isChoosing, setChoosing] = useState(false);
  const others = forAll.filter((it) => it.box.id !== of.caller?.id);
  const own = advisers.filter((it) => !others.some((other) => other.id === it.id));
  return (
    <div className={LINE} data-testid="advice-from">
      {own.length + others.length ? 'Advice from' : 'Nobody gives you advice about its approvals.'}
      {[...others, ...own].map((it) => (
        <Link key={it.id} to={`/boxes/${it.box.id}/connections`} className={LINK}>
          {it.title ?? it.name}, of {it.box.name}
          {!it.title && <Tag color="orange">Not offered any more</Tag>}
          {others.includes(it) && <Tag title="It is chosen with the slot, and asked about the calls of every box.">For every box</Tag>}
        </Link>
      ))}
      <Button type="button" size="xs" variant="outline" aria-label={`Choose who gives advice about ${of.name}`} onClick={() => setChoosing(true)}>Advice</Button>
      {isChoosing && <Choose of={of} advisers={advisers} forAll={others} onClose={() => setChoosing(false)} />}
    </div>
  );
}

// What an adviser is asked about.
export function Advises({ about }: { about: About[] }) {
  return (
    <div className={LINE} data-testid="advises">
      {about.length ? 'Is asked about' : 'It is asked about nothing yet. Choose it with the slot about whose calls it is to be asked, or with the connection of one box to it.'}
      {about.map(({ id, title, name, box, caller }) => <Link key={`${id} ${caller?.id}`} to={`/boxes/${(caller ?? box)!.id}/connections`} className={LINK}>{title ?? name}{box && `, of ${box.name}`}{caller && `, called by ${caller.name}`}</Link>)}
    </div>
  );
}
