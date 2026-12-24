// Reads one email (ML-4, ML-5). It comes from a stranger and may be made to take forever, so the hub
// runs this in a process of its own, which it can end: `node email.ts <what is known of it, as JSON>`
// takes the email on its standard input, puts its text and its files into a folder and prints the rest.
import { Resolver } from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import { domainToASCII } from 'node:url';
import { convert, type FormatCallback } from 'html-to-text';
import { authenticate } from 'mailauth';
import { getAlignment } from 'mailauth/lib/tools';
import PostalMime, { type Address, type Email } from 'postal-mime';

// The server that delivered it: its address, the name it gave, and the sender it named.
export type Delivery = { ip: string; helo: string; envelope: string };
type Attachment = { name: string; size: number };
// What the hub keeps of an email beside its files. `confirmed` is the domain of the sender, if it
// stands behind the email.
export type Known = { sender: string; subject: string; confirmed: string | null; attachments: Attachment[] };

// ---------- what it says ----------

// Signs that show nothing or turn the direction of the text: with them one text can pass for another,
// or hold what people do not see.
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu;
const oneLine = (text = '', most = 300) => [...text.slice(0, 10_000).replace(HIDDEN, '').replace(/[\s\p{Cc}]+/gu, ' ').trim()].slice(0, most).join('');
// The address is there whole and is the only one, whatever the name before it says.
function written({ name, address }: Address): string {
  const [who, where] = [oneLine(name, 80).replace(/[<>]/g, ''), oneLine(address, 250)];
  return who && where && who !== where ? `${who} <${where}>` : where || who;
}

// Emails are laid out with tables. Those that have columns and no table inside are tables to a reader
// too, unless they are so large that the formatter of such ones would take far too long.
const holds = (element: any, what: (child: any) => boolean): boolean => (element.children ?? []).some((child: any) => what(child) || holds(child, what));
const within = (element: any, name: string): any[] => (element.children ?? []).flatMap((child: any) => (child.name === name ? [child] : within(child, name)));
const [MOST_ROWS, MOST_COLUMNS, MOST_PLACES] = [1000, 50, 20_000];
const spanOf = (cell: any, name: string) => Math.min(Math.max(parseInt(cell.attribs[name], 10) || 1, 1), MOST_COLUMNS);
const table: FormatCallback = (element, walk, builder, options) => {
  const rows = holds(element, ({ name }) => name === 'table') ? [] : within(element, 'tr').map((row) => row.children.filter(({ name }: any) => name === 'td' || name === 'th'));
  let isData = rows.length <= MOST_ROWS && rows.some((cells) => cells.length > 1) && rows.every((cells) => cells.length <= MOST_COLUMNS);
  if (isData) {
    let places = 0;
    for (const cell of rows.flat()) {
      const [columns, down] = [spanOf(cell, 'colspan'), spanOf(cell, 'rowspan')];
      places += columns * down;
      Object.assign(cell.attribs, { colspan: String(columns), rowspan: String(down) });
    }
    isData = places <= MOST_PLACES;
  }
  builder.options.formatters![isData ? 'dataTable' : 'block']!(element, walk, builder, options);
};
const onItsOwn = { leadingLineBreaks: 1, trailingLineBreaks: 1 };
// Many a button is an image, whose name is what it says.
const image: FormatCallback = (element, _walk, builder) => builder.addInline(element.attribs.alt ?? '');

function shown(html: string): string {
  try {
    return convert(html, {
      wordwrap: false,
      formatters: { table, image },
      selectors: [
        { selector: 'table', format: 'table', options: { uppercaseHeaderCells: false, maxColumnWidth: 120 } },
        ...['td', 'th'].map((selector) => ({ selector, format: 'block', options: onItsOwn })),
        ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({ selector, options: { uppercase: false } })),
        { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
        { selector: 'img', format: 'image' },
      ],
    });
  } catch {
    // Nested deeper than any that people write.
    return html.replace(/<[^>]*>/g, ' ');
  }
}

