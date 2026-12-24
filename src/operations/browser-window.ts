// The operations with which the admin uses the browser of a hosted agent (HA-31). The web interface shows
// its screen.
import { closeWindow, openWindow, resetSession, saveSession } from '../browser-window.ts';
import { existingAgent } from './agents.ts';
import { conflict, id, operation } from './registry.ts';

// Why it cannot be done at this moment is for whoever asks, and no fault of the hub.
const refuse = <T>(work: Promise<T>): Promise<T> => work.catch((e) => { throw conflict(e.message); });

const session = { type: 'integer', description: 'The number agent_browser_start returned' };

operation({
  name: 'agent_browser_start',
  description: 'Opens a browser with the session of a hosted agent, in which a person signs in to sites for it; the web interface shows it. The agent sees nothing of it and goes on meanwhile. One that is still open is closed. Returns its number, `session`.',
  input: { id },
  required: ['id'],
  run: async (b) => ({ session: await refuse(openWindow(existingAgent(b.id).id)) }),
});

operation({
  name: 'agent_browser_save',
  description: 'Gives the browser of the agent what has changed in the session, such as a sign-in, and closes the browser that was opened. The agent is woken for it.',
  input: { id, session },
  required: ['id', 'session'],
  run: (b) => refuse(saveSession(existingAgent(b.id).id, b.session)),
});

operation({
  name: 'agent_browser_reset',
  description: 'Lets the browser of a hosted agent forget all cookies and everything that sites have stored in it, so that the agent is signed out everywhere, and closes the browser that was opened. The agent is woken for it.',
  input: { id },
  required: ['id'],
  run: (b) => refuse(resetSession(existingAgent(b.id).id)),
});

operation({
  name: 'agent_browser_end',
  description: 'Closes the browser that was opened, without saving anything of its session.',
  input: { id, session },
  required: ['id', 'session'],
  run: (b) => { closeWindow(existingAgent(b.id).id, b.session); },
});
