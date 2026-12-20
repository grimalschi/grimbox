// Where the hub is deployed. These are read from the environment once at start.
import path from 'node:path';

const port = Number(process.env.GRIMBOX_PORT ?? 8080);

export const config = {
  port,
  host: process.env.GRIMBOX_HOST ?? '127.0.0.1',
  publicUrl: (process.env.GRIMBOX_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, ''),
  dataDir: path.resolve(process.env.GRIMBOX_DATA ?? 'data'),
  // When the hub runs in a container, its data is this named volume, mounted at `dataDir`.
  dataVolume: process.env.GRIMBOX_DATA_VOLUME || '',
  // Names of Docker objects the hub creates start with this prefix. Two hubs on one machine need different ones.
  dockerPrefix: process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-',
};

// The label by which the hub recognises the containers it started (RUN-7, RUN-8).
export function containerLabels(): Record<string, string> {
  return { 'grimbox.hub': config.dockerPrefix };
}
