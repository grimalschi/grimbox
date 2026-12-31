# grimbox

grimbox is a self-hosted hub for AI agents. It hosts *boxes*. A box is a folder with everything that
belongs to one piece of work, and a container in which Claude Code works in this folder. You talk with
Claude in each box through the web interface of the hub. A box sleeps until somebody comes to it.

Boxes can work for each other. One box holds a database, for example. In a file it says which tools
others may use of it, and which of them need your approval: that is a *slot*. You connect another box to
the slot and enter the password. Claude in the other box has these tools from then on, and neither of the
two boxes ever sees the password.

What grimbox is and must do is written in [docs/specification.md](docs/specification.md).

## Requirements

- Node.js 24.9 or later, or Bun 1.4 or later. The hub is TypeScript that either of them runs directly;
  the same code runs on both.
- Docker. The hub talks to the Docker daemon through `/var/run/docker.sock`.
- [gVisor](https://gvisor.dev) as a runtime of Docker, under which all boxes run. On Debian and Ubuntu:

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

`npm run build` builds the web interface into `web/dist`, which the hub serves. With Bun the same three
steps are `bun install`, `bun run build` and `bun run start:bun`.

The hub reads its deployment from environment variables at start:

| Variable | Default | Meaning |
| --- | --- | --- |
| `GRIMBOX_ADMIN_PASSWORD` | none, required | The admin's password |
| `GRIMBOX_PUBLIC_URL` | `http://localhost:<port>` | The address at which browsers, and services outside, reach the hub |
| `GRIMBOX_HOST` | `127.0.0.1` | The address to listen on |
| `GRIMBOX_PORT` | `8080` | The port to listen on |
| `GRIMBOX_MAIL_DOMAIN` | `in.` and the name of the hub | The domain of the addresses at which boxes get emails; see [below](#mail) |
| `GRIMBOX_MAIL_PORT` | `25` | The port at which emails arrive, or an address and a port; other servers deliver to port 25 only |
| `GRIMBOX_DATA` | `./data` | The folder that holds the hub's data |
| `GRIMBOX_DOCKER_PREFIX` | `grimbox-` | The prefix of the names of containers and images that the hub creates |

### In a container

This is how a hub is meant to run: only then it can keep boxes to a [list of sites](#sites).
`compose.yaml` runs it as a Docker Compose service with a named volume for its data and access to the
Docker socket:

```sh
GRIMBOX_ADMIN_PASSWORD=choose-a-password GRIMBOX_PUBLIC_URL=https://grimbox.example.com docker compose up -d
```

The service publishes its port on the machine itself only. To reach the hub from elsewhere, put a proxy
that provides HTTPS in front of it, as Dokploy does. A service that calls a webhook of a box could not
give a sign-in that the proxy asks for, so leave `/hook/` open if you put one there.

### On a server of your own

With a domain name that points to the server, any proxy that provides HTTPS will do. With Caddy, which
obtains the certificate by itself, it is one more container:

```sh
git clone https://github.com/grimalschi/grimbox && cd grimbox
GRIMBOX_ADMIN_PASSWORD=choose-a-password GRIMBOX_PUBLIC_URL=https://grimbox.example.com docker compose up -d --build
docker run -d --name caddy --restart unless-stopped --network host -v caddy-data:/data \
  caddy caddy reverse-proxy --from grimbox.example.com --to 127.0.0.1:8080
```

Without a domain name the hub can still be used from your own computer through an SSH tunnel. Start it
with `GRIMBOX_ADMIN_PASSWORD=choose-a-password docker compose up -d --build`, then on your computer:

```sh
ssh -N -L 8080:127.0.0.1:8080 you@your-server
```

The hub is then at <http://localhost:8080> for your browser. Webhooks and mail need the domain name.

### Updating

Pull the new version and start it again; the data stays in its volume and is brought up to date by the
hub:

```sh
git pull && docker compose up -d --build
```

Before it changes anything, the hub keeps a copy of its database beside it, `grimbox-<number>.db`, with
which the version before starts again.

Versions before this one had agents, servers, functions and endpoints. The first start after them can
take minutes, in which nothing answers yet; one that is interrupted goes on where it was. Its log says
what became of each:

- An agent is a box with the same files and chats. Its tools for others are slots, and its triggers are
  webhooks, with other addresses. An interface that it had made of its own stays in its folder and is not
  shown any more.
- A server is a box that shows it in a slot, and the agents that used it are connected to that slot with
  the same values and restrictions. One that was code cannot be said in a slot: you approve every call of
  that tool now.
- Applications outside the hub, such as Claude on the web, do not reach its tools any more. The connections
  that only they used are kept: each belongs to the box of its server.
- A function is a box with its files and data, which answers nothing until it offers a webhook.

## Boxes

Press the plus above the list and give the box a name. It runs in one of these containers, which you can
change later:

- **Standard**: Debian with Node.js, Bun, Python, git and the usual commands.
- **With a browser**: the same with Google Chrome, which Claude uses.
- **Of your own**: built from a Dockerfile. With `FROM standard` or `FROM browser` in its first line it adds to
  one of these. All boxes share that one, so only what you add takes room. Any other Linux image will do too.

The first box of a kind builds its container, which takes a minute or two.

The page of the first box asks you to sign in to Claude, with a paid plan of Claude. All boxes then use
this sign-in, and it lasts for a year. The hub keeps it, and it is in no container: Claude Code in a box
talks to the hub, and the hub to Claude. A box can also have an account of its own: give it the variable
`ANTHROPIC_API_KEY` in its settings, or `CLAUDE_CODE_OAUTH_TOKEN` with a token as `claude setup-token`
makes it on your computer. A plan is meant for the person who has it. For boxes that work for others
Anthropic asks for [API keys](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

Everything that belongs to a box is in its folder, `/workspace` in the container and
`boxes/<number>/files` in the hub's data. `CLAUDE.md` is what Claude reads in every chat; a new box asks
in its first conversation what it is for and writes it there. The folder is a git repository, so a change
can be taken back.

Claude does its work without asking for permissions. Before it does something, the servers of Claude look at
it: this is the *auto mode* of Claude Code. What could do harm and nobody has asked for is stopped, such as
deleting for good what was there before or giving away something private. Claude then takes another way, or
says what it could not do, and in the chat you see what was stopped and can allow it. This look can be wrong
both ways, so do not rely on it alone: what a box can reach is decided by its [sites](#sites), and what it can
use by its connections. A box with a way of its own to Claude, such as the variable `ANTHROPIC_BASE_URL`,
works without it.

A box can have pages of its own: a list of cases with their states, a report with filters, a form. Tell Claude in
a chat what you want to see, and it makes the page. It then stands above the chats in the panel.

Several chats of a box can go on at once, and Claude can begin some of them: ask it for one about each contract,
for example, and each stands in the list once it is ready, for you to go on in.

In its panel a box has its chats, and below them:

- **Tasks**: what it does by itself. Ask it in a chat to remind you of something, to write a report every
  Friday, or to do something whenever an email comes. The hub wakes it for that. *Schedule* in the sidebar
  has the tasks of all boxes.
- **Connections**: what it uses of other boxes, and what it offers them.
- **Journal**: what it asked others for, and what others asked it for.
- **Settings**: its container, the sites that it reaches, its variables and its mail. From here you open a
  terminal in the box, with Claude Code in it.

When a box needs a sign-in to a site, do it yourself: *Open its browser* in the settings, or the link that
Claude gives you in the chat. It is an ordinary Chrome with the session of the box, but the box does not
see what you do in it. Sign in as you always do and press *Save session and close*. The box is then signed
in as well, and your password has stayed with you. *Reset session and close* signs it out everywhere.

## Boxes that work for others

Say you have a MySQL database with payments, and Claude is to look things up in it and change nothing
without asking.

1. Make a box, Payments, and tell Claude in it: “Make an MCP server for a MySQL database and let other
   boxes use it: listing tables freely, queries with my approval.” It writes the program, and into its
   file `box.yaml`:

   ```yaml
   slots:
     payments:
       title: Payments
       mcp: node programs/mysql.mjs
       needs:
         DB_HOST: address:3306
         DB_USER: text
         DB_PASSWORD: secret
       tools:
         list_tables:
         query: { approval: true }
   ```

2. Open *Connections* of another box, press *Connect*, choose Payments, and enter the address, the user and
   the password. The server is started at once to see whether that works.
3. Claude in that box has the tools now. When it wants to make a query, you are asked in the corner of the
   page, with the query before your eyes.

What a slot allows is said by its box and by nobody else: which tools, with approval, up to which limit, or
with a narrower input. What one box may do and another may not are two slots. What a box publishes
holds at once, also when it allows more than before: the journal shows it, and you can go back to the
version before. The password is only given to the server, which runs in a container of its own for each
connection. Give the user of the database no more rights than the slot needs all the same.

Every tool has a limit, 30 calls an hour for each box when the slot says no other. The next call waits, and
you are asked: *Allow* lets as many more through, *Allow always* doubles the limit for this box. The number
stands in the settings of the hub.

You need not approve calls one by one that are alike. Claude can ask once for all of them: it sends the
call with the values open that differ, such as the number of a payment, and you see exactly what would go
through. After *Allow always* such calls pass until the limit, and all others wait for you as before. What you
have allowed stands with the connection, where you take it back.

Another box can look into a call before you decide. Tell Claude in it what to look at, for example: “Give advice
about refunds: look up the payment and what the bank says.” It publishes a slot with `for: approvals`. Then open
*Connections* of the box that offers the slot with the refunds, and choose it there under *Advice*, one or several. You
are asked at once as before, and what they say comes into the request: approve, reject or not sure, with the
reason, and the details when you open them. You still decide. An adviser sees everything that stands in the call.
When many boxes use the slot and one of them needs a closer look, choose another adviser for that box alone: press
*Advice* at its connection, in *Connections* of the box that calls. Those of the slot are asked as well.

Claude can also answer by itself in place of a server (`claude:`), and a slot can go step by step
(`session: true`): each answer says what can be done next, and the hub lets nothing else through. So a box
that reads messages of strangers can have a refund made by one that is signed in to the bank, and yet do no
more there than the second one offers at the moment.

What Claude does for others can still be influenced by what it reads on the way, such as a page of the
bank. Let a program do what moves money, or require approval for every step.

A *webhook* lets a service outside in: an address at which a program of the box answers, or Claude. Ask the
box in a chat for one, and copy its address from *Connections*. Whoever has the address can call it, up to 30
times an hour; tell the box when a service sends more.

## Mail

Boxes can get emails that services send: notices of a bank, invoices, alerts. The hub only receives. The
addresses of a hub at `grimbox.example.com` are at `in.grimbox.example.com`.

1. In the DNS, add the MX record that the hub shows in its settings: `in.grimbox.example.com` with the
   value `grimbox.example.com`. That name has to lead to the server itself: a proxy like the one of
   Cloudflare does not pass mail on.
2. Let port 25 of the server be reached from the internet. Many providers block it for sending only, which
   does no harm here.

Then give a box an address in its settings, and give the address to the service. What came to it is there
too: most services want the address confirmed first. What the box is to do when an email comes you tell it
in a chat. An email may try to deceive Claude, so connect a box that reads emails to nothing that could do
harm without approval.

If Docker says that port 25 is in use, the machine runs a mail server of its own. One that listens at
`127.0.0.1` only can stay when the hub is given the public address, `GRIMBOX_MAIL_PORT=203.0.113.5:25`.
With `GRIMBOX_MAIL_PORT=127.0.0.1:` the hub does without emails. Outside a container it needs the right to
use port 25.

`openssl` has to be installed for emails to arrive encrypted. The image of the hub has it.

## Sites

A new box reaches no site that you have not allowed: it is kept to a list, and the list is empty.
`example.com` is one site, `*.example.com` is every name below it, and `*` is every site, which still
leaves out the machine of the hub and its network. Without a list a box reaches all of that too.

Every other site is refused at once. Claude asks you for those that it needs, all at once, and says in a few
words what for. That proves nothing: Claude may have been deceived. You can take single sites out. *Allow*
holds until the container is stopped, *Allow always* puts the sites on the list. You need not hurry: once you
have decided, the hub tells Claude in the chat, wakes it if need be, and it goes on.

A program that works without Claude, such as one for a task in the night, asks nobody. When it fails because a
site is closed, the journal names the site. Then put it on the list in the settings of the box, or have Claude
ask for it.

- There is nothing to set up on the machine: the hub makes a network for each container and removes it
  again. If the hub was killed and Docker then does not find such a network, start it with
  `docker compose up -d --force-recreate`.
- Sites are reached over HTTPS and HTTP. A database is reached as a value of a connection, whatever the
  list says.
- A site on the list is open as a whole. A box that was deceived could still send something to a
  stranger's account there, for example on `github.com`.
- Claude itself is reached also with an empty list, through the hub. That is no way around the list: the
  hub passes nothing on that would end in the account of somebody else or send the servers of Claude to an
  address.

## Administering it with a box or a script

Everything you can do in the web interface is an operation. A box can be allowed to do the same: connect it
to *The hub itself* like to any slot, and choose which operations it has as tools and which of them need
approval. At first it can only look. A box with all of them can do whatever you can.

The same operations are available to scripts over HTTP, one request per operation:

```sh
curl -c jar -H 'Content-Type: application/json' -d '{"password":"choose-a-password"}' http://localhost:8080/api/login
curl -b jar -H 'Content-Type: application/json' -d '{}' http://localhost:8080/api/box_list
```

## Tests

```sh
npm test            # the tests and the hub under Node.js
npm run test:bun    # the tests and the hub under Bun
npm run typecheck
```

The tests are acceptance tests. They start real hub processes, real containers, real MCP clients and a
real browser, five files at a time, and use no service on the internet. They need Docker with gVisor,
and Chromium for Playwright (`npx playwright install chromium`). The first run also builds the
containers of boxes, for which it does need the internet.

## Working on the web interface

The web interface is a React application in `web/`. While changing it, run a hub and, beside it, the
development server, which shows every change at once and passes everything else on to the hub:

```sh
GRIMBOX_DEV_HUB=http://localhost:8080 npx vite --config web/vite.config.ts
```

## Working in several worktrees

Every git worktree of this repository can run a hub of its own:

```sh
node dev/worktree.ts up        # starts it, or starts it anew with the present code, and prints its address
node dev/worktree.ts remove    # stops it and deletes everything it has
```

At first it has a copy of what the hub of the main checkout has: the database, the sign-in to Claude, and
the boxes with their chats, files and connections. From then on the two are independent. In the copy all
tasks are paused, so that nothing is done twice, and remote servers have to be signed in to again. For a
fresh copy, remove the hub and start it again.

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

[bb](https://getbb.app) runs both commands by itself when it makes and removes a worktree, by way of
`.bb-env-setup.sh` and `.bb-env-teardown.sh`.

## Layout

| Path | Content |
| --- | --- |
| `src/` | The hub; `src/operations/` holds the operations |
| `box/` | What a box is given: its containers (`Dockerfile`, `lent/`), what its two folders begin with (`files/`, `home/`), and what the hub tells Claude at every start (`system/` and the notes beside it) |
| `web/` | The web interface; `web/src/components/ui/` holds the shadcn/ui components |
| `dev/` | The hub of a worktree |
| `test/` | The acceptance tests; `test/fixtures/` holds the programs and sites they run |
| `docs/` | The specification |

## License

MIT; see [LICENSE](LICENSE).
