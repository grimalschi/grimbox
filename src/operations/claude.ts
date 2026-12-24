// The operations of the sign-in to Claude that the hosted agents share (HA-14).
import { keepSignIn, signInState } from '../claude.ts';
import { finishSignIn, startSignIn } from '../claude-signin.ts';
import { operation, conflict, invalid, MASK, text } from './registry.ts';

// Why it did not work is for whoever signs in to read.
const attempt = <T>(work: Promise<T>): Promise<T> => work.catch((e) => { throw conflict(e.message); });

operation({
  name: 'claude_signin_get',
  description: 'Says whether the hub is signed in to Claude, which it is for all hosted agents, since when, and whether Claude has refused the sign-in since.',
  input: {},
  run: () => signInState(),
});

operation({
  name: 'claude_signin_start',
  description: 'Begins to sign the hub in to Claude with a plan of Claude. Returns `address`, the page of Claude at which a person agrees and is shown a code. claude_signin_finish takes the code. Until then the sign-in the hub has stays.',
  input: {},
  // Whoever signs the hub in decides in whose account the conversations of all agents lie.
  offByDefault: true,
  run: async () => ({ address: await attempt(startSignIn()) }),
});

operation({
  name: 'claude_signin_finish',
  description: 'Signs the hub in to Claude with the code that was shown at the address from claude_signin_start. It lasts for a year.',
  input: { code: text('The code, all of it') },
  required: ['code'],
  offByDefault: true,
  redact: () => ({ code: MASK }),
  run: async (b) => {
    const code = b.code.trim();
    if (!/^[\x21-\x7e]+$/.test(code)) throw invalid('This is not a code of Claude.');
    await attempt(finishSignIn(code));
  },
});

operation({
  name: 'claude_signin_remove',
  description: 'Signs the hub out of Claude. Hosted agents without a token or a key of their own cannot do anything then until somebody signs in again.',
  input: {},
  offByDefault: true,
  run: () => { keepSignIn(); },
});
