// Puts programs of Alpine into a folder in which they work wherever that folder is mounted: the libraries that
// they need are beside them, and the loader of these, which each program names, is there too.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PLACE = '/opt/grimbox';
const programs = ['claude', 'bash', 'setpriv'].map((name) => execFileSync('which', [name], { encoding: 'utf8' }).trim());

for (const folder of ['bin', 'lib', 'etc', 'more']) fs.mkdirSync(path.join(PLACE, folder), { recursive: true });
const loader = `${PLACE}/lib/ld.so`;
const system = fs.readdirSync('/lib').map((name) => /^ld-musl-(.+)\.so\.1$/.exec(name)).find(Boolean);
fs.copyFileSync(`/lib/${system[0]}`, loader);
// In this file the loader finds where libraries are. It looks for it beside the folder in which it lies itself.
fs.writeFileSync(`${PLACE}/etc/ld-musl-${system[1]}.path`, `${PLACE}/lib\n`);

for (const program of programs) {
  for (const [, library] of execFileSync('ldd', [program], { encoding: 'utf8' }).matchAll(/=> (\/usr\/lib\/\S+)/g)) fs.copyFileSync(library, path.join(PLACE, 'lib', path.basename(library)));
  const bytes = fs.readFileSync(program);
  const named = `/lib/${system[0]}\0`;
  const at = bytes.indexOf(named);
  if (at < 0 || loader.length >= named.length) throw new Error(`${program} does not name its loader as expected.`);
  bytes.fill(0, at, at + named.length).write(loader, at);
  fs.writeFileSync(path.join(PLACE, 'bin', path.basename(program)), bytes, { mode: 0o755 });
}

// The commands that a container may not have come last in its PATH.
fs.copyFileSync('/bin/busybox.static', `${PLACE}/bin/busybox`);
fs.chmodSync(`${PLACE}/bin/busybox`, 0o755);
for (const command of execFileSync(`${PLACE}/bin/busybox`, ['--list'], { encoding: 'utf8' }).split('\n').filter(Boolean)) fs.symlinkSync('../bin/busybox', path.join(PLACE, 'more', command));
