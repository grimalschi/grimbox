// The one operation that shows secrets (AD-11).
import { getBox } from '../db.ts';
import { webhookAddress } from '../webhooks.ts';
import { existingConnection, existingWebhook } from './existing.ts';
import { operation, missing, text } from './registry.ts';

const KINDS: Record<string, (id: number, name: string) => string | undefined> = {
  connection_value: (id, name) => existingConnection(id).vals[name],
  connection_client_secret: (id) => { const { client } = existingConnection(id).oauth; return client?.manual ? client.client_secret ?? '' : ''; },
  webhook_address: (id) => webhookAddress(existingWebhook(id)),
  box_variable: (id, name) => getBox(id)?.env.find((e) => e.name === name)?.value,
};

operation({
  name: 'secret_show',
  description: 'Returns one secret that other operations do not return: a value of a connection, the secret of an OAuth client that was entered by hand, the address of a webhook, or an environment variable of a box.',
  input: {
    kind: { enum: Object.keys(KINDS) },
    id: { type: 'integer', description: 'The identifier of the connection, the webhook or the box' },
    name: text('The name of the value or of the variable'),
  },
  required: ['kind', 'id'],
  run: (b) => {
    const value = KINDS[b.kind](b.id, b.name ?? '');
    if (value === undefined) throw missing('There is no such value.');
    return { value };
  },
});
