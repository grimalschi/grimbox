// The hub as an OAuth client of remote servers (section 14).
import crypto from 'node:crypto';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { config } from './config.ts';
import { get, run, getConnection, type OAuthState } from './db.ts';

export const CALLBACK_PATH = '/oauth/callback';
export const redirectUrl = () => config.publicUrl + CALLBACK_PATH;

function load(connectionId: number): OAuthState {
  return getConnection(connectionId)?.oauth ?? {};
}

function update(connectionId: number, patch: Partial<OAuthState>): void {
  const o = { ...load(connectionId), ...patch };
  for (const k of Object.keys(o) as (keyof OAuthState)[]) if (o[k] === undefined) delete o[k];
  run('UPDATE connections SET oauth = ? WHERE id = ?', JSON.stringify(o), connectionId);
}

// A client entered by the admin (OA-2) survives invalidation; a registered one does not.
function manualClient(connectionId: number): any {
  const c = load(connectionId).client;
  return c?.manual ? c : undefined;
}

// Keeps everything of one connection's OAuth with the connection (OA-4).
//
// There are two uses. Calls use it to present and renew tokens; when the server asks for a new
// sign-in they only note that one is needed. The sign-in the admin starts (`signIn: true`) is the
// only one that keeps a state and a verifier, so calls arriving meanwhile cannot replace them.
export function oauthProvider(connectionId: number, opts: { signIn?: boolean } = {}): OAuthClientProvider & { authorizationUrl?: string } {
  const signIn = !!opts.signIn;
  const provider: OAuthClientProvider & { authorizationUrl?: string } = {
    get redirectUrl() { return redirectUrl(); },
    get clientMetadata() {
      return {
        client_name: 'grimbox',
        redirect_uris: [redirectUrl()],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    },
    state() {
      const s = `${connectionId}.${crypto.randomBytes(16).toString('base64url')}`;
      if (signIn) update(connectionId, { state: s });
      return s;
    },
    clientInformation() { return load(connectionId).client; },
    saveClientInformation(info) { update(connectionId, { client: info }); },
    // A sign-in the admin starts always asks the authorization server again; working tokens stay until it succeeds.
    tokens() { return signIn ? undefined : load(connectionId).tokens; },
    saveTokens(tokens) { update(connectionId, { tokens, needed: undefined, state: undefined, verifier: undefined }); },
    redirectToAuthorization(url) {
      if (signIn) provider.authorizationUrl = url.toString();
      else update(connectionId, { needed: true });
    },
    saveCodeVerifier(v) { if (signIn) update(connectionId, { verifier: v }); },
    codeVerifier() {
      const v = load(connectionId).verifier;
      if (!v) throw new Error('No sign-in is in progress for this connection.');
      return v;
    },
    saveDiscoveryState(state) { update(connectionId, { discovery: state }); },
    discoveryState() { return load(connectionId).discovery; },
    invalidateCredentials(scope) {
      if (scope === 'all') update(connectionId, { tokens: undefined, discovery: undefined, client: manualClient(connectionId) });
      else if (scope === 'tokens') update(connectionId, { tokens: undefined });
      else if (scope === 'client') update(connectionId, { client: manualClient(connectionId) });
      else if (scope === 'discovery') update(connectionId, { discovery: undefined });
    },
  };
  return provider;
}

export function setManualClient(connectionId: number, clientId: string, clientSecret: string | undefined): void {
  const client = clientId
    ? { client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), manual: true }
    : undefined;
  update(connectionId, { client, tokens: undefined, discovery: undefined, verifier: undefined, state: undefined });
}

// The connection whose sign-in, started by the admin, has this state.
export function connectionForState(state: string): number | undefined {
  const id = Number(state.split('.')[0]);
  const row = get<{ oauth: string }>('SELECT oauth FROM connections WHERE id = ?', id);
  if (!row) return undefined;
  const expected = JSON.parse(row.oauth).state;
  return expected && expected === state ? id : undefined;
}
