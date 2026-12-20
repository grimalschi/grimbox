// The hub as its own OAuth authorization server for endpoints (EP-5).
import crypto from 'node:crypto';
import type http from 'node:http';
import { config } from './config.ts';
import { get, run } from './db.ts';
import { checkPassword } from './auth.ts';
import { esc, page } from './html.ts';

const ACCESS_S = 3600;
const REFRESH_S = 30 * 86400;
const CODE_S = 600;

type PendingCode = { clientId: string; redirectUri: string; challenge: string; endpointId: number; expires: number };
const codes = new Map<string, PendingCode>();

const random = () => crypto.randomBytes(32).toString('base64url');

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(body));
}

function html(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body);
}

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

export function register(res: http.ServerResponse, body: any): void {
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || !uris.every((u) => typeof u === 'string')) {
    return json(res, 400, { error: 'invalid_redirect_uri', error_description: 'redirect_uris is required' });
  }
  const clientId = random();
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : 'MCP client';
  run('INSERT INTO oauth_clients (client_id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)', clientId, name, JSON.stringify(uris), Date.now());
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
<p class="muted"><b>${esc(client.name)}</b> asks to use the endpoint <code>${esc(endpoint.name)}</code>.
Enter the admin password to allow it.</p>
${error ? `<p class="error-box">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/authorize">${hidden}
<label class="field"><span>Admin password</span><input type="password" name="password" autofocus required></label>
<div class="row-actions"><button class="btn primary" type="submit">Allow access</button></div>
</form>`);
}

export function authorizeGet(res: http.ServerResponse, p: AuthorizeParams): void {
  const v = validate(p);
  if (v.error) return html(res, 400, page('Sign in', `<h1>Cannot sign in</h1><p class="error-box">${esc(v.error)}</p>`));
  html(res, 200, authorizeForm(p, v.client, v.endpoint));
}

export function authorizePost(res: http.ServerResponse, p: AuthorizeParams): void {
  const v = validate(p);
  if (v.error) return html(res, 400, page('Sign in', `<h1>Cannot sign in</h1><p class="error-box">${esc(v.error)}</p>`));
  if (!checkPassword(p.password ?? '')) return html(res, 401, authorizeForm(p, v.client, v.endpoint, 'The password is not correct.'));
  const code = random();
  codes.set(code, { clientId: p.client_id, redirectUri: p.redirect_uri, challenge: p.code_challenge, endpointId: v.endpoint.id, expires: Date.now() + CODE_S * 1000 });
  const target = new URL(p.redirect_uri);
  target.searchParams.set('code', code);
  if (p.state) target.searchParams.set('state', p.state);
  target.searchParams.set('iss', config.publicUrl);
  res.writeHead(302, { Location: target.toString() });
  res.end();
}

function issue(res: http.ServerResponse, clientId: string, endpointId: number): void {
  const access = random();
  const refresh = random();
  const now = Date.now();
  run(`INSERT INTO oauth_tokens (token, kind, endpoint_id, client_id, expires_at) VALUES (?, 'access', ?, ?, ?)`, access, endpointId, clientId, now + ACCESS_S * 1000);
  run(`INSERT INTO oauth_tokens (token, kind, endpoint_id, client_id, expires_at) VALUES (?, 'refresh', ?, ?, ?)`, refresh, endpointId, clientId, now + REFRESH_S * 1000);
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
    return issue(res, c.clientId, c.endpointId);
  }
  if (p.grant_type === 'refresh_token') {
    const t = get<{ endpoint_id: number; client_id: string; expires_at: number }>(
      `SELECT * FROM oauth_tokens WHERE token = ? AND kind = 'refresh'`, p.refresh_token ?? '');
    if (!t || t.expires_at < Date.now() || (p.client_id && p.client_id !== t.client_id)) {
      return json(res, 400, { error: 'invalid_grant', error_description: 'The refresh token is not valid.' });
    }
    run('DELETE FROM oauth_tokens WHERE token = ?', p.refresh_token);
    return issue(res, t.client_id, t.endpoint_id);
  }
  json(res, 400, { error: 'unsupported_grant_type' });
}
