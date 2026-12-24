# grimbox

grimbox is a self-hosted hub for AI agents. The admin connects MCP servers to it, decides
which of their tools agents may use and under which rules, and publishes sets of those
tools as endpoints. An agent connects to an endpoint as to an ordinary MCP server.

The hub also hosts agents and functions. A hosted agent is a folder with everything that
makes the agent, and a container with Claude Code that works in it. It begins as a messenger,
or as a list of consoles, and changes this interface when you ask it to. A function is a small
HTTP service of the admin's own, which can, among other things, decide approval requests.
Everything the hub runs in a container sleeps until it is used.

What grimbox is and must do is written in [docs/specification.md](docs/specification.md).

## Requirements

- Node.js 24.9 or later, or Bun 1.4 or later. The hub is TypeScript that either of them
  runs directly; the same code runs on both.
- Docker. The hub talks to the Docker daemon through `/var/run/docker.sock`.
- For hosted agents, [gVisor](https://gvisor.dev) as a runtime of Docker. On Debian and
  Ubuntu:

  ```sh
  sudo curl -fsSL https://gvisor.dev/archive.key -o /usr/share/keyrings/gvisor.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor.asc] https://storage.googleapis.com/gvisor/releases release main" | sudo tee /etc/apt/sources.list.d/gvisor.list
  sudo apt-get update && sudo apt-get install -y runsc
  sudo runsc install && sudo systemctl reload docker
  ```

  Other ways are in [its documentation](https://gvisor.dev/docs/user_guide/install/).
  `docker run --rm --runtime=runsc hello-world` shows whether it works.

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
| `GRIMBOX_AGENT_DOMAIN` | none | A domain below which every agent gets a name of its own; see [below](#names-for-agents) |
| `GRIMBOX_MAIL_DOMAIN` | `in.` and the name of the hub | The domain of the addresses at which the hub takes emails; see [below](#mail) |
| `GRIMBOX_MAIL_PORT` | `25` | The port at which emails arrive, or an address and a port; other servers deliver to port 25 only |
| `GRIMBOX_DATA` | `./data` | The folder that holds the hub's data |
| `GRIMBOX_DOCKER_PREFIX` | `grimbox-` | The prefix of the names of containers and images the hub creates |

### In a container

`compose.yaml` runs the hub as a Docker Compose service with a named volume for its data
and access to the Docker socket:

```sh
GRIMBOX_ADMIN_PASSWORD=choose-a-password GRIMBOX_PUBLIC_URL=https://grimbox.example.com docker compose up -d
```

The service publishes its port on the machine itself only. To reach the hub from elsewhere,
put a proxy that provides HTTPS in front of it, as Dokploy does. The proxy must not ask for
a sign-in of its own: neither an agent nor the interface of a hosted agent could give it.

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

### Names for agents

Without more ado the interface of an agent is at the address of the hub, kept apart by the browser.
It opens faster and can use the storage of the browser when each agent has a name of its own, such
as `1.grimbox.example.com`. For this:

1. Let `*.grimbox.example.com` point to the server.
2. Start the hub with `GRIMBOX_AGENT_DOMAIN=grimbox.example.com`.
3. Let the proxy obtain certificates for these names. Caddy can do so when a name is first used, and
   asks the hub whether there is such an agent. Its `Caddyfile`:

   ```
   {
     on_demand_tls {
       ask http://127.0.0.1:8080/agent-name
     }
   }
   grimbox.example.com {
     reverse_proxy 127.0.0.1:8080
   }
   *.grimbox.example.com {
     tls {
       on_demand
     }
     reverse_proxy 127.0.0.1:8080
   }
   ```

### Mail

The hub can take emails that services send, so that agents read them: notices of a bank, invoices,
alerts. It only receives. The addresses of a hub at `grimbox.example.com` are at
`in.grimbox.example.com`.

1. In the DNS, add the MX record that the hub shows under *Mailboxes*: `in.grimbox.example.com` with
   the value `grimbox.example.com`. That name has to lead to the server itself: a proxy like the one
   of Cloudflare does not pass mail on.
2. Let port 25 of the server be reached from the internet. Many providers block it for sending only,
   which does no harm here.

Then create a mailbox under *Mailboxes*, give its address to the service, and choose the mailbox in the
settings of the agents that may read it. The email with which most services want the address confirmed
is shown there too. What an agent is to do when an email comes you tell it in a chat.

If Docker says that port 25 is in use, the machine runs a mail server of its own. One that listens at
`127.0.0.1` only can stay when the hub is given the public address, `GRIMBOX_MAIL_PORT=203.0.113.5:25`.
With `GRIMBOX_MAIL_PORT=127.0.0.1:` the hub does without emails. Outside a container it needs the right
to use port 25.

`openssl` has to be installed for emails to arrive encrypted. The image of the hub has it.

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

## Hosted agents

An agent needs a name and an interface to begin with. Its first start builds the container,
which takes a minute or two and about 900 MB of disk space; further agents share most of it.

- **Messenger** is ready to work with: chats with forks, attached files, a view of the files of
  the agent, and a choice of the model.
- **Minimal** is a list of consoles of Claude Code. It is small, and meant to be changed into
  something else by the agent.

The page of the first agent asks you to sign in to Claude, with a paid plan of Claude. All agents
then use this sign-in, new ones too, and it lasts for a year. The hub keeps it, and it is in no
container: Claude Code in an agent talks to the hub, and the hub to Claude. *Settings* tells since
when the hub is signed in, and there you can sign in again or sign out. An agent can also have an
account of its own: give it the variable `ANTHROPIC_API_KEY` in its settings, or
`CLAUDE_CODE_OAUTH_TOKEN` with a token as `claude setup-token` makes it on your computer. A plan is
meant for the person who has it. For agents that work for others Anthropic asks for
[API keys](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

Everything that makes an agent is in its folder. This is `/workspace` in the container and
`agents/<number>/files` in the hub's data:

- `CLAUDE.md` is what Claude Code reads in every chat. A new agent asks in its first
  conversation what it is for and writes it there. Add what else it should know.
- `memory/` is what it remembers of people and their work.
- `tasks/` holds what it does later, or again and again. Ask it in a chat to remind you of something
  or to write a report every Friday. The hub wakes it for that, and shows what all agents have
  planned under *Schedule*.
- `interface/` is the interface. Its `README.md` says what is where, and its `CLAUDE.md` how it
  runs and what it has to keep to.

What is the same for all agents comes from the hub and is new at every start: how an agent works
and how it keeps its folder in order. It is in `agent/system/`. What the agent's own `CLAUDE.md`
says comes before it.

To let an agent use MCP servers, choose endpoints of the hub in its settings. It has their tools
at once: there is no key to copy and nothing to sign in to. Rules, approvals and the journal work
as for any other agent. The connectors of your Claude account are turned off in agents.

An agent can read emails of services when a [mailbox](#mail) is chosen in its settings. Ask it in a
chat to do something whenever one comes, such as to add every payment to a table; it is woken for that.
An email may try to deceive the agent, so give one that reads emails no tool that could do harm without
approval. An agent from before can read emails as well. To be woken by them it has to take
`interface/tasks.ts` and `tasks/CLAUDE.md` from [`agent/files`](agent/files); ask it to.

A program can ask an agent something through a *trigger*, which you add in the settings of the agent:
an address that takes JSON and answers with JSON from the agent, both checked against a JSON Schema.

```sh
curl -d '{"tool": "delete_user", "connection": "shop", "arguments": {"id": 42}}' https://grimbox.example.com/trigger/1-…
{"decision": "reject", "message": "It deletes a customer, and nothing brings one back."}
```

An approval function can use this for a second opinion: what it answers in `message` stands beside the
request for approval. An agent that only judges is best one of its own, without endpoints.

To change the interface, ask the agent in a chat. It tries the change before it puts it in
place, and the chat goes on meanwhile. The folder is a git repository, so a change can be taken
back. If the interface breaks all the same, *Terminal* in the settings of the agent runs Claude
Code without it.

A new agent has a browser, Chrome, which Claude Code uses with `agent-browser`. An agent from before
gets one when the lines about the browser in [`agent/Dockerfile`](agent/Dockerfile) are put into the
Dockerfile in its settings. Tell it in a chat that it has `agent-browser` now, and ask it to take
`interface/start.sh` from [`agent/files`](agent/files), with which more sign-ins outlast its sleep.

When the agent needs a sign-in to a site, do it yourself: open *Browser* in the settings of the agent,
or the link that it gives you in the chat. It is an ordinary Chrome with the session of the agent, but the
agent does not see what you do in it. Sign in as you always do and press *Save session and close*. The
agent is then signed in as well, and your password has stayed with you. *Reset session and close* signs the
agent out everywhere.

A program that has to be installed as root is added to the Dockerfile in the settings of the
agent. A container of your own works too: name its image there after `FROM`. It has to serve an
interface over HTTP on the port given in `PORT`.

### Agents that work for other agents

An agent can have tools that other agents call. Ask it in a chat for one, for example “make a tool
that tells what was paid for an order”. It writes a file into its folder `tools`, and from then on the
agent is a connection too, as a server is: there you look at the tool, try it and turn it on. *Tools
for others* in the settings of the agent leads there. Attach the connection to an endpoint, and
whoever has that endpoint has the tool, another agent of the hub or Claude on your computer.

A tool can also be a *session*, which goes step by step: each answer of the agent says what can be done
next, and the hub lets nothing else through. So an agent that reads messages of strangers can have a
refund made by one that is signed in to the bank, and yet do no more there than the second one offers
at the moment. Steps that the agent marks, or all of them, wait for your approval, which shows what was
done before.

By default a tool works in a copy of the agent that is thrown away afterwards: it knows what the agent
knows, and nothing that a caller says can stay behind. The agent can also let it work in a container
with nothing of its own, or in itself, so that everything stays. The list of its tools shows which it
is.

What Claude does behind a tool can still be influenced by what it reads there, such as a page of the
bank. Let a program do what moves money, or require approval for every step.
## Lists of sites

A new agent reaches no site that you have not allowed: it is kept to a list, and the list is empty. The
container of a function or a connection reaches everything: the internet, the machine it runs on and its
network. Choose *Only the sites on a list* in its settings, and it reaches these sites and nothing else;
take this away from an agent, and it reaches everything too. `example.com` is one site, `*.example.com`
is every name below it, and `*` is every site, which still leaves out the machine and its network.

When it wants to reach another site, you are asked as for the approval of a tool: in the web interface,
or through an approval function. *Allow* holds until the container is stopped, *Allow always* puts the
site on the list. A function that decides about tools can do this unchanged: the tool is called
`reach_sites`, and the sites are in the arguments. To allow them always it calls `always_url` or answers
`{"decision": "always"}`.

An agent asks before it goes anywhere, for all the sites that it needs at once, and says in a few words
what it needs them for. That stands beside the sites, also in what an approval function receives, and it
proves nothing: an agent that was deceived may say anything. You can take single sites out. It may sleep while it waits: once you have decided, the
hub tells it in the chat, and it goes on. An agent from before does not know how to be told. Ask it to
take `/say` over from the interface in [`agent/templates`](agent/templates); until then, write to it once
you have decided. What a page wants besides in the browser of an agent, for advertising mostly, is refused
without asking you.

- The hub has to run [in a container](#in-a-container) itself; otherwise a new agent has no list. There is
  nothing to set up on the machine: the hub makes a network for each container with a list and removes it
  again. If the hub was killed and Docker then does not find such a network, start it with
  `docker compose up -d --force-recreate`.
- Sites are reached over HTTPS and HTTP. What needs SSH, a database or a mail server has to do without a
  list.
- A site on the list is open as a whole. An agent that was deceived could still send something to a
  stranger's account there, for example on `github.com`.
- An agent talks to Claude also with an empty list, through the hub. That is no way around the list:
  the hub passes nothing on that would end in the account of somebody else or send the servers of
  Claude to an address.
- The list is for the container. The interface of an agent runs in your browser, which reaches every
  site, and the agent can change its interface.

## Tests

```sh
npm test            # the tests and the hub under Node.js
npm run test:bun    # the tests and the hub under Bun
npm run typecheck
```

The tests are acceptance tests. They start real hub processes, real containers, real MCP
clients and a real browser, and use no service on the internet. They need Docker with
gVisor and the images `mcp/time`, `node:24-alpine` and `node:24-slim`, and Chromium for Playwright
(`npx playwright install chromium`). The tests of the web interface build it first. The
first run also builds the container of the hosted agents and the one in which the hub signs in to
Claude, and installs the packages of the interfaces, for which it does need the internet; all of it
is kept for later runs, the containers as images named `grimbox-test-cache`.

## Working on the web interface

The web interface is a React application in `web/`. While changing it, run a hub and, beside
it, the development server, which shows every change at once and passes everything else on
to the hub:

```sh
GRIMBOX_DEV_HUB=http://localhost:8080 npx vite --config web/vite.config.ts
```

## Working in several worktrees

Every git worktree of this repository can run a hub of its own:

```sh
node dev/worktree.ts up        # starts it, or starts it anew with the present code, and prints its address
node dev/worktree.ts remove    # stops it and deletes everything it has
```

At first it has a copy of what the hub of the main checkout has: the database, the sign-in to Claude, the
agents with their chats and files, the functions, connections and mailboxes. From then on the two are
independent. Some things stay with the main hub, so that the copy neither does its work twice nor signs
it out: the schedules of the agents, the approvals that are waited for, and what renews the sign-ins to
remote servers. For a fresh copy, remove the hub and start it again.

`dev/.env` in the main checkout says how the main hub is started, in the variables [above](#running-it):

```sh
GRIMBOX_ADMIN_PASSWORD=choose-a-password
GRIMBOX_PORT=8080
GRIMBOX_PUBLIC_URL=http://localhost:8080
GRIMBOX_DATA=data
GRIMBOX_DOCKER_PREFIX=grimbox-
```

There `node dev/worktree.ts up` starts the main hub. The hub of a worktree has the same password and a
port from 4801 to 4820, which takes the place of the one of the main hub in the public address. The tests
of a worktree have ports and names of their own too, so they can run in several worktrees at once.

These hubs can be looked at through a proxy that asks for a sign-in. For this `dev/front.ts` gives up what
keeps the interface of an agent apart from the pages of the hub.

[bb](https://getbb.app) runs both commands by itself when it makes and removes a worktree, by way of
`.bb-env-setup.sh` and `.bb-env-teardown.sh`.

## Layout

| Path | Content |
| --- | --- |
| `src/` | The hub; `src/operations/` holds the operations |
| `agent/` | What an agent is given: once its Dockerfile, its folder and its home; at every start `system/`, `mail.md` if it can read a mailbox, and `sites.md` if it is kept to a list of sites |
| `web/` | The web interface; `web/src/components/ui/` holds the shadcn/ui components |
| `dev/` | The hub of a worktree: what starts it, and what stands before it |
| `test/` | The acceptance tests; `test/fixtures/` holds the servers, the function, the agent and the sites they run |
| `docs/` | The specification |

## License

MIT; see [LICENSE](LICENSE).
