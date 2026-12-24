// Triggers of hosted agents (HA-21): an address that puts a request to an agent and answers with
// what the agent answers. What goes in and what comes out is checked against a JSON Schema.
import crypto from 'node:crypto';
import type http from 'node:http';
import { config } from './config.ts';
import { get, run } from './db.ts';
import { requestAgent } from './agents.ts';
import { HttpError, LARGE_BODY, readJson, sendJson } from './http.ts';
import { validatorOf, describeErrors } from './schema.ts';

export type Trigger = {
  id: number;
  agent_id: number;
  name: string;
  // What the agent is to do with what comes in.
  instruction: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  key: string;
  called_at: number | null;
  // Why the last call did not succeed.
  error: string | null;
};

// How long an agent may think about one request.
const THINK_MS = 10 * 60_000;

export function parseTrigger(row: any): Trigger {
  return { ...row, input: JSON.parse(row.input), output: JSON.parse(row.output) };
}

export function getTrigger(id: number): Trigger | undefined {
  const row = get('SELECT * FROM triggers WHERE id = ?', id);
  return row && parseTrigger(row);
}

// Whoever has the address can call the trigger, so it is handed out like a secret (AD-11).
export const triggerAddress = ({ id, key }: Trigger) => `${config.publicUrl}/trigger/${id}-${key}`;

function wrong(schema: object, value: unknown, whole: string): string | undefined {
  const validate = validatorOf(schema);
  return validate(value) ? undefined : describeErrors(validate.errors, whole);
}

// Asks the agent and returns its answer, which fits the output schema. Otherwise it fails with the
// status that the caller is given.
export async function callTrigger(trigger: Trigger, input: unknown, signal?: AbortSignal): Promise<unknown> {
  const isWrong = wrong(trigger.input, input, 'the input');
  if (isWrong) throw new HttpError(400, `The input does not fit the schema of the trigger: ${isWrong}.`);
  const limit = AbortSignal.timeout(THINK_MS);
  const note = (error: string | null) => run('UPDATE triggers SET called_at = ?, error = ? WHERE id = ?', Date.now(), error?.slice(0, 2000) ?? null, trigger.id);
  try {
    const { name, instruction, output } = trigger;
    const answer = await requestAgent(trigger.agent_id, '/trigger', { name, instruction, input, output }, signal ? AbortSignal.any([limit, signal]) : limit);
    if (answer.status === 404) throw new Error('The interface of this agent does not know triggers. A newer version of it does.');
    let told: any;
    try { told = JSON.parse(answer.body); } catch { /* told below */ }
    if (answer.status !== 200) throw new Error(String(told?.error ?? `The interface of the agent answered with status ${answer.status}.`));
    const isUnfit = wrong(output, told?.output, 'the answer');
    if (isUnfit) throw new Error(`The answer of the agent does not fit the schema of the trigger: ${isUnfit}.`);
    note(null);
    return told.output;
  } catch (e: any) {
    if (signal?.aborted) throw new HttpError(499, 'The caller went away.');
    const reason = limit.aborted ? `The agent did not answer within ${THINK_MS / 60_000} minutes.` : String(e.message);
    note(reason);
    throw new HttpError(limit.aborted ? 504 : 502, reason);
  }
}

// A request to the address of a trigger.
export async function handleTrigger(req: http.IncomingMessage, res: http.ServerResponse, given: string): Promise<void> {
  const trigger = getTrigger(Number(given.split('-', 1)[0]));
  const [right, key] = [trigger ? `${trigger.id}-${trigger.key}` : '', given].map((text) => crypto.createHash('sha256').update(text).digest());
  if (!trigger || !crypto.timingSafeEqual(right, key)) return sendJson(res, 404, { error: 'There is no trigger at this address.' });
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'A trigger is called with POST and JSON.' });
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  try {
    const input = await readJson(req, LARGE_BODY);
    sendJson(res, 200, await callTrigger(trigger, input ?? {}, gone.signal));
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    if (!res.destroyed) sendJson(res, e.status, { error: e.message });
  }
}
