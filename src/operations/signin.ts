// Operations of the sign-in terminal (section 13) and the one operation that shows secrets (AD-11).
import { get, getFunction, getServer } from '../db.ts';
import { startSignIn, readSignIn, writeSignIn, resizeSignIn, endSignIn } from '../signin.ts';
import { approvalAddress } from '../approvals.ts';
import { existingConnection } from './connections.ts';
import { operation, invalid, missing, conflict, MASK, id, text } from './registry.ts';

const connection_id = id;

// What the sign-in layer refuses is a state the caller can see, not a fault of the hub.
function refuse<T>(fn: () => T): T {
  try { return fn(); } catch (e: any) { throw conflict(e.message); }
}

operation({
  name: 'signin_start',
  description: 'Starts the sign-in command of a connection in its container, in place of the server. Read what it prints with signin_read and answer with signin_write. Calls of the connection\'s tools wait until the sign-in ends.',
  input: { connection_id },
  required: ['connection_id'],
  run: (b) => {
    const c = existingConnection(b.connection_id);
    if (c.server_id === null) throw conflict('The hub itself has no sign-in.');
    if (!getServer(c.server_id)?.signin.length) throw conflict('This server has no sign-in command.');
    refuse(() => startSignIn(c.id));
  },
});

operation({
  name: 'signin_read',
  description: 'Returns what the sign-in command has printed since the last read, as terminal output. With nothing new it waits up to 20 seconds. `ended` says that the sign-in is over.',
  input: { connection_id },
  required: ['connection_id'],
  run: (b) => readSignIn(b.connection_id),
});

operation({
  name: 'signin_write',
  description: 'Passes what was typed to the sign-in command. End a line with \\n to press Enter.',
  input: { connection_id, input: text('The characters to type') },
  required: ['connection_id', 'input'],
  redact: (b) => ({ ...b, input: MASK }),
  run: (b) => { refuse(() => writeSignIn(b.connection_id, b.input)); },
});

operation({
  name: 'signin_resize',
  description: 'Tells the sign-in command the size of the terminal it is shown in.',
  input: { connection_id, columns: { type: 'integer', minimum: 1 }, rows: { type: 'integer', minimum: 1 } },
  required: ['connection_id', 'columns', 'rows'],
  run: (b) => { refuse(() => resizeSignIn(b.connection_id, b.columns, b.rows)); },
});

operation({
  name: 'signin_end',
  description: 'Ends the sign-in of a connection and stops its command. The server starts again with the next call.',
  input: { connection_id },
  required: ['connection_id'],
  run: (b) => { endSignIn(b.connection_id); },
});

operation({
  name: 'secret_show',
  description: 'Returns one secret that other operations do not return: a secret value of a connection, a secret environment variable of a function, the secret of an OAuth client entered by hand, a key of an endpoint, or one of the two addresses that decide a waiting approval request.',
  input: {
    kind: { enum: ['connection_value', 'connection_oauth_client_secret', 'function_value', 'key', 'approval_address'] },
    id: { type: 'integer', description: 'The identifier of the connection, the function, the key or the approval request' },
    name: text('For a value: the name of the field or of the environment variable. For an address: approve or reject.'),
  },
  required: ['kind', 'id'],
  // AD-11: as a tool this operation is turned off in a new hub.
  offByDefault: true,
  run: (b) => {
    if (b.kind === 'key') {
      const key = get<{ key: string }>('SELECT key FROM keys WHERE id = ?', b.id);
      if (!key) throw missing('There is no such key.');
      return { value: key.key };
    }
    if (b.kind === 'approval_address') {
      if (b.name !== 'approve' && b.name !== 'reject') throw invalid('Name the address: approve or reject.');
      const address = approvalAddress(b.id, b.name);
      if (!address) throw missing('There is no such waiting approval request.');
      return { value: address };
    }
    if (b.kind === 'function_value') {
      const variable = getFunction(b.id)?.env.find((e) => e.name === b.name);
      if (!variable) throw missing('There is no such environment variable.');
      return { value: variable.value };
    }
    const c = existingConnection(b.id);
    if (b.kind === 'connection_oauth_client_secret') return { value: c.oauth.client?.manual ? c.oauth.client.client_secret ?? '' : '' };
    if (b.name === undefined) throw invalid('Name the field.');
    return { value: c.vals[b.name] ?? '' };
  },
});
