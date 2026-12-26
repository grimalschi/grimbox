// What the containers of boxes are built from (BX-4).
import fs from 'node:fs';
import path from 'node:path';
import type { Built } from './containers.ts';
import type { Box, FileEntry } from './db.ts';
import { ofBox } from './places.ts';

// The files from which the hub builds the containers of its own.
export const standardFiles = (): FileEntry[] => [{ path: 'Dockerfile', content: fs.readFileSync(path.join(ofBox, 'Dockerfile'), 'utf8') }];

export function imageOf({ id, container, files }: Pick<Box, 'id' | 'container' | 'files'>): Built {
  return container === 'own' ? { files, owner: `box-${id}` } : { files: standardFiles(), owner: `box-${container}`, target: container };
}
