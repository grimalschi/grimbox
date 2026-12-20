# grimbox

grimbox is a self-hosted hub for AI agents. The admin connects MCP servers to it, decides
which of their tools agents may use and under which rules, and publishes sets of those
tools as endpoints. An agent connects to an endpoint as to an ordinary MCP server. The hub
also hosts functions: small HTTP services of the admin's own, which can, among other
things, decide approval requests.

What grimbox is and must do is written in [docs/specification.md](docs/specification.md).

## Requirements

- Node.js 24 or later, or Bun 1.4 or later. The hub is TypeScript that either of them runs
  directly; the same code runs on both.
- Docker. The hub talks to the Docker daemon through `/var/run/docker.sock`.

## Running it

```sh
npm install
npm run build
GRIMBOX_ADMIN_PASSWORD=choose-a-password npm start
```

Then open <http://localhost:8080> in a browser and sign in with the password.

`npm run build` builds the web interface into `web/dist`, which the hub serves. With Bun the
same three steps are `bun install`, `bun run build` and `bun run start:bun`.

The hub reads its deployment from environment variables at start:

| Variable | Default | Meaning |
| --- | --- | --- |
| `GRIMBOX_ADMIN_PASSWORD` | none, required | The admin's password |
| `GRIMBOX_PUBLIC_URL` | `http://localhost:<port>` | The address agents and browsers use to reach the hub |
| `GRIMBOX_HOST` | `127.0.0.1` | The address to listen on |
| `GRIMBOX_PORT` | `8080` | The port to listen on |
| `GRIMBOX_DATA` | `./data` | The folder that holds the hub's data |
| `GRIMBOX_DOCKER_PREFIX` | `grimbox-` | The prefix of the names of containers and images the hub creates |

### In a container

`compose.yaml` runs the hub as a Docker Compose service with a named volume for its data
and access to the Docker socket:

```sh
GRIMBOX_ADMIN_PASSWORD=choose-a-password GRIMBOX_PUBLIC_URL=https://grimbox.example.com docker compose up -d
```

The service publishes its port on the machine itself only. To reach the hub from elsewhere,
put a proxy that provides HTTPS in front of it, as Dokploy does.

### On a server of your own

With a domain name that points to the server, any proxy that provides HTTPS will do. With
Caddy, which obtains the certificate by itself, it is one more container:

```sh
git clone https://github.com/grimalschi/grimbox && cd grimbox
GRIMBOX_ADMIN_PASSWORD=choose-a-password GRIMBOX_PUBLIC_URL=https://grimbox.example.com docker compose up -d --build
docker run -d --name caddy --restart unless-stopped --network host -v caddy-data:/data \
  caddy caddy reverse-proxy --from grimbox.example.com --to 127.0.0.1:8080
```

Without a domain name the hub can still be used from your own computer through an SSH
tunnel. Start it with `GRIMBOX_ADMIN_PASSWORD=choose-a-password docker compose up -d --build`,
then on your computer:

```sh
ssh -N -L 8080:127.0.0.1:8080 you@your-server
```

The hub is then at <http://localhost:8080> for your browser and for agents on that
computer. What has to be reached from outside, such as the address of a function that a
messenger calls, needs the domain name.

To update, pull the new version and start it again; the data stays in its volume and is
brought up to date by the hub:

```sh
git pull && docker compose up -d --build
```

## Administering it

Everything the admin can do is an operation. There are two ways to call one:

- The web interface, at the hub's address.
- The hub's own tools. A new hub has an endpoint `admin` whose tools are the operations. An
  agent connects to `<address>/mcp/admin` like to any endpoint, with a key issued for it or
  through OAuth with the admin's password:

  ```sh
  claude mcp add --transport http grimbox http://localhost:8080/mcp/admin
  ```

  An agent with all tools of that endpoint can do whatever the admin can, so its key is
  worth the password. For an agent that should only look, turn off the tools that change
  the hub.

The same operations are available to scripts over HTTP, one request per operation:

```sh
curl -c jar -H 'Content-Type: application/json' -d '{"password":"choose-a-password"}' http://localhost:8080/api/login
curl -b jar -H 'Content-Type: application/json' -d '{}' http://localhost:8080/api/connection_list
```

## Tests

```sh
npm test            # the tests and the hub under Node.js
npm run test:bun    # the tests and the hub under Bun
npm run typecheck
```

The tests are acceptance tests. They start real hub processes, real containers, real MCP
clients and a real browser, and use no service on the internet. They need Docker with the
images `mcp/time` and `node:24-alpine` present, and Chromium for Playwright
(`npx playwright install chromium`). The test of the web interface builds it first.

## Working on the web interface

The web interface is a React application in `web/`. While changing it, run a hub and, beside
it, the development server, which shows every change at once and passes everything else on
to the hub:

```sh
GRIMBOX_DEV_HUB=http://localhost:8080 npx vite --config web/vite.config.ts
```

## Layout

| Path | Content |
| --- | --- |
| `src/` | The hub; `src/operations/` holds the operations |
| `web/` | The web interface; `web/src/components/ui/` holds the shadcn/ui components |
| `test/` | The acceptance tests; `test/fixtures/` holds the servers and the function they run |
| `docs/` | The specification |

## License

MIT; see [LICENSE](LICENSE).
