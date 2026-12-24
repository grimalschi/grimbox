// Where the hub is deployed (DEP-6). Read from the environment once at start.
import { isIP } from 'node:net';
import path from 'node:path';

const port = Number(process.env.GRIMBOX_PORT ?? 8080);
const host = process.env.GRIMBOX_HOST ?? '127.0.0.1';
const publicUrl = (process.env.GRIMBOX_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
// The name of the hub in the DNS. One that is known only by a number, or on its own machine, has none.
const hostname = URL.canParse(publicUrl) ? new URL(publicUrl).hostname : '';
const publicName = hostname.includes('.') && !isIP(hostname) ? hostname : '';
// A port, or an address and a port, as Docker Compose takes it too.
const [, mailHost, mailPort] = /^(?:\[?([^\]]+)\]?:)?(\d{1,5})$/.exec(process.env.GRIMBOX_MAIL_PORT || '25') ?? [];

export const config = {
  // The admin's password (AD-3). The hub does not start without one.
  adminPassword: process.env.GRIMBOX_ADMIN_PASSWORD ?? '',
  port,
  host,
  publicUrl,
  publicName,
  // With a domain for agents each of them is reached at a name of its own below it (HA-18).
  agentDomain: (process.env.GRIMBOX_AGENT_DOMAIN ?? '').trim().toLowerCase(),
  // Where the addresses of mailboxes are (section 17). Without a domain the hub takes no emails.
  mailDomain: (process.env.GRIMBOX_MAIL_DOMAIN ?? '').trim().toLowerCase() || (publicName && `in.${publicName}`),
  mailHost: mailHost ?? host,
  mailPort: Number(mailPort),
  dataDir: path.resolve(process.env.GRIMBOX_DATA ?? 'data'),
  // Names of Docker objects the hub creates start with this prefix. Two hubs on one machine need different ones.
  dockerPrefix: process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-',
};

if (config.mailDomain && !(config.mailPort < 65536)) {
  console.error('GRIMBOX_MAIL_PORT is a port, or an address and a port, for example 25 or 203.0.113.5:25.');
  process.exit(1);
}
if (!config.adminPassword) {
  console.error('Set GRIMBOX_ADMIN_PASSWORD: the hub does not start without an admin password.');
  process.exit(1);
}
for (const [name, domain] of [['GRIMBOX_AGENT_DOMAIN', config.agentDomain], ['GRIMBOX_MAIL_DOMAIN', config.mailDomain]]) {
  if (!domain || /^[a-z\d-]+(\.[a-z\d-]+)*$/.test(domain)) continue;
  console.error(`${name} is a domain name without anything around it, for example grimbox.example.com.`);
  process.exit(1);
}
