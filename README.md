# grimbox

grimbox is a self-hosted hub for AI agents. The admin connects MCP servers to it, decides
which of their tools agents may use and under which rules, and publishes sets of those
tools as endpoints. An agent connects to an endpoint as to an ordinary MCP server. The hub
also hosts functions: small HTTP services of the admin's own, which can, among other
things, decide approval requests.

What grimbox is and must do is written in [docs/specification.md](docs/specification.md).

## Requirements

- Node.js 24 or later. The hub is TypeScript that Node runs directly, and the web interface
  is served as it is: nothing has to be built.
- Docker. The hub talks to the Docker daemon through `/var/run/docker.sock`.

## Running it

```sh
npm install
GRIMBOX_ADMIN_PASSWORD=choose-a-password npm start
```

Then open <http://localhost:8080> in a browser and sign in with the password.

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
npm test
npm run typecheck
```

The tests are acceptance tests. They start real hub processes, real containers, real MCP
clients and a real browser, and use no service on the internet. They need Docker with the
images `mcp/time` and `node:24-alpine` present, and Chromium for Playwright
(`npx playwright install chromium`).

## Layout

| Path | Content |
| --- | --- |
| `src/` | The hub; `src/operations/` holds the operations |
| `web/` | The web interface |
| `test/` | The acceptance tests; `test/fixtures/` holds the servers and the function they run |
| `docs/` | The specification |
