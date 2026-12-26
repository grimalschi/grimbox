// Where the things of a box are: in the data of the hub, and in its containers.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// The web interface as `npm run build` leaves it.
export const WEB = path.join(root, 'web', 'dist');
// What the hub has for boxes: the files of its containers, and what the two folders of a new one begin with.
export const ofBox = path.join(root, 'box');

// The data of a box, as a sub-folder of the hub's data, and what is in it: the folder it works in and its home (BX-1).
export const boxData = (boxId: number) => `boxes/${boxId}`;
export const FOLDERS = { files: '/workspace', home: '/home/agent' };
// What the hub has of a box for as long as something runs for it beside it.
export const runsOf = (boxId: number) => `${boxData(boxId)}/runs`;

// Whoever works in a box is no root, also where the image has nobody else (BX-5): this user and group.
export const NOBODY_SPECIAL = '1000:1000';

// Where a box has the programs that it publishes, and where in its container what it has published lies, each version
// in a folder of its own (OF-4).
export const PROGRAMS = `${FOLDERS.files}/programs`;
export const PUBLISHED = '/published';

// Where Claude Code looks for instructions and settings that are not the user's own. The command `hub` lies there too.
export const SYSTEM = '/etc/claude-code';

// Where a box finds the emails of its mailboxes, each mailbox a folder that it can only read (ML-6), and where they are.
export const MAIL = '/mail';
export const mailData = (boxId: number) => `${boxData(boxId)}/mail`;

// What the hub brings into any container lies there: Claude Code, a shell and, for a container that has next to
// nothing, the usual commands (BX-5).
export const LENT = '/opt/grimbox';
export const BUSYBOX = `${LENT}/bin/busybox`;

// The sub-folder of the hub's data that belongs to a connection (CN-6).
export const connectionData = (connectionId: number) => `connections/${connectionId}`;
