// The admin's password and sessions (AD-3, AD-6).
import crypto from 'node:crypto';
import type http from 'node:http';
import { config } from './config.ts';
import { get, run } from './db.ts';

const SESSION_COOKIE = 'grimbox_session';
const SESSION_DAYS = 30;

export function passwordIsSet(): boolean {
  return !!get('SELECT 1 FROM admin WHERE id = 1');
}

export function setPassword(password: string): void {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  run('INSERT INTO admin (id, password_hash) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET password_hash = excluded.password_hash',
    `${salt.toString('hex')}:${hash.toString('hex')}`);
}

export function checkPassword(password: string): boolean {
  const row = get<{ password_hash: string }>('SELECT password_hash FROM admin WHERE id = 1');
  if (!row) return false;
  const [salt, hash] = row.password_hash.split(':');
  const given = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 32);
  return crypto.timingSafeEqual(given, Buffer.from(hash, 'hex'));
}

export function newSession(res: http.ServerResponse): void {
  const token = crypto.randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (token, created_at) VALUES (?, ?)', token, Date.now());
  const secure = config.publicUrl.startsWith('https:') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}

function sessionToken(req: http.IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === SESSION_COOKIE) return v;
  }
  return undefined;
}

export function isAdmin(req: http.IncomingMessage): boolean {
  const token = sessionToken(req);
  if (!token) return false;
  return !!get('SELECT 1 FROM sessions WHERE token = ? AND created_at > ?', token, Date.now() - SESSION_DAYS * 86400_000);
}

export function endSession(req: http.IncomingMessage, res: http.ServerResponse): void {
  const token = sessionToken(req);
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}
