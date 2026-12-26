// Operations on boxes (section 5) and on what they have published (section 6).
import { commonLimit } from '../allowances.ts';
import { limitText } from '../box-file.ts';
import { boxRunners, fillFolders } from '../boxes.ts';
import { unseenOf } from '../chats.ts';
import { needsSignIn } from '../claude.ts';
import { hasRooms, removeImagesOf } from '../containers.ts';
import { all, get, parseBox, run, type Box, type EnvVar } from '../db.ts';
import { entriesOf, entryNamed } from '../entries.ts';
import { standardFiles } from '../images.ts';
import { addressOf, mailboxesOf } from '../mail.ts';
import { goBack, versionBefore } from '../publish.ts';
import { runners } from '../runtime.ts';
import { forgetSites, listChanged, siteName } from '../sites.ts';
import { connectedToBox, connectionsOf } from '../slots.ts';
import { doNow, pause, tasksOf } from '../tasks.ts';
import { newAddress } from '../webhooks.ts';
import { existingBox, existingWebhook } from './existing.ts';
import { offeredBy, removeConnection, usedBy } from './slots.ts';
import { operation, invalid, missing, conflict, flag, id, text, MASK } from './registry.ts';

const CONTAINERS = ['standard', 'browser', 'own'] as const;
// A timer cannot wait longer than about 24 days.
const LONGEST_S = 2_000_000;
const boxInput = {
  name: text('The name the admin sees'),
  container: { enum: CONTAINERS, description: 'What the box runs in. standard: Debian with Node.js, Bun, Python, git and the usual commands; browser: the same with a browser that Claude uses; own: one that is built from `files`. Claude Code is brought into any of them' },
  files: {
    type: 'array', description: 'For an own container: the files from which the hub builds it, one of them the Dockerfile. Any Linux image can be its base',
    items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false },
  },
  env: {
    type: 'array', description: 'Environment variables. Everything in the box can read them, Claude too: a password that it is not to see belongs into a connection',
    items: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string' }, secret: { type: 'boolean' } }, required: ['name', 'value'], additionalProperties: false },
  },
  sites: {
    type: ['array', 'null'], items: { type: 'string' },
    description: 'The sites it reaches, over HTTP and HTTPS only: example.com is one site, *.example.com every name below it, * every site. null: there is no list, and it reaches everything, this machine and its network included',
  },
  sites_approval: flag('With a list of sites: whether the admin is asked when it wants to reach another one. It waits for the decision, and what is approved stays open until its container is stopped. If false, other sites are refused. true when not given'),
  idle_s: { type: 'integer', minimum: 1, maximum: LONGEST_S, description: 'How long it stays awake when nothing goes on in it, in seconds; five minutes when not given' },
};

// ---------- what defines a box ----------

type Definition = Pick<Box, 'name' | 'container' | 'files' | 'env' | 'sites' | 'sites_approval' | 'idle_s'>;

function checkFiles(given: Box['files'] = []): Box['files'] {
  const files = given.map((f) => ({ path: f.path.trim().replace(/^\/+/, ''), content: f.content }));
  if (files.some((f) => !f.path || f.path.split('/').includes('..'))) throw invalid('Every file needs a relative path.');
  if (new Set(files.map((f) => f.path)).size !== files.length) throw invalid('Two files have the same path.');
  if (!files.some((f) => f.path === 'Dockerfile')) throw invalid('An own container is built from files, one of them the Dockerfile.');
  return files;
}

// `stored` supplies the secret values that are sent back as the mask.
function checkEnv(given: { name: string; value: string; secret?: boolean }[] = [], stored: EnvVar[] = []): EnvVar[] {
  const env = given.map((e): EnvVar => {
    const name = e.name.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw invalid(`'${name}' is not a valid name of an environment variable.`);
    if (e.value !== MASK) return { name, value: e.value, secret: !!e.secret };
    // The mask stands for the value the hub has under this name, for as long as it stays a secret.
    const kept = stored.find((s) => s.name === name && s.secret);
    if (!kept || !e.secret) throw invalid(`Enter the value of ${name}. The hub keeps a masked value only as a secret and under its old name.`);
    return kept;
  });
  if (new Set(env.map((e) => e.name)).size !== env.length) throw invalid('Two environment variables have the same name.');
  return env;
}

function checkSites(given: string[]): string[] {
  return [...new Set(given.map((text) => text.trim()).filter(Boolean).map((text) => {
    const [, below = '', name] = /^(?:https?:\/\/)?(\*\.)?(.*?)\/?$/i.exec(text)!;
    const site = siteName(name);
    if (!site && text !== '*') throw invalid(`'${text}' is not a site. Write one as example.com, every name below it as *.example.com, and every site as *. A part of a site or a port cannot be named.`);
    return site ? below + site : text;
  }))];
}

