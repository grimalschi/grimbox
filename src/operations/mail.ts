// Operations on the mailboxes of boxes (section 19). The emails themselves are files of the box.
import { config } from '../config.ts';
import { get } from '../db.ts';
import { addressOf, createMailbox, mailFailure, mailRecord, mailboxesOf, removeMailbox, type Mailbox } from '../mail.ts';
import { existingBox } from './existing.ts';
import { operation, invalid, missing, conflict, id, text } from './registry.ts';

operation({
  name: 'mail_get',
  reads: true,
  description: 'Tells whether the hub can take emails: the domain of its addresses, null when it does not know its own name, why it takes none if it cannot, and in dns the record that leads emails to it, whose value has to be a name that leads straight to the machine of the hub.',
  input: {},
  run: () => ({ domain: config.mailDomain || null, error: mailFailure(), dns: mailRecord() }),
});

operation({
  name: 'mailbox_create',
  description: 'Gives a box an address at which it gets emails, and returns it: the name, some letters that nobody can guess, and the domain for mail. Whoever has the address can write to it. The box finds each email as a folder in /mail/<name>. Nothing can be sent from it.',
  input: { box_id: id, name: text('What it is for, for example bank') },
  required: ['box_id', 'name'],
  run: (b) => {
    const { id: boxId } = existingBox(b.box_id);
    if (!config.mailDomain) throw conflict('The hub has no domain for mail, because it does not know its own name. It is started with its address in GRIMBOX_PUBLIC_URL.');
    const name = b.name.trim();
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name)) throw invalid('The name of a mailbox has lowercase letters, digits, _ and -, up to 40, and begins with a letter.');
    if (mailboxesOf(boxId).some((mailbox) => mailbox.name === name)) throw conflict('The box has a mailbox of this name.');
    const created = createMailbox(boxId, name);
    return { id: created.id, address: addressOf(created) };
  },
});

operation({
  name: 'mailbox_remove',
  description: 'Removes a mailbox of a box with all emails in it. What is sent to its address after that is refused.',
  input: { id },
  required: ['id'],
  run: (b) => {
    const mailbox = get<Mailbox>('SELECT * FROM mailboxes WHERE id = ?', b.id);
    if (!mailbox) throw missing('There is no such mailbox.');
    removeMailbox(mailbox);
  },
});
