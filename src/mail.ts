// Mail (section 17): the hub takes emails for its mailboxes and keeps each of them as a folder, which
// the agents that may read the mailbox find in their containers. It only receives: nobody can send
// anything through it.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import tls from 'node:tls';
import { domainToASCII, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SMTPServer, type SMTPServerSession } from 'smtp-server';
import { config } from './config.ts';
import { dataFolder, isDoor } from './containers.ts';
import { all, get, run, tx } from './db.ts';
import type { Delivery, Known } from './email.ts';

export type Mailbox = {
  id: number;
  name: string;
  // What stands before the domain.
  address: string;
  created_at: number;
};
// `folder` is the name of its folder in the one of the mailbox.
export type Email = Known & { id: number; mailbox_id: number; at: number; folder: string };

// How large an email may be: what most others take.
const LARGEST = 25 * 1024 * 1024;
// With less space on the disk than this an email is put off.
const NEEDED_SPACE = 1024 ** 3;
const DRAFT = 'draft-';

// ---------- mailboxes (ML-1, ML-2) ----------

const ROOT = 'mail';
export const mailboxData = (mailboxId: number) => `${ROOT}/${mailboxId}`;

export const addressOf = ({ address }: Pick<Mailbox, 'address'>) => (config.mailDomain ? `${address}@${config.mailDomain}` : address);

// The record by which the DNS leads emails to the hub (ML-9), as far as the hub knows the names.
export const mailRecord = () => ({ type: 'MX', name: config.mailDomain || null, value: config.publicName || null, priority: 10 });

// Letters and digits that are not taken for each other.
const LETTERS = 'abcdefghijkmnpqrstuvwxyz23456789';

export function createMailbox(name: string): number {
  const address = `${name}-${Array.from(crypto.randomBytes(8), (byte) => LETTERS[byte % LETTERS.length]).join('')}`;
  const { id } = run('INSERT INTO mailboxes (name, address, created_at) VALUES (?, ?, ?)', name, address, Date.now());
  makeFolder(id);
  return id;
}

// Whatever user the container of an agent has must be able to read it.
export function makeFolder(mailboxId: number): void {
  const folder = dataFolder(mailboxData(mailboxId));
  fs.mkdirSync(folder, { recursive: true });
  fs.chmodSync(folder, 0o755);
}

export function removeMailbox(id: number): void {
  run('DELETE FROM mailboxes WHERE id = ?', id);
  fs.rmSync(dataFolder(mailboxData(id)), { recursive: true, force: true });
}

// The mailboxes that an agent can read, by name (ML-6).
export const mailboxesOf = (agentId: number) => all<Mailbox>('SELECT m.* FROM agent_mailboxes a JOIN mailboxes m ON m.id = a.mailbox_id WHERE a.agent_id = ? ORDER BY m.name', agentId);

// Whether something came to one of these mailboxes of the agent after this email (ML-7).
export const hasNewEmail = (agentId: number, names: string[], after: number) => !!get(
  `SELECT 1 FROM emails e JOIN mailboxes m ON m.id = e.mailbox_id JOIN agent_mailboxes a ON a.mailbox_id = m.id
   WHERE a.agent_id = ? AND e.id > ? AND m.name IN (${names.map(() => '?')}) LIMIT 1`, agentId, after, ...names);

const mailboxAt = (address: string) => {
  const at = address.lastIndexOf('@');
  return domainToASCII(address.slice(at + 1)) === config.mailDomain ? get<Mailbox>('SELECT * FROM mailboxes WHERE address = ?', address.slice(0, at).toLowerCase()) : undefined;
};
const placeOf = ({ mailbox_id, folder }: Pick<Email, 'mailbox_id' | 'folder'>) => path.join(dataFolder(mailboxData(mailbox_id)), folder);

// ---------- taking an email (ML-3) ----------

// What the server that sends hears. With a code below 500 it keeps the email and tries again later,
// for days; the others are final.
const refusal = (responseCode: number, message: string) => Object.assign(new Error(message), { responseCode });

// Reads an email in a process of its own (email.ts), which puts its files into `folder`. Several at
// once wait for each other. One that takes too long or too much memory is ended.
const READER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'email.ts');
const AT_ONCE = 4;
const READ_MS = 60_000;
const MOST_MEMORY = 1024 ** 3;
// How much memory a process has, where the system tells it.
function memoryOf(pid?: number): number {
  try { return Number(/^VmRSS:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) * 1024; } catch { return 0; }
}
let reading = 0;
const queue: (() => void)[] = [];

