// Where the hub is deployed (DEP-6). Read from the environment once at start.
import path from 'node:path';

const port = Number(process.env.GRIMBOX_PORT ?? 8080);

export const config = {
  // The admin's password (AD-3). The hub does not start without one.
  adminPassword: process.env.GRIMBOX_ADMIN_PASSWORD ?? '',
  port,
  host: process.env.GRIMBOX_HOST ?? '127.0.0.1',
  publicUrl: (process.env.GRIMBOX_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, ''),
  // With a domain for agents each of them is reached at a name of its own below it (HA-18).
  agentDomain: (process.env.GRIMBOX_AGENT_DOMAIN ?? '').trim().toLowerCase(),
  dataDir: path.resolve(process.env.GRIMBOX_DATA ?? 'data'),
  // Names of Docker objects the hub creates start with this prefix. Two hubs on one machine need different ones.
  dockerPrefix: process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-',
};

if (!config.adminPassword) {
  console.error('Set GRIMBOX_ADMIN_PASSWORD: the hub does not start without an admin password.');
  process.exit(1);
}
if (config.agentDomain && !/^[a-z\d-]+(\.[a-z\d-]+)*$/.test(config.agentDomain)) {
  console.error('GRIMBOX_AGENT_DOMAIN is a domain name without anything around it, for example grimbox.example.com.');
  process.exit(1);
}