function definition(b: any, boxId = 0, stored?: EnvVar[]): Definition {
  const { container = 'standard', sites = null, sites_approval = true, idle_s = 300 } = b;
  const name = b.name.trim();
  if (!name) throw invalid('The box needs a name.');
  if (get('SELECT 1 FROM boxes WHERE name = ? AND id != ?', name, boxId)) throw conflict('Another box has this name.');
  return { name, container, files: container === 'own' ? checkFiles(b.files) : [], env: checkEnv(b.env, stored), sites: sites && checkSites(sites), sites_approval, idle_s };
}

const columns = (d: Definition): any[] => Object.values(d).map((value) => (Array.isArray(value) ? JSON.stringify(value) : typeof value === 'boolean' ? Number(value) : value));
const maskEnv = (env: EnvVar[] | undefined) => env?.map((e) => (e.secret ? { ...e, value: MASK } : e));
const redact = (b: any) => ({ ...b, env: maskEnv(b.env) });

// Building an image can take minutes, so nobody waits here for the start. How it went is what box_get returns.
function start(boxId: number): void {
  run('UPDATE boxes SET error = NULL WHERE id = ?', boxId);
  boxRunners.of(boxId).start().catch(() => {});
}

// ---------- boxes ----------

// The mailboxes of a box, with how much has come to each.
const mailOf = (boxId: number) => mailboxesOf(boxId).map((mailbox) => ({
  id: mailbox.id, name: mailbox.name, address: addressOf(mailbox),
  ...get<{ emails: number; last_at: number | null }>('SELECT COUNT(*) AS emails, MAX(at) AS last_at FROM emails WHERE mailbox_id = ?', mailbox.id)!,
}));

const summary = (box: Box) => ({
  id: box.id, name: box.name, container: box.container, state: boxRunners.state(box.id), error: box.error, needs_signin: needsSignIn(box), unseen: unseenOf(box.id),
});

operation({
  name: 'box_list',
  description: 'Lists the boxes, each with its state, the number of its chats that hold something nobody has seen, and whether it can do nothing until somebody signs the hub in to Claude. A box is a folder with everything that belongs to one piece of work, and a container in which Claude Code works in it and which sleeps until it is used.',
  input: {},
  reads: true,
  run: () => all('SELECT * FROM boxes ORDER BY name COLLATE NOCASE').map((row) => summary(parseBox(row))),
});

operation({
  name: 'box_get',
  description: 'Returns one box with everything that defines it (secret values masked), its state and why it could not be started if it could not. `slots`, `webhooks` and `tasks` are what it has published in its file box.yaml, the slots each with the boxes that are connected; `connections` are the slots to which it is connected itself.',
  input: { id },
  required: ['id'],
  reads: true,
  run: (b) => {
    const box = existingBox(b.id);
    const { files, env, idle_s, sites, sites_approval, published_at } = box;
    return {
      ...summary(box), files, env: maskEnv(env), idle_s, sites, sites_approval, mailboxes: mailOf(box.id),
      published_at, can_go_back: versionBefore(box.id) !== undefined, slots: offeredBy(box.id), connections: usedBy(box.id), tasks: tasksOf(box.id),
      webhooks: entriesOf(box.id, 'webhooks').filter(({ says }) => says).map((webhook) => {
        const { id, name, says, state } = webhook;
        return { id, name, title: says!.title, description: says!.description, answers: says!.run ? 'program' : 'claude', ephemeral: says!.ephemeral, limit: limitText(says!.limit ?? commonLimit()), called_at: state.last ?? null, error: state.error ?? null };
      }),
    };
  },
});

operation({
  name: 'box_container_files',
  description: 'Returns the files from which the hub builds the two containers that belong to it, as something to begin one of your own with. Its Dockerfile has two stages, standard and browser, and an own container is built to its last stage.',
  input: {},
  reads: true,
  run: () => ({ files: standardFiles() }),
});

operation({
  name: 'box_create',
  description: 'Creates a box and starts it, without waiting for the start: box_get tells how it went. It needs nothing but a name. Without sites it has an empty list of them and asks for approval of each; with null it reaches everything. A hub that does not run in a container cannot keep it to a list, and gives it none.',
  input: boxInput,
  required: ['name'],
  redact,
  run: (b) => {
    // It reaches nothing that nobody has allowed, unless another list is given or none (ST-1).
    const box = definition({ sites: hasRooms() ? [] : null, ...b });
    const { id: created } = run(`INSERT INTO boxes (${Object.keys(box)}) VALUES (${Object.keys(box).map(() => '?')})`, ...columns(box));
    try {
      fillFolders(created);
    } catch (e: any) {
      run('DELETE FROM boxes WHERE id = ?', created);
      throw new Error(`The folder of the box could not be made: ${e.message}`);
    }
    start(created);
    return { id: created };
  },
});

