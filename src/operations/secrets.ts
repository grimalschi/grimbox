// The one operation that shows secrets (AD-11).
import { get, getAgent, getFunction } from '../db.ts';
import { approvalAddress } from '../approvals.ts';
import { agentAddress } from '../agents.ts';
import { triggerAddress } from '../triggers.ts';
import { existingConnection } from './connections.ts';
import { existingTrigger } from './triggers.ts';
import { operation, invalid, missing, text } from './registry.ts';

operation({
  name: 'secret_show',
  description: 'Returns one secret that other operations do not return: a secret value of a connection, a secret environment variable of a function or of a hosted agent, the secret of an OAuth client entered by hand, a key of an endpoint, the address of the interface of a hosted agent or of one of its triggers, or one of the two addresses that decide a waiting approval request.',
  input: {
    kind: { enum: ['connection_value', 'connection_oauth_client_secret', 'function_value', 'agent_value', 'agent_address', 'trigger_address', 'key', 'approval_address'] },
    id: { type: 'integer', description: 'The identifier of the connection, the function, the agent, the trigger, the key or the approval request.' },
    name: text('For a value: the name of the field or of the environment variable. For the address of an approval request: approve or reject.'),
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
    if (b.kind === 'trigger_address') return { value: triggerAddress(existingTrigger(b.id)) };
    if (b.kind === 'agent_address') {
      if (!getAgent(b.id)) throw missing('There is no such agent.');
      return { value: agentAddress(b.id) };
    }
    if (b.kind === 'function_value' || b.kind === 'agent_value') {
      const service = b.kind === 'agent_value' ? getAgent(b.id) : getFunction(b.id);
      const variable = service?.env.find((e) => e.name === b.name);
      if (!variable) throw missing('There is no such environment variable.');
      return { value: variable.value };
    }
    const c = existingConnection(b.id);
    if (b.kind === 'connection_oauth_client_secret') return { value: c.oauth.client?.manual ? c.oauth.client.client_secret ?? '' : '' };
    if (b.name === undefined) throw invalid('Name the field.');
    return { value: c.vals[b.name] ?? '' };
  },
});
