// What the containers of boxes are built from (BX-4).
import fs from 'node:fs';
import path from 'node:path';
import { builtImageName, type Built } from './containers.ts';
import type { Box } from './db.ts';
import { ofBox } from './places.ts';

const givenImage = (container: 'standard' | 'browser'): Built =>
  ({ files: [{ path: 'Dockerfile', content: fs.readFileSync(path.join(ofBox, 'Dockerfile'), 'utf8') }], owner: `box-${container}`, target: container });

// An own container can begin with `FROM standard` or `FROM browser`. It lies on that one then, which all boxes share, and is
// built anew when a version of the hub brings another. A stage of the Dockerfile can have such a name too, and is meant then.
export function imageOf({ id, container, files }: Pick<Box, 'id' | 'container' | 'files'>): Built {
  if (container !== 'own') return givenImage(container);
  const bases: Built[] = [];
  const lay = (dockerfile: string) => dockerfile.replace(/^(\s*FROM\s+)(standard|browser)(?=\s|$)/gim, (line, from, name) => {
    if (new RegExp(`\\sAS\\s+${name}\\s*$`, 'im').test(dockerfile)) return line;
    const base = givenImage(name.toLowerCase());
    bases.push(base);
    return `${from}${builtImageName(base)}`;
  });
  return { files: files.map((file) => (file.path === 'Dockerfile' ? { ...file, content: lay(file.content) } : file)), owner: `box-${id}`, bases };
}