async function read(raw: Buffer, folder: string, at: Date, delivery: Delivery): Promise<Known> {
  if (reading >= AT_ONCE) await new Promise<void>((resolve) => queue.push(resolve));
  reading++;
  try {
    return await new Promise((resolve, reject) => {
      const about = JSON.stringify({ folder, received: at.toISOString(), ...delivery });
      // It is told nothing else, such as the password of the admin.
      const child = execFile(process.execPath, [READER, about], { env: {}, timeout: READ_MS, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }, (e, out) => {
        clearInterval(watching);
        if (e) return reject(e.killed ? new Error('It took too long or too much memory.') : e);
        try { resolve(JSON.parse(out)); } catch (e) { reject(e); }
      });
      const watching = setInterval(() => { if (memoryOf(child.pid) > MOST_MEMORY) child.kill('SIGKILL'); }, 250);
      // It may end before it has heard everything.
      child.stdin!.on('error', () => {});
      child.stdin!.end(raw);
    });
  } catch (e: any) {
    // Nothing that was sent is lost: it is kept as it came.
    console.error(`An email could not be read and is kept as it came: ${String(e.message).split('\n')[0]}`);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    const known: Known = { sender: delivery.envelope || 'unknown', subject: '(could not be read)', confirmed: null, attachments: [{ name: 'email.eml', size: raw.length }] };
    fs.writeFileSync(path.join(folder, 'email.eml'), raw);
    fs.writeFileSync(path.join(folder, 'email.md'), `From: ${known.sender.replace(/\s+/g, ' ')}\nSender: NOT CONFIRMED, anybody can have written this email\nSubject: ${known.subject}\nReceived: ${at.toISOString()}\n\nThe hub could not read this email. It is in email.eml as it came.\n`);
    return known;
  } finally {
    reading--;
    queue.shift()?.();
  }
}

