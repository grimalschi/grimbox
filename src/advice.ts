// Advice about calls that wait for approval (AP-12). The hub asks the slots that the admin has chosen for that. What they say
// stands in the request, for whoever decides, and decides nothing.
import { inOneLine, type Advice, type Call, type Called } from './approvals.ts';
import type { Said } from './box-file.ts';
import { getBox } from './db.ts';
import type { Entry } from './entries.ts';
import { journalEnd, journalStart, keepAdvice } from './journal.ts';
import { mask, maskAll, secretsOf } from './mask.ts';
import { answerOnce } from './sessions.ts';
import { advisersOf } from './slots.ts';

type About = Called & { boxId?: number; beyond?: string };
const FAILED_MAX = 500;

// Asks all advisers about a call at the same time, those of its slot and those of its connection, and returns what will be
// known of each. What a box calls itself it is not asked about.
export function adviseOn(journalId: number, call: Call, about: About, over: AbortSignal): Advice[] {
  const chosen = [...(about.slotId === null ? [] : advisersOf('slot', about.slotId)), ...advisersOf('connection', about.connectionId)];
  const once = new Map(chosen.map((adviser) => [adviser.id, adviser]));
  return [...once.values()].filter((adviser) => adviser.box_id !== about.boxId).map((adviser) => {
    const advice: Advice = { box: getBox(adviser.box_id)!.name, title: adviser.says?.title ?? adviser.name };
    void askOne(adviser, advice, journalId, call, about, over);
    return advice;
  });
}

// Asks one of them. Whatever goes wrong with it is said in the request, which goes on without it.
async function askOne({ box_id: boxId, name, says }: Entry<'slots'>, advice: Advice, journalId: number, call: Call, { boxId: callerId, description, beyond, depth }: About, over: AbortSignal): Promise<void> {
  const started = Date.now();
  const { box, title } = advice;
  const { who, slot, tool, ...more } = call;
  const jid = journalStart({ label: who, boxId: callerId }, { label: `${box}: ${name}`, boxId }, 'advise', { tool, ...(more.step && { step: more.step }) }, journalId);
  keepAdvice(jid, {});
  const secrets = secretsOf(getBox(boxId));
  try {
    if (!says?.asks?.isAdvice) throw new Error('It is not offered any more.');
    const given = { who, slot, tool, ...(description && { description }), ...more, ...(beyond && { beyond }) };
    const { error, result } = await answerOnce({
      boxId, asks: says.asks, label: `${box} (${name})`, depth: depth + 1, signal: over, isAdvising: true,
      who: `You are asked for advice through your slot “${title}”. A person has to decide about the call below, and sees what you say of it. Nothing else is asked of the admin meanwhile, so do without what would need approval.`,
    }, given, jid);
    if (error) throw new Error(error);
    const { verdict, why, details } = maskAll(result as Said, secrets);
    const said: Said = { verdict, why: inOneLine(why), ...(details?.trim() && { details: details.trim() }) };
    Object.assign(advice, said);
    keepAdvice(jid, said);
    journalEnd(jid, started, 'ok');
  } catch (e: any) {
    if (over.aborted) return journalEnd(jid, started, 'cancelled', 'The request ended before.');
    const why = mask(String(e?.message ?? e), secrets);
    advice.failed = why.length > FAILED_MAX ? `${why.slice(0, FAILED_MAX)}…` : why;
    journalEnd(jid, started, 'failed', why);
  }
}
