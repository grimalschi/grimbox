// Functions: HTTP services of the admin's own, published at /fn/<name>/ (section 15).
import type http from 'node:http';
import { config } from './config.ts';
import { Sleepers, type ImageSource } from './containers.ts';
import { get, getFunction, type Fn } from './db.ts';
import { ServiceRunner, ask, pipe, requestHeaders } from './service.ts';

// The types of the events that tell a function of an approval request and of its end (FN-11).
export const REQUESTED = 'grimbox.approval.requested';
export const ENDED = 'grimbox.approval.ended';

export function functionImage(fn: Fn): ImageSource {
  return fn.kind === 'image' ? { image: fn.image } : { files: fn.files, owner: `function-${fn.id}` };
}

// The sub-folder of the hub's data that belongs to a function (FN-7).
export function functionData(functionId: number): string {
  return `functions/${functionId}`;
}

export function functionUrl(name: string): string {
  return `${config.publicUrl}/fn/${name}/`;
}

// The runner of each function.
export const functionRunners = new Sleepers((functionId) => new ServiceRunner<Fn>({
  what: 'function',
  table: 'functions',
  get: getFunction,
  image: functionImage,
  readySeconds: 60,
  container: (fn) => ({
    name: `fn-${fn.id}`,
    folders: { '/data': functionData(fn.id) },
    env: [],
    guest: fn.sites ? { what: 'function', id: fn.id } : undefined,
  }),
}, functionId));

// One request to a function from the hub itself (FN-11).
export function requestFunction(functionId: number, opts: Parameters<typeof ask>[1]): ReturnType<typeof ask> {
  return functionRunners.of(functionId).use((address) => ask(address, opts));
}

// Passes a request for /fn/<name>/… on to the function, with the name removed from the path (FN-4).
export async function handleFunctionRequest(req: http.IncomingMessage, res: http.ServerResponse, name: string, rest: string): Promise<void> {
  const fn = get<{ id: number }>('SELECT id FROM functions WHERE name = ?', name);
  if (!fn) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('There is no such function.');
    return;
  }
  // FN-11: these events come from the hub alone, so a function can trust the ones it receives.
  if (/^grimbox\./.test(String(req.headers['ce-type']))) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Events of the hub reach a function from the hub only.');
    return;
  }
  try {
    await functionRunners.of(fn.id).use((address) => pipe(req, res, address, rest, requestHeaders(req, `/fn/${name}`)));
  } catch (e: any) {
    // FN-10: the caller is told that the request could not be served.
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end(`The function ${name} could not serve the request: ${String(e.message).split('\n')[0]}`);
  }
}