// Puts an email that was read into `folder` into a mailbox. It is copied to where no agent looks and
// then renamed, so that nobody sees a part. Its number is taken for good before that: the numbers grow
// in the order in which agents can see the emails, and none stands for two.
function keep(mailbox: Mailbox, folder: string, at: Date, hash: string, { sender, subject, confirmed, attachments }: Known): void {
  const copy = `${folder}-${mailbox.id}`;
  try {
    fs.cpSync(folder, copy, { recursive: true });
    const about = [...subject.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')].slice(0, 50).join('').replace(/^-|-$/g, '');
    const [id, name] = tx(() => {
      const { id } = run('INSERT INTO emails (mailbox_id, at, sender, subject, confirmed, attachments, hash) VALUES (?, ?, ?, ?, ?, ?, ?)', mailbox.id, at.getTime(), sender, subject, confirmed, JSON.stringify(attachments), hash);
      const name = [String(id).padStart(6, '0'), at.toISOString().slice(0, 10), about].filter(Boolean).join('-');
      run('UPDATE emails SET folder = ? WHERE id = ?', name, id);
      return [id, name] as const;
    });
    try {
      fs.renameSync(copy, placeOf({ mailbox_id: mailbox.id, folder: name }));
    } catch (e) {
      run('DELETE FROM emails WHERE id = ?', id);
      throw e;
    }
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

// How much of emails the hub has in its memory at a time, and how many wait to be read, those included
// whose sender has gone.
const MOST_HELD = 4 * LARGEST;
const MOST_WAITING = 100;
let held = 0;

async function take(stream: Readable, session: SMTPServerSession): Promise<void> {
  const chunks: Buffer[] = [];
  let [size, mine, isTooMuch] = [0, 0, queue.length >= MOST_WAITING];
  const forget = () => {
    held -= mine;
    mine = chunks.length = 0;
  };
  try {
    // Whoever sends listens only after everything was said, so what is not kept is read and forgotten.
    for await (const chunk of stream) {
      size += chunk.length;
      isTooMuch ||= held + chunk.length > MOST_HELD;
      if (isTooMuch || size > LARGEST) { forget(); continue; }
      chunks.push(chunk);
      held += chunk.length;
      mine += chunk.length;
    }
    if (size > LARGEST) throw refusal(552, 'The email is too large.');
    if (isTooMuch) throw refusal(451, 'There are too many emails at once. Try again later.');
    const { bavail, bsize } = fs.statfsSync(config.dataDir);
    if (bavail * bsize < NEEDED_SPACE) throw refusal(452, 'There is no room for emails at the moment.');
    await store(Buffer.concat(chunks.splice(0)), session);
  } finally {
    forget();
  }
}

async function store(raw: Buffer, { envelope, remoteAddress, hostNameAppearsAs }: SMTPServerSession): Promise<void> {
  // A server that did not hear the answer sends the same once more.
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const missing = () => {
    const mailboxes = envelope.rcptTo.map(({ address }) => mailboxAt(address)).filter((m) => m !== undefined);
    if (!mailboxes.length) throw refusal(550, 'There is no such mailbox here.');
    return mailboxes.filter((m) => !get('SELECT 1 FROM emails WHERE mailbox_id = ? AND hash = ?', m.id, hash));
  };
  if (!missing().length) return;
  const folder = dataFolder(`${ROOT}/${DRAFT}${crypto.randomUUID()}`);
  const at = new Date();
  try {
    const known = await read(raw, folder, at, { ip: remoteAddress, helo: hostNameAppearsAs, envelope: envelope.mailFrom ? envelope.mailFrom.address : '' });
    // Meanwhile the same may have come over another connection, or a mailbox may be gone.
    for (const mailbox of missing()) keep(mailbox, folder, at, hash, known);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// ---------- the server ----------

// Servers that send encrypt if they can and do not ask who vouches for the certificate, so the hub
// makes one by itself, once.
async function certificate(): Promise<{ key: Buffer; cert: Buffer }> {
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) => dataFolder(`${ROOT}/${name}`));
  const made = () => {
    const pair = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
    tls.createSecureContext(pair);
    return pair;
  };
  try { return made(); } catch { /* There is none yet, or it was not written to its end. */ }
  await promisify(execFile)('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-subj', '/CN=grimbox', '-addext', `subjectAltName=DNS:${config.mailDomain}`, '-keyout', key, '-out', cert]);
  return made();
}

// One sender may not take all the places: how many connections there are from each, by session. In
// IPv6 a sender has a whole network, the first half of the address.
const MOST_FROM_ONE = 10;
const connected = new Map<string, string>();
function networkOf(address: string): string {
  if (!address.includes(':')) return address;
  const [start, end] = address.split('::').map((part) => part.split(':').filter(Boolean));
  return [...start, ...(end ? Array(Math.max(0, 8 - start.length - end.length)).fill('0') : []), ...(end ?? [])].slice(0, 4).join(':');
}

let server: SMTPServer | undefined;
// Why the hub takes no emails although it has a domain for them.
let failure: string | null = null;
export const mailFailure = () => failure;

// Takes emails from now on, or says why it cannot. `came` is called after each email.
export async function startMail(came: () => void): Promise<void> {
  if (!config.mailDomain) return;
  try { await listen(came); } catch (e: any) {
    failure = `The hub cannot take emails: ${e.message}`;
    console.error(failure);
  }
}

async function listen(came: () => void): Promise<void> {
  const root = dataFolder(ROOT);
  fs.mkdirSync(root, { recursive: true });
  // What was being written when the hub was stopped was not answered either: it comes again.
  for (const name of fs.readdirSync(root)) if (name.startsWith(DRAFT)) fs.rmSync(path.join(root, name), { recursive: true });
  for (const email of all<Email>('SELECT id, mailbox_id, folder FROM emails')) if (!fs.existsSync(placeOf(email))) run('DELETE FROM emails WHERE id = ?', email.id);
  const pair = await certificate().catch((e) => { console.error(`The hub could not make a certificate, so emails reach it without encryption: ${e.message}`); return undefined; });
  server = new SMTPServer({
    ...pair,
    name: config.mailDomain,
    banner: 'grimbox',
    size: LARGEST,
    // Nobody signs in here, so nobody sends anything through it either.
    disabledCommands: pair ? ['AUTH'] : ['AUTH', 'STARTTLS'],
    disableReverseLookup: true,
    maxClients: 200,
    onConnect({ id, localAddress, remoteAddress }, done) {
      if (isDoor(localAddress)) return done(refusal(421, 'There is no mail here.'));
      const network = networkOf(remoteAddress);
      connected.set(id, network);
      done([...connected.values()].filter((n) => n === network).length > MOST_FROM_ONE ? refusal(421, 'There are too many connections from you.') : null);
    },
    onClose({ id }) { connected.delete(id); },
    onRcptTo({ address }, _session, done) { done(mailboxAt(address) ? null : refusal(550, 'There is no such mailbox here.')); },
    onData(stream, session, done) {
      take(stream, session).then(() => {
        done(null, 'The email is taken.');
        came();
      }, (e) => {
        console.error(`An email for ${session.envelope.rcptTo.map(({ address }) => address).join(', ')} was not taken: ${e.message}`);
        done(e.responseCode ? e : refusal(451, 'The email could not be kept. Try again later.'));
      });
    },
  });
  await new Promise<void>((resolve) => {
    server!.on('error', (e: NodeJS.ErrnoException) => {
      // Whoever connects may break off at any time, which is no concern of the hub.
      if (e.syscall !== 'listen') return;
      failure = `The hub cannot listen for emails on ${config.mailHost}:${config.mailPort}: ${e.message}`;
      console.error(failure);
      resolve();
    });
    server!.listen(config.mailPort, config.mailHost, () => {
      console.log(`grimbox takes emails for ${config.mailDomain} on ${config.mailHost}:${config.mailPort}`);
      resolve();
    });
  });
}

export function stopMail(): void {
  server?.close();
}

// ---------- what is kept (ML-8) ----------

export function parseEmail(row: any): Email {
  const { hash, attachments, ...email } = row;
  return { ...email, attachments: JSON.parse(attachments) };
}

// A file of an email: its text, or one that was attached.
export const readEmail = (email: Email, file = 'email.md') => fs.readFileSync(path.join(placeOf(email), file));

export function removeEmailsBefore(time: number): void {
  for (const email of all<Email>('SELECT id, mailbox_id, folder FROM emails WHERE at < ?', time)) {
    fs.rmSync(placeOf(email), { recursive: true, force: true });
    run('DELETE FROM emails WHERE id = ?', email.id);
  }
}