operation({
  name: 'box_update',
  description: 'Changes a box. What is not given stays as it is. Its container is stopped and started again, without waiting for the start, when what it is made from changes or its variables, or when it gets a list of sites or loses it.',
  input: { id, ...boxInput },
  required: ['id'],
  redact,
  run: async ({ id: boxId, ...changes }) => {
    const old = existingBox(boxId);
    const box = definition({ ...old, ...changes }, boxId, old.env);
    const change = () => { run(`UPDATE boxes SET ${Object.keys(box).map((name) => `${name} = ?`)} WHERE id = ?`, ...columns(box), boxId); };
    const isMadeAnew = (['container', 'files', 'env'] as const).some((what) => JSON.stringify(box[what]) !== JSON.stringify(old[what]));
    if (!old.error && !isMadeAnew && !old.sites === !box.sites) {
      change();
      listChanged(boxId);
      // They may be given another time to sleep after.
      for (const it of [boxRunners.of(boxId), ...connectedToBox(boxId).map((c) => runners.of(c.id))]) it.touch();
      return;
    }
    await boxRunners.of(boxId).change(change);
    listChanged(boxId);
    if (JSON.stringify(old.files) !== JSON.stringify(box.files)) await removeImagesOf(`box-${boxId}`);
    start(boxId);
  },
});

operation({
  name: 'box_restart',
  description: 'Stops the container of a box if it runs and starts it again, without waiting for the start. This is also how to try again after a failure.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const box = existingBox(b.id);
    await boxRunners.of(box.id).stop();
    start(box.id);
  },
});

operation({
  name: 'box_remove',
  description: 'Removes a box: stops its container and deletes its folder with everything in it, its chats, and its connections in both directions with their values and data. box_get says who is connected to it.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const box = existingBox(b.id);
    // Nobody can use what it offers any more, and it uses nothing.
    for (const c of [...connectedToBox(box.id), ...connectionsOf(box.id)]) await removeConnection(c);
    await boxRunners.remove(box.id);
    run('DELETE FROM boxes WHERE id = ?', box.id);
    forgetSites(box.id);
    await removeImagesOf(`box-${box.id}`);
  },
});

operation({
  name: 'box_restore',
  description: 'Goes back to the slots and webhooks that a box had published before the last time, with its programs of then. That holds until the box publishes again. Its tasks stay as they are.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    if (!(await goBack(existingBox(b.id).id))) throw conflict('The box has published nothing before that.');
  },
});

// ---------- tasks (TK-6) ----------

function existingTask(boxId: number, name: string): number {
  const task = entryNamed(existingBox(boxId).id, 'tasks', name);
  if (!task?.says) throw missing('The box has no such task.');
  return task.id;
}
const taskInput = { box_id: id, name: text('The name of the task in box.yaml') };

operation({
  name: 'task_list',
  description: 'Lists the tasks of all boxes, the next one first: what each box does at a certain time or when an email has come, when that is next, when it was done last and why that failed if it did. A box says what its tasks are in its file box.yaml.',
  input: {},
  reads: true,
  run: () => all<{ id: number; name: string }>('SELECT id, name FROM boxes').flatMap((box) => tasksOf(box.id).map((task) => ({ box, ...task }))).sort((a, b) => ((a as any).next ?? Infinity) - ((b as any).next ?? Infinity)),
});

operation({
  name: 'task_do',
  description: 'Does a task of a box at once, whatever the time, without waiting for its end.',
  input: taskInput,
  required: ['box_id', 'name'],
  run: (b) => {
    const why = doNow(existingTask(b.box_id, b.name));
    if (why) throw conflict(why);
  },
});

operation({
  name: 'task_pause',
  description: 'Pauses a task of a box or lets it go on. A paused task is not done, whatever the box says in its file, and what was due meanwhile is not made up for.',
  input: { ...taskInput, paused: flag('true to pause it, false to let it go on') },
  required: ['box_id', 'name', 'paused'],
  run: (b) => { pause(existingTask(b.box_id, b.name), b.paused); },
});

// ---------- webhooks ----------

operation({
  name: 'webhook_address_renew',
  description: 'Gives a webhook another address. The one before answers nothing from then on.',
  input: { id },
  required: ['id'],
  run: (b) => { newAddress(existingWebhook(b.id).id); },
});