// What people are shown counts: the plain text beside it often says only that there is more.
function textOf({ html, text }: Pick<Email, 'html' | 'text'>): string {
  const tidy = (s: string) => s.replace(HIDDEN, '').split(/\r?\n/).map((line) => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return (html && tidy(shown(html))) || tidy(text ?? '');
}

// A name under which an attached file can be kept, and which no other has.
function fileName(given: string | null, taken: Set<string>): string {
  const plain = oneLine((given ?? '').replaceAll('\\', '/').split('/').pop(), 200).replace(/^[.\s]+/, '');
  const { name, ext } = path.parse(plain || 'attachment');
  for (let n = 1; ; n++) {
    const tried = `${[...name].slice(0, 60).join('')}${n > 1 ? `-${n}` : ''}${[...ext].slice(0, 20).join('')}`;
    if (taken.has(tried.toLowerCase())) continue;
    taken.add(tried.toLowerCase());
    return tried;
  }
}

// ---------- who sent it ----------

const names = new Resolver({ timeout: 3000, tries: 2 });
const resolve = (name: string, type: string): Promise<any> => names.resolve(name, type);

// What stands once in the head of an email. A signature covers the last one of a name, while people are
// shown the first: with a second one put on top a signed email would say something else.
const ONCE = /^(?:from|sender|reply-to|to|cc|subject|date|message-id|mime-version|content-.*)$/;
function headOf(raw: Buffer): { names: Set<string>; isOdd: boolean } {
  const ends = ['\n\r\n', '\n\n'].map((end) => raw.indexOf(end)).filter((at) => at >= 0);
  const names = [...raw.toString('latin1', 0, Math.min(raw.length, ...ends)).matchAll(/^([!-9;-~]+)[ \t]*:/gm)].map(([, name]) => name.toLowerCase());
  const once = names.filter((name) => ONCE.test(name));
  return { names: new Set(names), isOdd: new Set(once).size !== once.length };
}

const split = (address: string) => { const at = address.lastIndexOf('@'); return [address.slice(0, at).toLowerCase(), domainToASCII(address.slice(at + 1))]; };

// The domain of the sender, if its owner has signed the email or lets this server send for it.
// Without that anybody can have written it. Fails when the DNS does not say.
export async function confirmedDomain(raw: Buffer, address: string, { ip, helo, envelope }: Delivery, resolver = resolve): Promise<string | null> {
  const { names, isOdd } = headOf(raw);
  // An address with quotes or signs that mean something else is not one of a service.
  if (isOdd || !/^[^\s"(),:;<>@[\\\]]+@[^\s"(),:;<>@[\\\]]+$/.test(address)) return null;
  const { dkim, spf, dmarc } = await authenticate(raw, { ip, helo, sender: envelope, mta: 'localhost', disableArc: true, disableBimi: true, resolver });
  // It names one sender, which is the one that people are shown.
  if (dkim.headerFrom?.length !== 1 || String(split(dkim.headerFrom[0])) !== String(split(address))) return null;
  const [, domain] = split(address);
  const covers = (keys = '') => !names.has('subject') || /(?:^|:)\s*subject\s*(?::|$)/i.test(keys);
  const signed = dkim.results.filter(({ status, signingHeaders }) => status.result === 'pass' && !status.underSized && covers(signingHeaders?.keys)).map((r) => r.signingDomain!);
  const sent = spf && spf.status.result === 'pass' && spf.domain ? [spf.domain] : [];
  if (dmarc && ['pass', 'none'].includes(dmarc.status.result) && getAlignment(domain, [...signed, ...sent])) return domain;
  if ([...dkim.results, spf, dmarc].some((r) => r && r.status.result === 'temperror')) throw new Error('The DNS did not answer.');
  return null;
}

// ---------- the program ----------

// How many attached files are kept, and how long the DNS may take to answer, being asked twice.
const MOST_FILES = 100;
const ASK_MS = 20_000;

const SENDER = {
  confirmed: (domain: string) => `confirmed, ${domain} stands behind this email`,
  not: 'NOT CONFIRMED, anybody can have written this email',
  unknown: 'NOT CHECKED, the DNS did not answer, so anybody can have written this email',
};

if (import.meta.main) {
  const { folder, received, ...delivery }: Delivery & { folder: string; received: string } = JSON.parse(process.argv[2]);
  const raw = await buffer(process.stdin);
  const email = await PostalMime.parse(raw);
  const ask = () => confirmedDomain(raw, email.from?.address ?? '', delivery);
  const found = await Promise.race([ask().catch(() => wait(2000).then(ask)).catch(() => undefined), wait(ASK_MS, undefined)]);
  const confirmed = found ?? null;
  const taken = new Set(['email.md', 'email.html']);
  const files = email.attachments.slice(0, MOST_FILES).map(({ filename, content }) => ({ name: fileName(filename, taken), content: Buffer.from(content as ArrayBuffer) }));
  const known: Known = {
    sender: (email.from && written(email.from)) || 'unknown',
    subject: oneLine(email.subject) || '(no subject)',
    confirmed,
    attachments: files.map(({ name, content }) => ({ name, size: content.length })),
  };
  const more = email.attachments.length - files.length;
  const text = [
    `From: ${known.sender}`,
    `Sender: ${confirmed ? SENDER.confirmed(confirmed) : found === null ? SENDER.not : SENDER.unknown}`,
    `To: ${oneLine((email.to ?? []).slice(0, 20).map(written).join(', ')) || 'not said'}`,
    `Subject: ${known.subject}`,
    `Received: ${received}`,
    ...(files.length ? [`Attachments: ${files.map(({ name }) => name).join(', ')}${more ? `, and ${more} more that were not kept` : ''}`] : []),
    '',
    textOf(email),
    '',
  ].join('\n');
  // Whatever user the container of an agent has must be able to read it.
  process.umask(0o022);
  fs.mkdirSync(folder, { recursive: true });
  for (const { name, content } of [{ name: 'email.md', content: text }, ...(email.html ? [{ name: 'email.html', content: email.html }] : []), ...files]) fs.writeFileSync(path.join(folder, name), content);
  process.stdout.write(JSON.stringify(known), () => process.exit());
}
