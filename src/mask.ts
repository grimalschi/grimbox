// What stands in place of a secret wherever an agent may read it (CON-2, AD-11).
export const MASK = '********';

// Replaces every occurrence of the given secret values in a text by the mask.
export function mask(text: string, secrets: unknown[]): string {
  for (const s of secrets) if (typeof s === 'string' && s.length >= 4) text = text.split(s).join(MASK);
  return text;
}

// Text an agent chose the length of is kept up to this many characters (J-1).
const KEPT = 20_000;

export function cut(text: string): string {
  return text.length <= KEPT ? text : `${text.slice(0, KEPT)}… (cut; ${text.length} characters in all)`;
}

// The same for what was printed, of which the end says most.
export function cutBefore(text: string): string {
  return text.length <= KEPT ? text : `(cut; ${text.length} characters in all) …${text.slice(-KEPT)}`;
}
