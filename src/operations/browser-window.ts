// The operations with which the admin uses the browser of a box (BR-2). The web interface shows
// its screen.
import { closeWindow, openWindow, resetSession, saveSession } from '../browser-window.ts';
import { existingBox } from './existing.ts';
import { conflict, id, operation } from './registry.ts';

// Why it cannot be done at this moment is for whoever asks, and no fault of the hub.
const refuse = <T>(work: Promise<T>): Promise<T> => work.catch((e) => { throw conflict(e.message); });

const session = { type: 'integer', description: 'The number box_browser_start returned' };

operation({
  name: 'box_browser_start',
  description: 'Opens a browser with the session of a box, in which a person signs in to sites for it; the web interface shows it. The box sees nothing of it and goes on meanwhile. One that is still open is closed. Returns its number, `session`.',
  input: { id },
  required: ['id'],
  run: async (b) => ({ session: await refuse(openWindow(existingBox(b.id).id)) }),
});

operation({
  name: 'box_browser_save',
  description: 'Gives the browser of the box what has changed in the session, such as a sign-in, and closes the browser that was opened. The box is woken for it.',
  input: { id, session },
  required: ['id', 'session'],
  run: (b) => refuse(saveSession(existingBox(b.id).id, b.session)),
});

operation({
  name: 'box_browser_reset',
  description: 'Lets the browser of a box forget all cookies and everything that sites have stored in it, so that the box is signed out everywhere, and closes the browser that was opened. The box is woken for it.',
  input: { id },
  required: ['id'],
  run: (b) => refuse(resetSession(existingBox(b.id).id)),
});

operation({
  name: 'box_browser_end',
  description: 'Closes the browser that was opened, without saving anything of its session.',
  input: { id, session },
  required: ['id', 'session'],
  run: (b) => { closeWindow(existingBox(b.id).id, b.session); },
});
