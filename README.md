# grimbox

grimbox is a self-hosted hub for AI agents. The admin connects MCP servers to it, decides
which of their tools agents may use and under which rules, and publishes sets of those
tools as endpoints. An agent connects to an endpoint as to an ordinary MCP server.

What grimbox is and must do is written in [docs/specification.md](docs/specification.md).
The specification is the reference: where the code does not do what it says, the code is
brought to it.

## Requirements

- Node.js 24 or later. The hub is TypeScript that Node runs directly, and the web interface
  is served as it is: nothing has to be built.
- Docker. The hub talks to the Docker daemon through `/var/run/docker.sock`.

## Running it

```sh
npm install
npm start
```

Then open <http://localhost:8080> in a browser.

The hub reads its deployment from environment variables at start:

| Variable | Default | Meaning |
| --- | --- | --- |
| `GRIMBOX_PUBLIC_URL` | `http://localhost:<port>` | The address agents and browsers use to reach the hub |
| `GRIMBOX_HOST` | `127.0.0.1` | The address to listen on |
| `GRIMBOX_PORT` | `8080` | The port to listen on |
| `GRIMBOX_DATA` | `./data` | The folder that holds the hub's data |
| `GRIMBOX_DATA_VOLUME` | none | In a container: the name of the Docker volume mounted at `GRIMBOX_DATA` |
| `GRIMBOX_DOCKER_PREFIX` | `grimbox-` | The prefix of the names of containers and images the hub creates |

### In a container

`compose.yaml` runs the hub as a Docker Compose service with a named volume for its data
and access to the Docker socket:

```sh
GRIMBOX_PUBLIC_URL=https://grimbox.example.com docker compose up -d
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
| `src/` | The hub |
| `web/` | The web interface |
| `test/` | The acceptance tests; `test/fixtures/` holds the MCP servers they run |
| `docs/` | The specification |
