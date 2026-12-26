// The token by which the hub recognises a box. It stays the same until the hub is started again.
import crypto from 'node:crypto';

const SEED = crypto.randomBytes(32);

export const tokenOf = (boxId: number) => `${boxId}-${crypto.createHmac('sha256', SEED).update(String(boxId)).digest('base64url')}`;

const digest = (text: string) => crypto.createHash('sha256').update(text).digest();
export const isSame = (given: string, right: string) => crypto.timingSafeEqual(digest(given), digest(right));
