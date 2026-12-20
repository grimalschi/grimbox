// The hub as its own OAuth authorization server for endpoints (EP-5).
import crypto from 'node:crypto';
import type http from 'node:http';
import { config } from './config.ts';
import { get, run } from './db.ts';
import { checkPassword, REFUSED } from './auth.ts';
import { esc, page } from './html.ts';
import { sendJson as json, sendHtml as html } from './http.ts';

const ACCESS_S = 3600;
const REFRESH_S = 30 * 86400;
const CODE_S = 600;

type PendingCode = { clientId: string; redirectUri: string; challenge: string; endpointId: number; expires: number };
const codes = new Map<string, PendingCode>();

const random = () => crypto.randomBytes(32).toString('base64url');

export function authorizationServerMetadata(): unknown {
  const u = config.publicUrl;
  return {
    issuer: u,
    authorization_endpoint: `${u}/oauth/authorize`,
    token_endpoint: `${u}/oauth/token`,
    registration_endpoint: `${u}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  };
}

export function protectedResourceMetadata(endpointName: string): unknown {
  return {
    resource: `${config.publicUrl}/mcp/${endpointName}`,
    authorization_servers: [config.publicUrl],
    bearer_methods_supported: ['header'],
  };
}

// Anybody can register an application, so the hub keeps only so many that obtained no access.
const UNUSED_CLIENTS = 1000;

export function register(res: http.ServerResponse, body: any): void {
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(acceptableRedirect)) {
    return json(res, 400, { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be up to ten https addresses, http addresses of this machine, or addresses of an application' });
  }
  const clientId = random();
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : 'MCP client';
  run('INSERT INTO oauth_clients (client_id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)', clientId, name, JSON.stringify(uris), Date.now());
  run(`DELETE FROM oauth_clients WHERE client_id NOT IN (SELECT client_id FROM oauth_grants)
       AND rowid NOT IN (SELECT rowid FROM oauth_clients ORDER BY rowid DESC LIMIT ?)`, UNUSED_CLIENTS);
  json(res, 201, {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  });
}

// Where an authorization code may be sent: an https address, an http address of the same machine,
// or the address of an application, which has a scheme of its own. A scheme a browser handles
// itself is none of these.
const BROWSER_SCHEMES = ['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'ftp:', 'ws:', 'wss:'];

function acceptableRedirect(uri: unknown): boolean {
  if (typeof uri !== 'string' || uri.length > 2000) return false;
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  return !BROWSER_SCHEMES.includes(u.protocol);
}

type AuthorizeParams = Record<string, string>;

function validate(p: AuthorizeParams): { error?: string; client?: any; endpoint?: any } {
  const client = get<{ client_id: string; name: string; redirect_uris: string }>('SELECT * FROM oauth_clients WHERE client_id = ?', p.client_id ?? '');
  if (!client) return { error: 'This application is not registered with the hub.' };
  if (!JSON.parse(client.redirect_uris).includes(p.redirect_uri)) return { error: 'The redirect address does not match the registration.' };
  if (p.response_type !== 'code') return { error: 'Only the authorization code flow is supported.' };
  if (!p.code_challenge || p.code_challenge_method !== 'S256') return { error: 'PKCE with S256 is required.' };
  const prefix = `${config.publicUrl}/mcp/`;
  const resource = (p.resource ?? '').replace(/\/+$/, '');
  if (!resource.startsWith(prefix)) return { error: 'The request does not say which endpoint access is for (the resource parameter is missing or not an endpoint of this hub).' };
  const endpoint = get<{ id: number; name: string }>('SELECT id, name FROM endpoints WHERE name = ?', decodeURIComponent(resource.slice(prefix.length)));
  if (!endpoint) return { error: 'There is no such endpoint.' };
  return { client, endpoint };
}

function authorizeForm(p: AuthorizeParams, client: any, endpoint: any, error = ''): string {
  const hidden = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'resource', 'scope']
    .filter((k) => p[k] !== undefined).map((k) => `<input type="hidden" name="${k}" value="${esc(p[k])}">`).join('');
  return page('Sign in', `
<h1>Give access to an endpoint</h1>
<p class="muted">An application that calls itself <b>${esc(client.name)}</b> asks to use the endpoint <code>${esc(endpoint.name)}</code>.
Access will be handed to <code>${esc(redirectTarget(p.redirect_uri))}</code>. Enter the admin password to allow it.</p>
${error ? `<p class="error-box">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/authorize">${hidden}
<label class="field"><span>Admin password</span><input type="password" name="password" autofocus required></label>
<div class="row-actions"><button class="btn primary" type="submit">Allow access</button></div>
</form>`);
}

// The part of a redirect address that says who receives the access.
function redirectTarget(uri: string): string {
  const u = new URL(uri);
  return u.host ? `${u.protocol}//${u.host}` : `${u.protocol}`;
}

export function authorizeGet(res: http.ServerResponse, p: AuthorizeParams): void {
  const v = validate(p);
  if (v.error) return html(res, 400, page('Sign in', `<h1>Cannot sign in</h1><p class="error-box">${esc(v.error)}</p>`));
  html(res, 200, authorizeForm(p, v.client, v.endpoint));
}

export function authorizePost(res: http.ServerResponse, p: AuthorizeParams): void {
  const v = validate(p);
  if (v.error) return html(res, 400, page('Sign in', `<h1>Cannot sign in</h1><p class="error-box">${esc(v.error)}</p>`));
  const password = checkPassword(p.password ?? '');
  if (password === 'refused') return html(res, 429, authorizeForm(p, v.client, v.endpoint, REFUSED));
  if (password === 'wrong') return html(res, 401, authorizeForm(p, v.client, v.endpoint, 'The password is not correct.'));
  const code = random();
  codes.set(code, { clientId: p.client_id, redirectUri: p.redirect_uri, challenge: p.code_challenge, endpointId: v.endpoint.id, expires: Date.now() + CODE_S * 1000 });
  const target = new URL(p.redirect_uri);
  target.searchParams.set('code', code);
  if (p.state) target.searchParams.set('state', p.state);
  target.searchParams.set('iss', config.publicUrl);
  res.writeHead(302, { Location: target.toString() });
  res.end();
}

// Tokens belong to a grant: the access of one application to one endpoint, which the admin can revoke (EP-5).
function issue(res: http.ServerResponse, grantId: number): void {
  const access = random();
  const refresh = random();
  const now = Date.now();
  run(`INSERT INTO oauth_tokens (token, kind, grant_id, expires_at) VALUES (?, 'access', ?, ?)`, access, grantId, now + ACCESS_S * 1000);
  run(`INSERT INTO oauth_tokens (token, kind, grant_id, expires_at) VALUES (?, 'refresh', ?, ?)`, refresh, grantId, now + REFRESH_S * 1000);
  run('DELETE FROM oauth_tokens WHERE expires_at < ?', now);
  json(res, 200, { access_token: access, token_type: 'Bearer', expires_in: ACCESS_S, refresh_token: refresh });
}

export function token(res: http.ServerResponse, p: Record<string, string>): void {
  if (p.grant_type === 'authorization_code') {
    const c = codes.get(p.code ?? '');
    codes.delete(p.code ?? '');
    if (!c || c.expires < Date.now() || c.clientId !== p.client_id || c.redirectUri !== p.redirect_uri) {
      return json(res, 400, { error: 'invalid_grant', error_description: 'The code is not valid.' });
    }
    const digest = crypto.createHash('sha256').update(p.code_verifier ?? '').digest('base64url');
    if (digest !== c.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed.' });
    run('INSERT INTO oauth_grants (endpoint_id, client_id, created_at) VALUES (?, ?, ?) ON CONFLICT (endpoint_id, client_id) DO NOTHING', c.endpointId, c.clientId, Date.now());
    return issue(res, get<{ id: number }>('SELECT id FROM oauth_grants WHERE endpoint_id = ? AND client_id = ?', c.endpointId, c.clientId)!.id);
  }
  if (p.grant_type === 'refresh_token') {
    // A revoked grant has no tokens left, so its application cannot renew its access.
    const t = get<{ grant_id: number; client_id: string; expires_at: number }>(
      `SELECT t.grant_id, t.expires_at, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
       WHERE t.token = ? AND t.kind = 'refresh'`, p.refresh_token ?? '');
    if (!t || t.expires_at < Date.now() || (p.client_id && p.client_id !== t.client_id)) {
      return json(res, 400, { error: 'invalid_grant', error_description: 'The refresh token is not valid.' });
    }
    run('DELETE FROM oauth_tokens WHERE token = ?', p.refresh_token);
    return issue(res, t.grant_id);
  }
  json(res, 400, { error: 'unsupported_grant_type' });
}
