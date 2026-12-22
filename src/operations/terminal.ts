// The operations of the terminals: the sign-in of a connection (section 13), and the terminal of a
// hosted agent (HA-13). Both are started, read, typed into, resized and ended in the same way.
import { getServer } from '../db.ts';
import { agentRunners } from '../agents.ts';
import { runners } from '../runtime.ts';
import type { Terminal } from '../terminal.ts';
import { existingAgent } from './agents.ts';
import { existingConnection } from './connections.ts';
import { operation, conflict, MASK, id, text } from './registry.ts';

// What a terminal refuses is a state the caller can see, not a fault of the hub.
function refuse<T>(fn: () => T): T {
  try { return fn(); } catch (e: any) { throw conflict(e.message); }
}

// `owner` is the input that says whose terminal it is, and `of` finds it. `runs` says what is
// started and `what` names it.
function terminalOperations(names: string, owner: Record<string, unknown>, of: (b: any) => Terminal, runs: string, what: string, afterwards: string, check = (_b: any) => {}): void {
  const required = Object.keys(owner);
  const input = { ...owner, session: { type: 'integer', description: `The number ${names}_start returned. Without it, the one that runs now.` } };
  operation({
    name: `${names}_start`,
    description: `${runs} One that still runs is ended first. Returns its number, \`session\`. Read what it prints with ${names}_read and answer with ${names}_write.`,
    input: owner,
    required,
    run: (b) => {
      check(b);
      return { session: of(b).start() };
    },
  });
  operation({
    name: `${names}_read`,
    description: `Returns what ${what} has printed since the last read, as terminal output. With nothing new it waits up to 20 seconds. \`ended\` says that it is over.`,
    input,
    required,
    run: (b) => of(b).read(b.session),
  });
  operation({
    name: `${names}_write`,
    description: `Passes what was typed to ${what}. End a line with \\r to press Enter.`,
    input: { ...input, input: text('The characters to type') },
    required: [...required, 'input'],
    redact: (b) => ({ ...b, input: MASK }),
    run: (b) => { refuse(() => of(b).write(b.input, b.session)); },
  });
  operation({
    name: `${names}_resize`,
    description: `Tells ${what} the size of the terminal it is shown in.`,
    input: { ...input, columns: { type: 'integer', minimum: 1 }, rows: { type: 'integer', minimum: 1 } },
    required: [...required, 'columns', 'rows'],
    run: (b) => { refuse(() => of(b).resize(b.columns, b.rows, b.session)); },
  });
  operation({
    name: `${names}_end`,
    description: `Ends ${what}. ${afterwards}`,
    input,
    required,
    run: (b) => { of(b).end(b.session); },
  });
}

terminalOperations(
  'signin', { connection_id: id }, (b) => runners.of(existingConnection(b.connection_id).id).signIn,
  'Starts the sign-in command of a connection in its container, in place of the server. Calls of the connection\'s tools wait until the sign-in ends.',
  'the sign-in command', 'The server starts again with the next call.',
  (b) => {
    const c = existingConnection(b.connection_id);
    if (c.server_id === null) throw conflict('The hub itself has no sign-in.');
    if (!getServer(c.server_id)?.signin.length) throw conflict('This server has no sign-in command.');
  },
);

terminalOperations(
  'agent_terminal', { id }, (b) => agentRunners.of(existingAgent(b.id).id).terminal,
  'Opens a terminal in the container of a hosted agent, in place of its interface: Claude Code in the folder of the agent, and a shell when Claude Code has ended. It is for repairing an agent whose interface does not work. The chats of the agent end meanwhile.',
  'the terminal of a hosted agent', 'The interface starts again with the next use of the agent.',
);
