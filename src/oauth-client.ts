// The hub as an OAuth client of remote servers (section 14).
import crypto from 'node:crypto';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { config } from './config.ts';
import { get, run, getConnection, type OAuthState } from './db.ts';

export const CALLBACK_PATH = '/oauth/callback';

function load(connectionId: number): OAuthState {
  return getConnection(connectionId)?.oauth ?? {};
}

function update(connectionId: number, patch: Partial<OAuthState>): void {
  const o = { ...load(connectionId), ...patch };
  for (const k of Object.keys(o) as (keyof OAuthState)[]) if (o[k] === undefined) delete o[k];
  run('UPDATE connections SET oauth = ? WHERE id = ?', JSON.stringify(o), connectionId);
}

// Keeps everything of one connection's OAuth with the connection (OA-4).
export function oauthProvider(connectionId: number): OAuthClientProvider {
  return {
    get redirectUrl() { return config.publicUrl + CALLBACK_PATH; },
    get clientMetadata() {
      return {
        client_name: 'grimbox',
        redirect_uris: [config.publicUrl + CALLBACK_PATH],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    },
    state() {
      const s = `${connectionId}.${crypto.randomBytes(16).toString('base64url')}`;
      update(connectionId, { state: s });
      return s;
    },
    clientInformation() { return load(connectionId).client; },
    saveClientInformation(info) { update(connectionId, { client: info }); },
    tokens() { return load(connectionId).tokens; },
    saveTokens(tokens) { update(connectionId, { tokens, authorization_url: undefined }); },
    redirectToAuthorization(url) { update(connectionId, { authorization_url: url.toString() }); },
    saveCodeVerifier(v) { update(connectionId, { verifier: v }); },
    codeVerifier() {
      const v = load(connectionId).verifier;
      if (!v) throw new Error('No sign-in is in progress for this connection.');
      return v;
    },
    saveDiscoveryState(state) { update(connectionId, { discovery: state }); },
    discoveryState() { return load(connectionId).discovery; },
    invalidateCredentials(scope) {
      if (scope === 'all') update(connectionId, { tokens: undefined, discovery: undefined, verifier: undefined, client: manualClient(connectionId) });
      else if (scope === 'tokens') update(connectionId, { tokens: undefined });
      else if (scope === 'client') update(connectionId, { client: manualClient(connectionId) });
      else if (scope === 'verifier') update(connectionId, { verifier: undefined });
      else if (scope === 'discovery') update(connectionId, { discovery: undefined });
    },
  };
}

// A client entered by the admin (OA-2) survives invalidation; a registered one does not.
function manualClient(connectionId: number): any {
  const c = load(connectionId).client;
  return c?.manual ? c : undefined;
}

export function setManualClient(connectionId: number, clientId: string, clientSecret: string): void {
  const client = clientId
    ? { client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), manual: true }
    : undefined;
  update(connectionId, { client, tokens: undefined, discovery: undefined, verifier: undefined, authorization_url: undefined });
}

export function clearSignIn(connectionId: number): void {
  update(connectionId, { tokens: undefined, verifier: undefined, authorization_url: undefined });
}

export function connectionForState(state: string): number | undefined {
  const id = Number(state.split('.')[0]);
  const row = get<{ oauth: string }>('SELECT oauth FROM connections WHERE id = ?', id);
  if (!row) return undefined;
  const expected = JSON.parse(row.oauth).state;
  return expected && expected === state ? id : undefined;
}
