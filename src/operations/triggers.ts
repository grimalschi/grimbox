// Operations on the triggers of hosted agents (HA-21).
import crypto from 'node:crypto';
import { get, run } from '../db.ts';
import { HttpError } from '../http.ts';
import { validatorOf } from '../schema.ts';
import { callTrigger, getTrigger, type Trigger } from '../triggers.ts';
import { existingAgent } from './agents.ts';
import { operation, invalid, missing, conflict, id, text } from './registry.ts';

const schema = (description: string) => ({ type: 'object', description });
const parts = {
  name: text('What it is called, for example Approval check'),
  instruction: text('What the agent is to do with what comes in'),
  input: schema('The JSON Schema (draft 7) of what comes in; a request that does not fit is refused'),
  output: schema('The JSON Schema (draft 7) of the answer, an object; the agent has to keep to it'),
};

export function existingTrigger(triggerId: number): Trigger {
  const trigger = getTrigger(triggerId);
  if (!trigger) throw missing('There is no such trigger.');
  return trigger;
}

function checked(t: Pick<Trigger, 'agent_id' | 'name' | 'instruction' | 'input' | 'output'>, own = 0): typeof t {
  const [name, instruction] = [t.name.trim(), t.instruction.trim()];
  if (!name) throw invalid('The trigger needs a name.');
  if (!instruction) throw invalid('Say what the agent is to do.');
  for (const [what, given] of [['input', t.input], ['output', t.output]] as const) {
    try { validatorOf(given); } catch (e: any) { throw invalid(`The ${what} schema is not valid: ${e.message}`); }
  }
  if (t.output.type !== 'object') throw invalid('The output schema has to describe an object: its "type" is "object".');
  if (get('SELECT 1 FROM triggers WHERE agent_id = ? AND name = ? AND id != ?', t.agent_id, name, own)) throw conflict('Another trigger of this agent has this name.');
  return { ...t, name, instruction };
}

operation({
  name: 'trigger_create',
  description: 'Creates a trigger of a hosted agent: an address to which a program sends JSON with POST, and which answers with JSON from the agent. secret_show returns the address. The agent is woken for each call and thinks about it in a chat of its own.',
  input: { agent_id: id, ...parts },
  required: ['agent_id', 'name', 'instruction', 'input', 'output'],
  run: (b) => {
    existingAgent(b.agent_id);
    const t = checked(b);
    return { id: run('INSERT INTO triggers (agent_id, name, instruction, input, output, key) VALUES (?, ?, ?, ?, ?, ?)',
      t.agent_id, t.name, t.instruction, JSON.stringify(t.input), JSON.stringify(t.output), crypto.randomBytes(32).toString('base64url')).id };
  },
});

operation({
  name: 'trigger_update',
  description: 'Changes a trigger of a hosted agent. What is not given stays as it is; its address stays the same.',
  input: { id, ...parts },
  required: ['id'],
  run: ({ id: triggerId, ...changes }) => {
    const old = existingTrigger(triggerId);
    const t = checked({ ...old, ...changes }, old.id);
    run('UPDATE triggers SET name = ?, instruction = ?, input = ?, output = ? WHERE id = ?', t.name, t.instruction, JSON.stringify(t.input), JSON.stringify(t.output), old.id);
  },
});

operation({
  name: 'trigger_remove',
  description: 'Removes a trigger of a hosted agent. Its address is of no use any more.',
  input: { id },
  required: ['id'],
  run: (b) => { run('DELETE FROM triggers WHERE id = ?', existingTrigger(b.id).id); },
});

operation({
  name: 'trigger_call',
  description: 'Calls a trigger of a hosted agent as a request to its address does, and returns the answer of the agent.',
  input: { id, input: { description: 'What the agent is given; it has to fit the input schema' } },
  required: ['id', 'input'],
  run: async (b) => {
    const trigger = existingTrigger(b.id);
    try {
      return { output: await callTrigger(trigger, b.input) };
    } catch (e) {
      if (e instanceof HttpError) throw e.status === 400 ? invalid(e.message) : conflict(e.message);
      throw e;
    }
  },
});
