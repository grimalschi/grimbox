// The admin's password and the sessions of the web interface (AD-3, AD-6).
import crypto from 'node:crypto';
import type http from 'node:http';
import { config } from './config.ts';

const SESSION_COOKIE = 'grimbox_session';
const SESSION_DAYS = 30;

const digest = (text: string) => crypto.createHash('sha256').update(text).digest();

// After this many wrong passwords within a minute the hub refuses every sign-in, with the right
// password too, until a minute has passed since the first of them. Guessing over the network is
// slow then, however many requests arrive at once.
const WRONG_PER_MINUTE = 10;
let wrong: number[] = [];

export function checkPassword(password: string): 'right' | 'wrong' | 'refused' {
  const now = Date.now();
  wrong = wrong.filter((at) => at > now - 60_000);
  if (wrong.length >= WRONG_PER_MINUTE) return 'refused';
  if (crypto.timingSafeEqual(digest(password), digest(config.adminPassword))) return 'right';
  wrong.push(now);
  return 'wrong';
}

export const REFUSED = 'Too many wrong passwords. Try again in a minute.';

// Open sessions, by their token, with the time each was opened. They live in memory: starting the
// hub again, which is also how the password is changed, ends them (AD-3).
const sessions = new Map<string, number>();

// The cookie goes to the API and to the pages of agents only, so a function, which shares the hub's
// address, never receives it.
const cookies = (value: string, maxAge: number) => ['/api', '/agents'].map((path) =>
  `${SESSION_COOKIE}=${value}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${config.publicUrl.startsWith('https:') ? '; Secure' : ''}`);

export function newSession(res: http.ServerResponse): void {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, Date.now());
  res.setHeader('Set-Cookie', cookies(token, SESSION_DAYS * 86400));
}

// A page below the name of the hub can add a cookie of this name, so there may be several.
const sessionTokens = (req: http.IncomingMessage) => (req.headers.cookie ?? '').split(';').map((part) => part.trim().split('=')).filter(([name]) => name === SESSION_COOKIE).map(([, value]) => value);

export function isAdmin(req: http.IncomingMessage): boolean {
  return sessionTokens(req).some((token) => (sessions.get(token) ?? 0) > Date.now() - SESSION_DAYS * 86400_000);
}

export function endSession(req: http.IncomingMessage, res: http.ServerResponse): void {
  for (const token of sessionTokens(req)) sessions.delete(token);
  res.setHeader('Set-Cookie', cookies('', 0));
}
