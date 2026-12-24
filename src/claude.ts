// Claude, as hosted agents reach it (HA-14): through the hub, which is signed in once for all of them and
// passes on what they say. The sign-in is in no container, so an agent can neither give it away nor put
// one of somebody else in its place.
import type http from 'node:http';
import { checkRequest } from './claude-check.ts';
import { config } from './config.ts';
import { get, run, type Agent } from './db.ts';
import { HttpError, readText, sendJson, SMALL_BODY } from './http.ts';
import { passedOn, pipe } from './service.ts';

const CLAUDE = 'https://api.anthropic.com';

// ---------- the sign-in of the hub ----------

// It lies beside the settings, but it is a secret and not one of them.
const KEY = 'claude_signin';
type SignIn = { token: string; since: number };

function signIn(): SignIn | undefined {
  const row = get<{ value: string }>('SELECT value FROM settings WHERE key = ?', KEY);
  return row && JSON.parse(row.value);
}

// Whether Claude has refused it since.
let isRefused = false;

// Keeps a sign-in in place of the one before, or none.
export function keepSignIn(token?: string): void {
  isRefused = false;
  run('DELETE FROM settings WHERE key = ?', KEY);
  if (token) run('INSERT INTO settings (key, value) VALUES (?, ?)', KEY, JSON.stringify({ token, since: Date.now() }));
}

export function signInState(): { signed_in: boolean; refused: boolean; since: string | null } {
  const kept = signIn();
  return { signed_in: !!kept && !isRefused, refused: isRefused, since: kept ? new Date(kept.since).toISOString() : null };
}

// ---------- what an agent is given ----------

const has = ({ env }: Agent, names: RegExp) => env.some(({ name }) => names.test(name));
// With such a variable an agent reaches Claude by a way of its own, or as somebody else than the hub.
const leadsElsewhere = (agent: Agent) => has(agent, /^(?:ANTHROPIC_BASE_URL|CLAUDE_CODE_USE_\w+)$/);
const hasItsOwn = (agent: Agent) => has(agent, /^(?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)$/);

// Whether an agent cannot do anything until somebody signs the hub in.
export const needsSignIn = (agent: Agent) => !leadsElsewhere(agent) && !hasItsOwn(agent) && !signInState().signed_in;

// The variables with which Claude Code finds the hub in the place of Claude. `proof` is what the hub knows
// the agent by.
export function claudeVariables(agent: Agent, hub: string, proof: string): Record<string, string> {
  if (leadsElsewhere(agent) || (hasItsOwn(agent) && !agent.sites)) return {};
  const ANTHROPIC_BASE_URL = `${hub}/claude`;
  if (hasItsOwn(agent)) return { ANTHROPIC_BASE_URL };
  return {
    ANTHROPIC_BASE_URL,
    CLAUDE_CODE_OAUTH_TOKEN: proof,
    // What Claude Code says besides, about itself for example, goes to Anthropic past the hub, where this
    // token means nothing.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // A token does not say which plan it is of. Without this Claude Code takes a smaller model than it
    // does for every plan: https://code.claude.com/docs/en/model-config#default-model-setting
    ...(!has(agent, /^ANTHROPIC_DEFAULT_MODEL$/) && { ANTHROPIC_DEFAULT_MODEL: 'opus' }),
  };
}

// ---------- passing on ----------

const WHERE = `at ${config.publicUrl}/settings.`;

// Passes on what an agent says to Claude. `isProven` says that the hub knows it to be this agent and signs
// in for it; otherwise it goes on with what it came with. An agent that is kept to a list of sites must not
// leave anything with a stranger this way: neither in the account of somebody else, nor at an address to
// which it sends the servers of Claude (HA-23).
export async function passToClaude(req: http.IncomingMessage, res: http.ServerResponse, path: string, agent: Agent | undefined, isProven: boolean): Promise<void> {
  const refuse = (status: number, type: string, message: string) => sendJson(res, status, { type: 'error', error: { type, message } });
  if (req.method !== 'POST' || !/^\/v1\/messages(?:\/count_tokens)?(?:\?|$)/.test(path)) return refuse(404, 'not_found_error', 'The hub passes on what is said to Claude, and nothing else.');

  // At this status Claude Code neither tries again nor with another model, and shows what the hub says.
  const askToSignIn = (why: string) => refuse(424, 'api_error', why);
  const own = isProven ? signIn() : undefined;
  if (isProven && !own) return askToSignIn(`The hub is not signed in to Claude. Sign in ${WHERE}`);

  const headers = passedOn(req.headers);
  headers.host = new URL(CLAUDE).host;
  // The hub may have to read the answer itself.
  headers['accept-encoding'] = 'identity';

  const isKept = agent?.sites && !agent.sites.includes('*');
  if (isKept) {
    // Both headers can be there, and each can name an account.
    const given = [req.headers.authorization?.replace(/^Bearer /i, ''), req.headers['x-api-key']].filter((it) => it !== undefined);
    if (!isProven && !(given.length && given.every((it) => agent.env.some(({ value }) => value === it)))) {
      return refuse(403, 'permission_error', 'This agent is kept to a list of sites. So it reaches Claude only as the hub, or with a token or a key that is among its environment variables.');
    }
    // Claude reads the request as the hub does.
    for (const name of ['content-encoding', 'cookie']) delete headers[name];
    headers['content-type'] = 'application/json';
  }
  if (own) {
    delete headers['x-api-key'];
    headers.authorization = `Bearer ${own.token}`;
  }

  // That the token of the hub is refused is not the fault of the agent, and nothing it could do anything
  // about. Anything else that is refused may well be: it hears it as it is.
  const isRefusal = async (answer: http.IncomingMessage) => {
    const why = await readText(answer, SMALL_BODY);
    if (!/\btoken\b/i.test(why)) {
      res.writeHead(answer.statusCode!, passedOn(answer.headers));
      return void res.end(why);
    }
    // Somebody may have signed in anew since.
    isRefused = signIn()?.token === own!.token;
    askToSignIn(`Claude does not accept the sign-in of the hub any more. Sign in again ${WHERE}`);
  };
  try {
    await pipe(req, res, CLAUDE, path, headers, {
      through: isKept ? checkRequest() : undefined,
      instead: (answer) => {
        if (own && [401, 403].includes(answer.statusCode!)) return isRefusal(answer);
        if (own && answer.statusCode === 200) isRefused = false;
      },
    });
  } catch (e: any) {
    if (res.headersSent) res.destroy();
    else if (e instanceof HttpError) refuse(e.status, e.status === 403 ? 'permission_error' : 'invalid_request_error', e.message);
    else refuse(502, 'api_error', `The hub could not reach Claude: ${e.message}`);
  }
}
