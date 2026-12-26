// What an operation is asked for by its number, or why there is none.
import { get, getBox, getConnection, type Box, type Connection } from '../db.ts';
import { entryNamed } from '../entries.ts';
import { missing } from './registry.ts';

export function existingBox(boxId: number): Box {
  const box = getBox(boxId);
  if (!box) throw missing('There is no such box.');
  return box;
}

export function existingConnection(connectionId: number): Connection {
  const c = getConnection(connectionId);
  if (!c) throw missing('There is no such connection.');
  return c;
}

export function existingWebhook(webhookId: number) {
  const row = get<{ box_id: number; name: string }>(`SELECT box_id, name FROM entries WHERE id = ? AND section = 'webhooks'`, webhookId);
  const webhook = row && entryNamed(row.box_id, 'webhooks', row.name);
  if (!webhook?.says) throw missing('There is no such webhook.');
  return webhook;
}
