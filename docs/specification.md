# grimbox — specification

This document says what grimbox is and what it must do. Each requirement has an identifier
(for example `SRV-2`) so that code, tests and questions can refer to it.

## 1. Purpose

grimbox is a self-hosted hub for AI agents. It is a gateway between agents and MCP
servers, and it hosts two kinds of things of the admin's own: agents, each of them a
folder with everything that makes the agent and a container with Claude Code that works in
it, and functions, which are small HTTP services.

The admin connects MCP servers to the hub, decides which of their tools agents may use and
under which rules, and publishes sets of those tools as endpoints. An agent connects to an
endpoint as to an ordinary MCP server.

The hub is itself one of the servers. Its tools are the operations of administration, so
the admin can let an agent administer the hub.

Principles:

- **One admin.** There are no users and no roles.
- **An agent does not receive a secret unless the admin lets it.** Whatever the hub tells
  an agent has secret values masked. The one tool that shows them is off until the admin
  turns it on. An agent that the admin allows to change the hub can reach whatever the
  admin can (AD-10).
- **The admin decides what agents see.** An agent sees only tools the admin has enabled
  and reviewed.
- **Everything agents do is recorded.**
- **Containers run only when they are needed.** A server, a function or a hosted agent
  sleeps until it is used.
- **Whatever the admin can do, an agent can be allowed to do.** The web interface has no
  abilities of its own.

### Who the hub protects against

- **Agents.** An agent may be mistaken or manipulated by text it reads. It must not obtain
  secrets, reach tools it was not given, or act outside the rules.
- **The servers the hub runs.** A server is someone else's code. It must not change what
  agents see without the admin noticing. With a list of sites it reaches no others (RUN-11).
- **The agents the hub hosts.** Such an agent runs any program it likes. gVisor stands
  between its container and the machine, and its interface cannot reach the hub's own
  pages. What it was given it can use and give away: its folder and its values. Where to, the
  admin can limit with a list of sites (RUN-11). A site on the list is open as a whole: if it
  takes something from anybody, it takes it from the agent. The sign-in to Claude an agent is
  not given at all (HA-14).
- **Strangers on the network.** Nobody uses an endpoint or a hosted agent, or administers
  the hub, without the key, the address or the password for it. The address of a function
  is the exception: it is public, and the function decides itself whom it answers. Who has
  the address of a mailbox can write to it, and to nothing else (ML-2).

The hub does **not** protect against its admin, against other users of the admin's
machine, or against someone who holds a copy of the hub's data. The admin owns every
secret and the machine itself. Do not add a mechanism whose only effect is to hide
something from the admin or to make the admin's own work harder.

## 2. Terms

| Term | Meaning |
| --- | --- |
| Hub | The grimbox process. |
| Agent | An MCP client that connects to the hub: Claude Code, Codex, ChatGPT and so on. |
| Server | A way to reach an MCP server: a container image, a set of files from which an image is built, or the address of a remote server. A server is only the way; it holds nothing that belongs to one account. |
| Connection | A server plus everything that belongs to one use of it: the values of its fields, its secrets, its own data, the tools that are enabled and the rules on those tools. A hosted agent that has tools for others is a connection too. |
| Tool | An MCP tool reported by the server of a connection, or declared by a hosted agent. |
| Session | A tool of a hosted agent that works step by step: each answer of the agent says what can be done next. |
| Endpoint | An MCP server published by the hub at its own address. It offers the tools of the connections attached to it. |
| Key | What an agent presents to use one endpoint. |
| Hosted agent | A folder with everything that makes an agent, its interface included, and a container with Claude Code that works in it. The web interface calls it just an agent. |
| Interface of an agent | What the container of a hosted agent serves over HTTP and the hub shows: at first chats with Claude Code, later whatever the agent makes of it. |
| Function | An HTTP service of the admin's own that the hub runs in a container and publishes at an address. |
| Mailbox | An address at which the hub takes emails, and keeps them for the hosted agents that can read it. |
| Container | What the hub runs the server of a connection, a function or a hosted agent in. |
| Site | What a name such as `example.com` stands for on the internet, reached over HTTPS or HTTP. |
| Approval | A decision about one tool call, or about a site that a container wants to reach, made before it happens. |
| Journal | The record of what agents did. |
| Code | Python source run inside the sandbox. There are two uses of code, see section 11. |
| Operation | One thing the admin can do: add a server, enable a tool, read the journal and so on. |

## 3. Scope

grimbox consists of:

- servers of all three kinds, connections, discovery and review of tools;
- rules on tools: restriction of input by schema and by code, rate limit, approval;
- endpoints with keys and with OAuth;
- functions;
- hosted agents, each with an interface of its own and, if it likes, tools for other agents;
- lists of sites, to which containers can be kept;
- approvals of calls and of sites, decided through addresses and through a function chosen
  for the connection, the agent or the function;
- the `eval_code` tool;
- mailboxes, whose emails hosted agents can read;
- OAuth towards remote servers;
- sign-in through a terminal, and to sites in the browser of a hosted agent;
- containers that sleep and wake up, with data that survives;
- the journal;
- administration as a set of operations, used by a web interface and offered to agents as
  tools.

## 4. Constraints

- **C-1 Stack.** TypeScript. The same code runs under Node.js and under Bun. SQLite for
  stored state.
- **C-2 Containers.** Servers, functions and hosted agents run in Docker containers. The
  hub starts and stops them itself, so it needs access to the Docker daemon of the machine
  it runs on. Hosted agents also need gVisor installed in Docker (HA-3).
- **C-3 Sandbox.** All code (section 11) runs in Monty, the Python sandbox by Pydantic
  (<https://github.com/pydantic/monty>, npm package `@pydantic/monty`). No other engine is
  used for code.
- **C-4 Protocol.** MCP. Endpoints speak Streamable HTTP. A server in a container speaks
  MCP over its standard input and output. A remote server is reached over Streamable HTTP.
- **C-5 One hub, one admin.** A single instance; no clustering.
- **C-6 One controller.** Administration is a set of operations, each defined once
  (section 19). The web interface, which the hub serves itself, and the hub's own tools
  are two ways to call them.
- **C-7 Only tools.** Of the MCP features the hub passes tools through. Resources and
  prompts of servers are not offered to agents.
- **C-8 One container layer.** Building or pulling images, starting and stopping
  containers, their limits, their data folders and the cleaning up are done by one part of
  the hub that knows nothing about MCP or about HTTP. Servers, functions and hosted agents
  all use it (section 12).

## 5. Servers

- **SRV-1 Kinds.** A server is one of:
  1. *Image*: a reference to a container image.
  2. *Files*: a set of files from which the hub builds an image.
  3. *Remote*: the address of an MCP server reachable over the network.
- **SRV-2 Any stdio image works unchanged.** An image server is any image that runs an MCP
  server on standard input and output, started the way `docker run -i` starts it. In
  particular every container image of the Docker MCP Catalog
  (<https://hub.docker.com/mcp>) must be usable without changing the image. A server may
  set the command passed to the image, and may replace the image's entry point.
- **SRV-3 Files.** A files server is always a list of files, each with a path and content,
  even when the list has one entry. One of them is `Dockerfile`. The hub builds the image
  itself. The build must work with a Docker installation that has no BuildKit.
- **SRV-4 Packages.** Many MCP servers are published as an npm or PyPI package and started
  with `npx` or `uvx`. For such a server the hub can produce the file list (a `Dockerfile`
  that installs and starts the package) from the package name. The admin chooses: use the
  produced files as they are, edit them, or write the files by hand.
- **SRV-5 Remote.** A remote server has an address and, optionally, request headers.
- **SRV-6 Fields.** A server declares the values a connection has to supply. A field has a
  name, a description, a flag saying whether it is a secret, a flag saying whether it is
  required, and optionally a default value.
- **SRV-7 Where a value goes.** `${name}` in an environment variable, in an item of the
  command, or in a request header of a remote server is replaced by the value of the field
  `name`. A field of a container server that no placeholder names goes into an environment
  variable of the same name, so that an image which reads `FOO_API_KEY` works with a field
  named `FOO_API_KEY` and nothing else.
- **SRV-8 Lifetime settings.** A server has two settings:
  - *idle time*: how long the server keeps running after its last call;
  - *stop time*: how long the server is given to save its state when it is stopped.

  Both have hub-wide defaults, which are settings of the hub. Until the admin changes
  them they are 5 minutes and 10 seconds.
- **SRV-9 Sign-in.** A server may name a command with which a person signs in before the
  server can work. See section 13.
- **SRV-10 Removal.** A server that is used by a connection cannot be removed.
- **SRV-11 Changing a server.** Saving a changed server stops the running servers of its
  connections. They start with the new definition at the next call. The image of a files
  server is built again when its files changed.

## 6. Connections

- **CON-1 Creation order.** A connection is created in this order: the admin supplies the
  field values and secrets; the hub starts or reaches the server and reads its tools; the
  admin then enables tools and sets rules.
- **CON-2 Secrets.** A secret is a field value that agents must not receive. The admin
  who entered it can see it again and change it. Secrets belong to the connection; there
  is no separate place where secrets are managed. The hub stores them as they are. A
  message the hub itself writes for an agent never contains the value of a secret, also
  when it quotes what a server printed.
- **CON-3 A connection that cannot start.** When the server cannot be started or reached
  with the values given, the connection is kept, marked as failed, with the reason. The
  admin corrects the values and tries again.
- **CON-4 Changing values.** Changing a value of a connection stops its running server.
  The next call starts it with the new values.
- **CON-5 Own data.** Every connection has its own data folder. The container of the
  connection sees it at `/data`. It is the only place that survives while the server is
  asleep. The server can write to it whatever user it runs as.
- **CON-6 Nothing else from the machine.** A container is never given any other folder of
  the machine the hub runs on.
- **CON-7 Where data lives.** The data folders of all connections are folders inside the
  hub's own data volume. A container is given only the sub-folder of its own connection.
  One backup of the hub's volume covers them all. If the hub may not delete a folder when
  its connection is removed, the connection is removed all the same, and the admin is told
  which folder is left.
- **CON-8 Several connections per server.** Any number of connections may use the same
  server. Each has its own values, data, tools and rules, and its own container when it
  runs.
- **CON-9 Removal.** Removing a connection stops its server and deletes its data.
- **CON-10 Reading the tools again.** The admin can at any time make the hub start the
  server of a connection and read its tools. This is also how the admin tries again after
  a failure (CON-3).
- **CON-11 Approval function.** A connection can name one function that receives the
  approval requests for its tools and for the sites its server wants to reach (section 10).
  It is one function for all of them. Different connections can name different functions.
- **CON-12 Duplicating.** A connection can be made like another one: to the same server,
  with the same values, list of sites, approval function, tools as they were confirmed and
  enabled, and rules. The data of the other one and its sign-ins are not taken over, because two
  servers would change the same data. The new connection is in no endpoint, and its server
  starts when it is first used. The connection of the hub itself cannot be duplicated.
- **CON-13 Sites.** The server of a connection can be kept to a list of sites (RUN-11), also
  from its first start on, when the connection is created. A remote server cannot, because
  the hub runs no container for it.

## 7. Tools: discovery and review

- **TL-1 The hub knows the tools in advance.** The hub asks the server for its tools when
  the connection is created and again every time the server starts. For a remote server
  "starts" means that the hub opens a new session with it; a session is closed after the
  server's idle time, like a container is stopped.
- **TL-2 Stored definitions.** The hub stores the definition of each tool: name, title,
  description, input schema, output schema and annotations.
- **TL-3 Agents see the stored definition.** An agent is always given the definition the
  hub stored and the admin reviewed, never what the server reports at that moment.
- **TL-4 New tools are off.** A tool reported for the first time is not available to
  agents until the admin confirms it.
- **TL-5 Changed tools are off.** When a server reports a definition that differs from the
  stored one, the tool is not available to agents until the admin confirms the new
  definition. Until then the stored definition is kept, and the admin can see both. The
  rules of the tool are kept as they are.
- **TL-6 Missing tools.** A tool the server no longer reports cannot be called.
- **TL-7 Confirming and enabling are two steps.** Confirming accepts a definition.
  Enabling makes a confirmed tool available to agents. The admin enables and disables each
  tool of a connection; both steps can be applied to all tools of a connection at once.
  A confirmation says which definitions were looked at. If the server has reported
  anything else since, nothing is confirmed and the definitions are looked at again, so a
  server cannot get a definition confirmed that the admin never saw.

## 8. Rules on tools

Rules are set per tool of a connection.

- **R-1 Order of checks.** Every call of a tool, whether an agent makes it directly or
  code makes it (section 11), passes these checks in this order:
  1. the tool is enabled and its definition is confirmed;
  2. the arguments satisfy the restriction by schema, if there is one;
  3. the restriction by code allows the call, if there is one;
  4. the rate limit is not exceeded, if there is one;
  5. the call is approved, if the tool requires approval.

  Only then is the call passed to the server.
- **R-2 Restriction by schema.** The admin can give a tool a narrowed input schema in JSON
  Schema. The hub checks the arguments of every call against it. Agents are shown the
  narrowed schema instead of the original one.
- **R-3 Fixed values.** A top-level property of the narrowed schema that has `const` is a
  fixed value. It is not shown to agents as a parameter, and the hub adds it to every
  call. A call in which the agent sends a different value for it is refused.
- **R-4 Restriction by code.** The admin can give a tool a piece of code. It sees two
  variables: `tool`, the name the server gave the tool, and `arguments`, the arguments
  after fixed values were added. If its result (CODE-9) is nothing or true, the call is
  allowed. If its result is a text, the call is refused and the agent receives that text.
  Any other result refuses the call. If the code fails or runs into a limit, the call is
  refused.
- **R-5 Rate limit.** The admin can limit a tool to a number of calls per period, for
  example 30 per hour. The period is counted back from the present moment. A call counts
  once it has passed this check. The limit belongs to the tool of the connection and is
  shared by every endpoint and key that uses it.
- **R-6 Approval.** The admin can mark a tool as requiring approval. Who is asked is set
  for the connection (CON-11). See section 10.
- **R-7 Refusals are readable.** When a check refuses a call, the agent receives a tool
  error that says why in plain words.

## 9. Endpoints

- **EP-1 Address.** An endpoint is an MCP server at `/mcp/<name>` on the hub. The names
  of endpoints and of functions, which are parts of addresses, consist of lowercase
  letters, digits, `_` and `-`, and begin with a letter. The name of a connection begins
  the names of its tools by default (EP-3), so it consists of what agents accept in the
  name of a tool: letters of either case, digits, `_` and `-`.
- **EP-2 Content.** An endpoint offers the tools of the connections attached to it that
  pass check 1 of R-1. A connection can be attached to several endpoints, and an endpoint
  can have several connections.
- **EP-3 Names.** On an endpoint a tool is named by a prefix followed by the name the
  server gave it. The prefix belongs to the attachment of a connection to an endpoint. By
  default it is the name the connection has when it is attached, followed by `_`. The
  admin can change it; it may be empty. Renaming the connection later leaves the prefix
  as it is, so agents keep seeing the same names. Attaching a connection, or changing a
  prefix, is refused when two tools would get the same name; every tool the hub knows of
  the connection counts, enabled or not. When a server later reports a tool whose name on
  an endpoint is already taken, the endpoint keeps offering the tool the hub learnt of
  first, does not offer the other, and its page shows the clash until the admin changes a
  prefix.
- **EP-4 Keys.** An agent can use an endpoint with a key sent in the `Authorization`
  header. Keys are issued per endpoint and carry a label. The admin can see a key again
  at any time. A key can be revoked. The hub records when a key was last used. Revoking
  deletes the key; the journal keeps the label of the key with each entry.
- **EP-5 OAuth.** An agent can also use an endpoint through OAuth, as the MCP
  authorization specification describes it for MCP servers. The hub is its own
  authorization server. Signing in means entering the admin's password. Access obtained
  this way is for one endpoint: the request names the endpoint, and a request that names
  none is refused. An access token lasts one hour and is renewed with a refresh token. The
  admin can list the access obtained this way next to the keys of the endpoint, with the
  name of the application, when it was granted and when it was last used, and can revoke
  it; a revoked application is refused at once. The page on which the admin signs in names
  the application and says where the access will be handed. That is an HTTPS address, an
  address on the same machine, or the address of an application, which has a scheme of its
  own; nothing else is accepted. Any application can register itself with the hub, as that
  specification asks. The hub keeps the applications that obtained access and the latest
  thousand of the others. A hosted agent needs neither a key nor OAuth for the endpoints
  chosen for it (HA-15).
- **EP-6 Turning off.** An endpoint can be turned off without being removed. An agent
  that uses it with a valid key is told that the endpoint is turned off.
- **EP-7 `eval_code`.** An endpoint can have the `eval_code` tool turned on. It is offered
  in addition to the endpoint's ordinary tools, not instead of them. See section 11.
- **EP-8 Restart and cancellation.** After a restart of the hub an agent keeps working
  with the same address and key without being set up again. A cancellation an agent sends
  reaches the call it cancels and no other call, also when two agents use the same key.

## 10. Approvals

There is one mechanism.

- **AP-1 What is approved.** An approval concerns one call: the tool and the arguments the
  server will receive, which are what the agent sent plus the fixed values. Of a session
  it is one step, which is shown with those before it (HA-28). The hub does not know and
  does not show what the server will do inside.
- **AP-2 Request and two addresses.** A call to a tool that requires approval creates an
  approval request. The request has two addresses on the hub's public address: one
  approves it and one rejects it. An address cannot be guessed. Whoever has it can decide.
- **AP-3 Using an address.** A `POST` request to an address decides at once; this is what
  a program sends. A `GET` request shows the request and a button, and the decision is
  made when the button is pressed; this is what a browser sends when a person opens the
  address. A program that only previews links sends `GET`, so it decides nothing.
- **AP-4 Approval function.** When a request is created for a tool of a connection that
  names an approval function (CON-11), the hub sends the request with its two addresses to
  that function (FN-11). The function can decide in its answer, decide later by calling an
  address, pass the addresses to a person or to another program, or do anything else.
  Whatever it needs to know, such as the token of a bot, is in its own values (FN-6). It
  can also say something about the request, for example what an AI thinks of it (HA-21);
  whoever decides sees that beside the request. If the function fails, the request keeps
  waiting, and the failure is shown with the request.
- **AP-5 The call waits.** The call does not return until the request is decided. If it is
  approved, the call is passed to the server and its result is returned. If it is rejected
  or nobody decides in time, the agent receives an error. While a call waits, the hub
  sends the agent a progress notification every 15 seconds, if the agent asked for
  progress; this keeps waiting those agents that count time since the last sign of life.
- **AP-6 Waiting time.** How long a request waits is a setting of the hub. The default is
  15 minutes.
- **AP-7 An agent that stops waiting.** When the agent is no longer waiting for the call,
  the request is cancelled and the call is not made.
- **AP-8 Every request is shown.** A request that comes shows itself in the lower left
  corner of whatever page of the web interface is open: who wants to call which tool with
  which arguments, or to reach which site, what the approval function says about it, and
  a button to approve it and one to reject it. While the function has not answered, this
  is said. Of several it is the one that has waited longest; those for sites of one
  container come together (AP-13). It leaves the keyboard to what the admin is typing, and
  it can be put off. All requests are listed, whether or
  not their connection names an approval function: the waiting ones, each with a way to
  decide it, and the latest hundred of the ended ones with how each ended. Deciding in
  the corner or in the list does the same as a `POST` to the address. An address decides,
  so the hub shows the two addresses of a waiting request the way it shows secrets
  (AD-11). Ended requests are kept as long as the journal (J-5).
- **AP-9 No record of who decided.** The hub records how a request ended: approved,
  rejected, timed out or cancelled. It does not record who or what decided.
- **AP-10 Restart.** Requests that are waiting when the hub stops are cancelled.
- **AP-11 With and without a function.** The function is an addition, not another path.
  Without one, a request waits until the admin, or an agent the admin allowed, decides it
  (AP-8). With one, the hub does the same and also sends the request to the function.
- **AP-12 A function is told of the end.** When a request that was sent to a function has
  ended, in whatever way, the hub tells the function how (FN-11). So a function that
  showed the request to a person, for example in a messenger, can take the buttons away
  and say what became of it, also when it was decided in the web interface. If this fails,
  the request has ended all the same, and the failure is shown with it. What a hub that
  stops could not tell, it tells after its next start.
- **AP-13 Sites.** A container that is kept to a list of sites can be made to ask for the
  others (RUN-12). The first attempt to reach such a site creates a request like one for a
  call. An agent can also ask before it goes anywhere, for several sites at once, which make
  one request (HA-23). A request has the same form, so that a function made for calls can
  deal with it: `tool` is `reach_sites`, `arguments` has the names of the sites as the list
  `sites`, `key` says who asks, such as `Agent: Bookkeeper`, and `endpoint` and `connection`
  are empty. When an agent has asked, `arguments` also has `why`: in a line of at most 200
  characters, what it says that it needs the sites for. Whoever decides sees that beside the
  sites and as its words, for it proves nothing. The request is sent to the approval function
  of the agent, the function or the connection. Some things are different:
  1. A decision holds for a site and not for one connection to it, until the container is
     stopped. What was rejected is refused at once from then on, unless an agent asks for it
     by its name again.
  2. There is one more choice: to approve sites for good, which puts them on the list as well.
     The buttons for sites are “Allow”, “Allow always” and “Reject”. The page at the address
     that approves has the first two. The event for a function has the address of the second as
     `always_url`, and the function can answer `{"decision": "always"}`.
  3. In the corner of the web interface (AP-8) all sites that one container waits for stand
     together, whatever the requests are that they belong to, and are decided together. There
     and in the list each of several can be taken out first: it is rejected while the others
     are allowed.
  4. When the sites of a request come on the list in another way, the request is approved.
     When a site is taken off the list, no earlier approval keeps it open.
  5. The connection waits for the decision. Many programs give up after some seconds, so the
     request does not end with them (AP-7): the next attempt finds it decided, or waits for
     the same decision.
  6. When nobody has decided in time, the next attempt asks again. When the container is
     stopped, its requests are cancelled. Only those go on that a chat of an agent waits for,
     which can sleep meanwhile (HA-23); what is decided then holds for its next container.
  7. At most 50 sites are asked for at the same time for one container. Others are refused.

## 11. Code

- **CODE-1 One sandbox.** There are two uses of code. Both run as Python in Monty:
  1. the restriction of a tool's input by code (R-4), written by the admin;
  2. `eval_code`, written by the agent.
- **CODE-2 Limits.** Every run has a limit on time and on memory. The limits are fixed
  values, not settings: restriction by code 2 seconds and 32 MB; `eval_code` 30 seconds,
  128 MB and at most 50 tool calls. Time means time spent running the code or sleeping.
  Time spent waiting for a tool or for an approval does not count. A tool call beyond the
  50th raises `PermissionError`. The hub runs at most 8 pieces of agent code at a time; a
  further run waits up to 30 seconds for a free place and is then refused.
- **CODE-3 `eval_code`.** The agent sends Python source. Every tool of the endpoint is a
  function with the tool's name on the endpoint, called with keyword arguments and
  awaited: `await mail_search(query="invoice")`. A character of the name that Python does
  not allow in a name is replaced by `_`; the description of `eval_code` lists the
  functions. The agent receives the result of the code (CODE-9) as `result` and what the
  code printed as `printed`.
- **CODE-4 What a tool returns to code.** The structured content of the tool's result if
  there is one; otherwise its text, parsed as JSON when it is valid JSON; otherwise the
  text.
- **CODE-5 Calls from code are ordinary calls.** A tool call made from code passes all the
  checks of R-1 and is recorded in the journal like any other call.
- **CODE-6 Approval inside code.** When code calls a tool that requires approval, the
  awaited call simply waits. When the request is approved, the code continues with the
  result.
- **CODE-7 Errors in code.** A call that the rules refuse, or that is rejected, raises
  `PermissionError`. A request nobody decided in time raises `TimeoutError`. An error
  reported by the tool raises `RuntimeError`. The code can handle all three.
- **CODE-8 Network.** Code has no network access. Code written by an agent reaches the
  outside only by calling tools.
- **CODE-9 Result.** The result of a piece of code is the value it returns with `return`,
  which Monty allows outside a function. Code that ends without returning gives the value
  of its last expression, or nothing when its last statement is not an expression. The
  examples the web interface shows use `return`:

  ```python
  if "password" in arguments["text"].lower():
      return "Notes must not contain passwords."
  ```

## 12. Running containers

This section applies to the containers of connections, of functions and of hosted agents
alike. A container is *used* by a tool call, for a connection, or by an HTTP request, for
a function or an agent. What else is use of an agent is said in HA-8.

- **RUN-1 Asleep by default.** A container is not running until something uses it. The
  first use starts it. Uses that arrive while it starts wait for it, and a start that
  fails has failed for all of them.
- **RUN-2 Sleep after idle time.** When no use has been in progress for the idle time, the
  hub stops the container.
- **RUN-3 Stopping gives time to save.** The hub stops the container the way Docker does:
  the image's stop signal, which is `SIGTERM` unless the image says otherwise, then a kill
  once the stop time has passed. Containers are started with Docker's init process
  (`docker run --init`), so that a program which does not handle the stop signal stops at
  once instead of after its stop time.
- **RUN-4 What survives.** Only the data folder survives a stop, for an agent its two
  folders (HA-4). Saving everything that matters there is the job of the server, the
  function or the agent.
- **RUN-5 One container each.** A connection, a function or an agent never has more than
  one container at a time, but for those in which the tools of an agent work beside it
  (HA-26). A new start waits until the previous stop has finished. When a function or an
  agent is stopped while it still starts, the start is given up, the build of its image
  included.
- **RUN-6 Missing image.** If the image is gone when the container has to start, the hub
  pulls or builds it again.
- **RUN-7 Start and stop of the hub.** When the hub starts it removes containers left over
  from an earlier run. When the hub stops it stops the containers it started.
- **RUN-8 Not the hub's neighbours.** The hub never stops or removes a container it did
  not start, and never removes an image it did not build. When such a container holds a
  name the hub needs, the start fails with the reason.
- **RUN-9 Limits of a container.** A container is limited to 1 processor and 2 GB of
  memory, the container of a hosted agent to 2 processors and 4 GB. Of what a container
  prints, Docker keeps the last 10 MB.
- **RUN-10 Waiting for an answer.** The hub waits for the answer to a call or a request
  for at most one hour. The caller can stop waiting earlier, which cancels it.
- **RUN-11 A list of sites.** Without a list a container reaches everything: the internet, the
  machine and what is on its networks. The admin can keep the container of an agent, of a
  function or of a connection to a list of sites. An entry is a site, such as `example.com`,
  or `*.example.com` for every name below it, or `*` for every site. The container then
  reaches these sites over HTTPS and HTTP at their usual ports, and nothing else:
  1. It is on a Docker network of its own without a way out, which is made when it starts and
     removed when it is stopped. Only the hub is there besides it. The hub gives its own
     address there as the one of every name, reads from the beginning of a connection which
     site is meant, and passes the connection on if that is allowed. It passes on each request
     over HTTP by itself. Nothing else of the hub answers at this address.
  2. Programs in the container need no setting for this. What is said on an encrypted
     connection stays between its two ends. So where a provider serves many sites at one
     address, it is up to the provider whether a request for another of them is answered.
  3. An address in place of a name, other protocols, and the machine and its private networks
     are not reached, also when the name of a site leads there. What the machine offers to the
     internet under a name is a site like any other.
  4. A change of the list holds at once. Connections to a site that is taken off it are ended.
     When a list is given or taken away, the container is started anew.
  5. A container has at most 1000 connections at a time.
- **RUN-12 Other sites.** A new list asks for approval when the container wants to reach a site
  that is not on it (AP-13). The admin can choose to have such sites refused instead. A
  program is told what became of it: an encrypted connection ends with the alert “access
  denied”, and a request over HTTP receives status 403 with the reason.

## 13. Sign-in

- **SI-1 Why.** Some servers need a person to sign in once before they can work: scan a QR
  code, type a code from a message.
- **SI-2 A terminal into the container.** The hub runs the sign-in command named by the
  server in the container of the connection, with the connection's values and data. What
  the command prints the admin sees, and what the admin types the command receives. The
  hub does not know the steps of any particular sign-in. The terminal works through
  operations (section 19): one starts the sign-in, one returns what the command has
  printed since it was last asked and waits when there is nothing new, one passes on what
  was typed, one tells the command the size of the terminal, one ends it. The web
  interface shows them as a terminal on the page of the connection; an agent can use the
  same operations as tools. Whoever uses them has a terminal inside the container, and
  with it the secrets of the connection.
- **SI-3 Instead of the server.** During sign-in the container of the connection runs the
  sign-in command instead of the server: the command is the whole command line and
  replaces the image's entry point. The server is stopped first, and calls that arrive
  meanwhile wait. Ending the sign-in stops the command, and so does starting another one. A
  sign-in that nobody has read from or typed into for ten minutes is ended by the hub.
- **SI-4 Result.** The command keeps the outcome of the sign-in in the connection's data,
  so that it does not have to be repeated after the server sleeps.
- **SI-5 The hub does not track sign-in.** The hub does not know whether a connection is
  signed in. A server that is not signed in says so itself when a tool is called.

## 14. OAuth towards remote servers

- **OA-1 The hub is an OAuth client.** When a remote server requires OAuth, the hub obtains
  access the way the MCP authorization specification describes it for clients: discovery
  of the authorization server, registration of the client, authorization code flow with
  PKCE. A server is not marked as using OAuth. When a remote server answers that access
  is not authorized (HTTP 401), the hub looks for the server's OAuth metadata: if the
  server has it, the connection asks the admin to sign in; if not, the connection fails
  with the reason, as with a wrong key.
- **OA-2 Registration.** The hub registers itself with the authorization server
  automatically. For a server that does not allow that, the admin enters a client
  identifier and, if needed, a client secret. They are kept with the connection.
- **OA-3 The admin signs in.** The admin completes the sign-in in a browser. The hub
  receives the result at an address of its own.
- **OA-4 Tokens.** Tokens are kept with the connection like its secrets. The hub refreshes
  them when needed. If access cannot be renewed, calls fail with a clear error and the
  connection asks for sign-in again.
- **OA-5 Keys still work.** A remote server that accepts a key in a header is used with a
  secret field and a header (SRV-5, SRV-7), without OAuth.

## 15. Functions

- **FN-1 What a function is.** A function is an HTTP service that the hub runs in a
  container and publishes at an address. The hub knows nothing about what is inside: any
  language, any framework. A function receives a webhook, decides approval requests, runs
  a bot, or does whatever else the admin wrote it for.
- **FN-2 Definition.** A function is defined by a container image, or by a list of files
  with a `Dockerfile` from which the hub builds the image, as for a files server (SRV-3).
- **FN-3 Port.** The hub starts the container with the environment variable `PORT` and
  passes requests to that port over HTTP. This is the container contract of Knative and
  Cloud Run, so an image made for them, or made with a Functions Framework, works
  unchanged. The hub uses the contract only; it installs none of those systems.
- **FN-4 Address.** A function is reached at `/fn/<name>/…` on the hub's public address.
  The hub passes the request on with `/fn/<name>` removed from the path, as if the
  function stood at the root. The method, the rest of the path, the query, the headers
  and the body are passed on unchanged, and so is the answer. The original host and
  scheme are given in the `Forwarded` header, and the removed part of the path in
  `X-Forwarded-Prefix`.
- **FN-5 The address is public.** A request to a function needs no key, because the
  services that call it, such as the webhook of a messenger, cannot send one. A function
  decides itself whom it answers. The session of the web interface is not sent to a
  function. A page that a function serves stands on the hub's own address, so a script on
  it can use the web interface when the signed-in admin opens that page: a function is
  the admin's own code and is trusted like the admin.
- **FN-6 Values.** A function has environment variables. Each has a name, a value and a
  flag saying whether it is a secret. A secret value is treated like the secret of a
  connection (CON-2).
- **FN-7 Data.** A function has its own data folder at `/data`. Everything CON-5, CON-6
  and CON-7 say about the data of a connection holds for it.
- **FN-8 Sleep.** The container of a function is run as section 12 describes. The first
  request starts it, and the hub passes the request on once the port accepts connections.
  A function has an idle time and a stop time, with the same defaults as a server
  (SRV-8).
- **FN-9 Saving.** When a function is created or changed, the hub builds or pulls its
  image and starts the container once, so that a mistake shows at once. A function that
  cannot be built or started, or that does not open its port, is kept, marked as failed,
  with the reason. Changing a function stops its running container.
- **FN-10 A request that cannot be served.** When a request arrives and the container
  cannot be started, the caller receives an error answer that says so.
- **FN-11 Approval requests.** A function that a connection, an agent or another function
  names as its approval function receives each approval request as a `POST` to its root
  in the CloudEvents format, binary mode: the headers `ce-specversion: 1.0`, `ce-type:
  grimbox.approval.requested`, `ce-source` with the hub's public address and `ce-id` with
  the identifier of the request, and a JSON body with `id`, `endpoint`, `key`,
  `connection`, `tool`, `arguments`, `approve_url`, `reject_url` and `expires_at`. If the
  function answers with the JSON body `{"decision": "approve"}` or `{"decision":
  "reject"}`, that decides the request. A text in `message`, with a decision or without,
  is shown with the request. A decision of another kind counts as a failure of the
  function. Any other answer leaves the request waiting; the function, or whoever it
  passed the addresses to, decides later by calling an address. The function may keep the
  request open for as long as the approval request waits. When the request has ended, the
  function receives a second event with `ce-type: grimbox.approval.ended` and, as
  `ce-id`, the identifier with `-ended` after it. Its body has `id`, `endpoint`, `key`,
  `connection`, `tool`, `arguments`, `ended_at` and `status`, which is `approved`,
  `rejected`, `timed out` or `cancelled`. It comes also when the function decided itself.
  It comes after the function has answered the first event; one that has not done so
  within five seconds after the end is let go. The answer to it means nothing, and it can
  come twice when the hub was stopped meanwhile. The hub sends the events to the
  container directly, not through the function's public address, and refuses a request to
  that address whose `ce-type` begins with `grimbox.`: a function can trust that they
  come from the hub.
- **FN-12 Removal.** Removing a function stops its container and deletes its data. A
  function that something names as its approval function cannot be removed.
- **FN-13 Output.** The hub keeps the last 200 lines the container of a function printed
  and shows them on the page of the function, so that the admin can see why a function
  misbehaves. A secret value of the function that appears in a line is replaced by a
  mask.
- **FN-14 Sites.** A function can be kept to a list of sites (RUN-11), and can name another
  function that receives its requests for others (AP-13).

## 16. Hosted agents

- **HA-1 What a hosted agent is.** A hosted agent is a folder with everything that makes
  the agent, and a container with Claude Code that works in this folder. The interface of
  the agent is what the container serves over HTTP. It lies in the folder as well, so the
  agent can change it. The hub knows nothing about what the interface is; it starts the
  container, passes requests on to it, shows it to the admin and puts it to sleep. The
  name of an agent is any text that no other agent has.
- **HA-2 A new agent.** To create an agent the admin gives its name and chooses what its
  interface begins as: the messenger (HA-9) or the minimal interface (HA-10). The hub gives
  it a `Dockerfile` and a folder in which there are this interface with the packages it uses,
  the program that starts it, notes on how it runs and how to change it, and a `CLAUDE.md` in
  which the agent writes what it is for, once it has found that out in its first conversation.
  From then on all of this belongs to the agent. The hub never changes it, also not when a newer
  version of the hub gives new agents something else, and it has no other interface to put
  in its place. What the hub itself tells an agent is kept apart from this (HA-16).
- **HA-3 gVisor.** The container of an agent always runs under gVisor
  (<https://gvisor.dev>), the Docker runtime `runsc`: the programs in it talk to a kernel
  of gVisor instead of the kernel of the machine. Docker's own filter of system calls
  (seccomp) is off in it: it is there for the kernel of the machine, which gVisor guards with
  filters of its own, and it would keep the browser from having its sandbox (HA-22). The hub
  does not install gVisor. Without it an agent does not start, and the reason says what to
  install.
- **HA-4 Container and folders.** An agent has two folders of its own, which are kept:
  `/workspace`, the folder in which Claude Code works, and `/home/agent`, its home, with
  the chats, the settings of Claude Code and the programs the agent installs for itself.
  Everything CON-5, CON-6 and CON-7 say about the data of a connection holds for them. The
  container is built from the files of the agent, one of them its `Dockerfile`. It is
  built outside gVisor, so the admin changes these files and the agent cannot. The port
  (FN-3), the environment variables (FN-6), the idle time, the stop time (FN-8) and the
  output (FN-13) are as for a function.
- **HA-5 Starting.** Creating, changing or restarting an agent starts its container, so
  that a mistake shows. Building the image can take minutes, so the operation does not
  wait for it. A browser that opens the interface meanwhile gets a page that says so and
  shows the interface as soon as it is there. An agent that cannot be built or started is
  kept, marked as failed, with the reason, which is shown in place of its interface.
  Opening the page of a failed agent does not start it again; restarting, changing or
  repairing it (HA-13) does.
- **HA-6 Address.** The interface of an agent is reached at an address on the hub's public
  address that cannot be guessed. Whoever has it can use the agent, so the hub hands it
  out like a secret (AD-11). It stays the same until the hub is started again. The hub
  passes HTTP requests and WebSockets on with this part removed from the path, and names
  it in `X-Forwarded-Prefix`. The pages of an interface use relative addresses, because
  the interface does not stand at the root.
- **HA-7 Kept apart.** The web interface shows the interface of an agent in a frame. The
  browser is told, by the frame and by a header of every answer, to treat the interface as
  a stranger to the hub: it cannot reach the hub's pages or its API, and has no cookies
  and no storage in the browser. Cookies the browser has for the hub's address are not
  passed on to the agent, and headers of an answer that would hold for the whole address,
  such as `Set-Cookie`, are not passed on to the browser. Other containers on the machine
  can reach the port of an agent. So the hub sends the header `X-Grimbox-Secret` with
  every request, and gives the container the same secret in `GRIMBOX_SECRET`: an interface
  that compares them answers only the hub. Both interfaces a new agent can have do so. They
  also answer the agent itself, but not a page from elsewhere that is open in a browser of
  the agent.
- **HA-8 Sleep.** An agent sleeps and wakes as section 12 describes. What is said over a
  WebSocket is use of the agent; an open WebSocket on which nothing is said is not. Before
  the hub puts an agent to sleep it asks for `/ping`. The answer
  `{"status": "HealthyBusy"}` means that the agent is at work although nobody uses it, and
  it is left running for another idle time. Any other answer lets it sleep. An interface
  that does not answer at all, because the agent is repairing it for example, is asked
  again after another idle time and once more after that. The answer can also have a
  number `unread`: how many chats hold something that nobody has seen. The hub asks for it
  while somebody looks at the list of agents, and before it stops the container, and keeps
  it for as long as the agent sleeps. `/ping` is the health check of Amazon Bedrock
  AgentCore, so an agent made for it is understood.
- **HA-9 Messenger.** The interface most agents begin with. A chat is a conversation with
  Claude Code, shown the way messengers show one: a list of chats on the left, the open
  chat beside it, and the place to write below.
  1. The list has the chats people held with the agent, the last used first, by the
     titles Claude Code gives them. It marks those in which Claude is working, those in
     which it waits for an answer, and those with something new that nobody has seen. A
     chat can be renamed, searched for by its title, forked and deleted, with the files
     attached in it. The page opens with the chat used last.
  2. Answers appear while they are written, with Markdown shown as it is meant. What
     Claude did in between is one line, such as “Ran 3 commands, read 2 files”, which can
     be opened down to each command and its output. While it goes on, the line counts the
     steps, as Claude Code does in a console: “Thinking for 2 s, running 3 commands”.
     Under it stands what is being done at the moment: the end of a thought, the command,
     the file, or what a tool was given. What Claude asks is a form with its choices, and
     an answer in one's own words is possible.
  3. A fork is a new chat that has everything said up to an answer and goes on from there;
     the first chat stays as it is. What a person said can be said differently in the same
     way.
  4. Files are attached with a button, by dropping or by pasting them, and Claude
     receives them together with the message. A file that Claude names in an answer opens
     beside the chat with a click, Markdown, pictures and web pages as they are meant to
     be seen; from there the whole folder of the agent can be looked through and every
     file downloaded. A web page among the files may be from a stranger, so it runs apart
     from the interface and does not learn the address of the agent (HA-6).
  5. What is said while Claude is working waits until Claude reads it, and stands where
     it was read. Work can be stopped. What was said and did not arrive, because the
     connection was lost or the interface was restarted at that moment, is said again by
     itself.
  6. What Claude started in the background keeps the chat and the agent running for up to
     an hour after Claude has ended its work, and the chat says what goes on.
  7. The model and its effort are chosen for all chats of the agent. The commands and
     skills of Claude Code are offered after `/`.
  8. While the hub is not signed in to Claude, the chat says so in place of an answer, and
     where somebody can sign in (HA-14).
- **HA-10 Minimal interface.** A list of chats on the left and the open chat beside it, as
  small as this can be, for an agent that makes something else of it. What is shown of a
  chat is the console of Claude Code itself: everything that works in a terminal works
  there. Only Ctrl+Z takes back what was typed, because there is no shell to bring Claude
  Code back from the background. The console has the size of the browser used last.
- **HA-11 Chats go on.** This holds for both interfaces.
  1. Several chats can go on at the same time, also while none of them is open, and a chat
     can be open in several browsers at once.
  2. Claude Code does not ask for permissions. What keeps it from doing harm to the
     machine is the container.
  3. An agent in which some chat is working is not put to sleep. When it sleeps, an open
     page says so, and writing in it wakes the agent and goes on with the chat. A chat
     that waits for an answer does not keep the agent awake; after the sleep it shows
     that its question was not answered.
  4. A chat in which Claude ended its work, or asked something, while nobody had the chat
     open is marked in the list until somebody opens it. In a page that the hub has hidden
     (HA-33) it is not open. The number of these chats is what the hub is told (HA-8).
- **HA-12 Changing the interface.** The agent changes the files of its interface, and the
  change takes effect when it restarts the interface. The command for this starts the
  changed interface beside the running one first, and looks whether the page and
  everything it loads is there and its scripts can be read. If not, the running one stays.
  Chats go on while the interface is restarted, the one in which the agent does this
  included. Open pages load the new interface by themselves, and what goes wrong in them
  the agent is told. The folder is a git repository from the first start on, so that a
  change can be taken back. When something is committed, the agent decides, for example
  once it has checked that it works.
- **HA-13 Terminal.** An agent whose interface does not work is repaired in a terminal,
  which opens from its settings. In it Claude Code runs in the folder of the agent, and a
  shell when Claude Code has ended. The terminal takes the place of the interface, as the sign-in takes the
  place of a server (SI-3), and works through operations of the same kind (SI-2). When it
  is closed, the next use starts the interface again.
- **HA-14 Claude.** The hub is signed in to Claude, once for all agents, and passes on what
  they say to it.
  1. The admin signs in on the page of an agent, which asks for it as long as nobody has done
     so, or in the settings (AD-5). The hub leads to the page of Claude at which a person
     agrees, and takes the code that is shown there. It leaves the rest to the command that
     Claude Code has for a sign-in that lasts a year, in a container of its own. A sign-in
     that Claude does not accept any more is asked for again. All agents have a new one at
     once, without a restart.
  2. No agent has the sign-in, so none can give it away or put another in its place. Claude
     Code in the container takes the hub for Claude. The hub recognises the agent as it does
     at its endpoints (HA-15), and signs in for it. It passes on what is said to Claude and
     nothing else that an account offers, and the answer while it is written. It keeps none
     of it.
  3. An agent that has a token or a key among its own variables, in `CLAUDE_CODE_OAUTH_TOKEN`
     or `ANTHROPIC_API_KEY`, signs in with that. One whose variables name another way to
     Claude, as `ANTHROPIC_BASE_URL` does, goes that way.
- **HA-15 Endpoints.** The admin chooses in the settings of an agent the endpoints whose
  tools it has. Claude Code in its container has these tools from the start, without a key
  and without a sign-in: the hub recognises the agent by a secret that it makes up itself
  and writes into its part of the agent (HA-16). The agent reaches the endpoints at an
  address on the network of its container, which answers nobody else. What holds for the
  calls of other agents holds for its calls: rules, approvals, and the journal, which
  names the agent in place of a key. An agent that has an endpoint uses no other MCP
  servers in Claude Code. The connectors of an account of Claude no agent has: they would
  pass by the hub with its rules and its journal. An endpoint that is taken from an agent
  refuses it at once.
- **HA-16 The part of the hub.** The container of an agent has one more folder,
  `/etc/claude-code`, which it can only read. The hub writes it anew at every start, so it
  is always of the present version of the hub. Claude Code reads instructions there, and
  settings that no others change:
  1. `CLAUDE.md` tells the agent its name, that it is there to do the work people give it
     and not to develop a product, how it works, where it lives, and how it keeps its
     folder in order. Claude Code reads it in every chat, so it is brief and says only
     what the agent could not find out by itself. What the `CLAUDE.md` in the folder of
     the agent says comes before it.
  2. The settings tell Claude Code to reach Claude through the hub (HA-14). They keep its
     memory in the folder of the agent, in `memory`, where people can read it and git has its
     history. They turn off the connectors of an account of Claude (HA-15), the timers of
     Claude Code, which would not go off while the agent sleeps, and the line about Claude
     under every commit. They hide from the model what is meant for developers. They let a
     chat grow to a million tokens before Claude Code summarizes it; the variable
     `CLAUDE_CODE_AUTO_COMPACT_WINDOW` of an agent sets another size.
  3. The endpoints of the agent (HA-15), if it has any.
- **HA-17 Removal.** Removing an agent stops its container and deletes its folders.
- **HA-18 A name of its own.** The hub can be given a domain for agents (DEP-6). Then the
  address of an agent (HA-6) begins with a name below this domain, its number:
  `1.grimbox.example.com`. At this name there is nothing but this agent. To a browser the
  interface is then a stranger to the hub without further ado. So it may use the storage
  of the browser and cookies it sets in its pages, and the browser keeps its files, which
  makes it open faster. It still cannot reach the hub: the API refuses requests that a
  browser sends from another name, and no page of the hub shows itself in a frame. The
  names have to lead to the hub, over HTTPS if the hub is reached so. A proxy that obtains
  a certificate for each name when it is first used can ask the hub at
  `/agent-name?domain=…` whether there is an agent of this name.
- **HA-19 Schedule.** What an agent does later, or again and again, is the business of the
  agent. Its answer to `/ping` (HA-8) can have a list `schedule`: of each thing its
  `name`, `when` in words, and `next`, the time at which it is due, unless it is paused.
  The hub shows the lists of all agents as one, also of those that sleep. When something
  is due and the agent sleeps, the hub starts its container and does no more; the
  interface does what is due and then tells the next time. What was due while the hub did
  not run is due when it runs again. An agent that has left it undone is started again for
  the same thing after five minutes at the earliest, and one that cannot be started after
  an hour. The schedule is changed at the agent only.
- **HA-20 Tasks.** Both interfaces of a new agent keep the schedule in the folder `tasks`,
  one file for each task: a name, a time or a cron expression, and what is to be done.
  Times are meant in the time zone of the browser used last, unless the file names
  another. The clock of the chats is set to it as well. When a task is due, its text is
  said to Claude in a new chat, which counts as not seen until somebody opens it, unless
  Claude answers that there is nothing to report; a task can also name the chat in which
  it is to be answered, as for a reminder. A task with a time is done once, and its file
  is removed. One that was missed several times is done once. It is noted as begun before
  it begins, so it is not done twice. The messenger lists the tasks with the chats in
  which they were done, and there they can be done at once, paused and removed. The chat
  of a task stands among the other chats only until it was seen or somebody says something
  in it.
- **HA-21 Triggers.** An agent can have triggers. A trigger is an address on the hub to
  which a program sends JSON with `POST`, and which answers with JSON from the agent. The
  admin makes it in the settings of the agent: a name, what the agent is to do with what
  comes in, and two JSON Schemas (draft 7), one of what comes in and one of the answer,
  which is an object. The hub refuses a request that does not fit the first with status
  400 and says what is wrong, without waking the agent. Otherwise it wakes the agent and
  puts the request to its interface with `POST /trigger`. Claude Code is made to keep to
  the second schema, and the hub checks the answer again: the caller receives an answer
  that fits, or an error with the reason, 502 when the agent did not manage it and 504
  after ten minutes. What comes in is given to Claude as data and not as an order. An
  address holds a key that cannot be guessed; whoever has it can call the trigger, so it
  is handed out like a secret (AD-11). It stays the same until the trigger is removed.
  Several calls are thought about at the same time, each in a chat of its own, which the
  messenger shows in its search only. The settings show when a trigger was called last and
  why that failed, and there it can be tried.
- **HA-22 Browser.** The container of a new agent has a browser, Google Chrome, and the
  command `agent-browser`, with which Claude Code uses it. The browser has a window, on a
  screen that nobody sees, because some sites turn away one without. Its own sandbox is on,
  so that what breaks out of a page does not get at the files of the agent. All chats of
  the agent share the browser. What is signed in to there (HA-31) stays signed in while the
  agent sleeps, also where the site means it to end with the browser: the browser is closed
  before the container is stopped. A browser that was killed with its container opens again
  as well, without such sign-ins.
- **HA-23 Sites.** An agent can be kept to a list of sites (RUN-11), and can name a function
  that receives its requests for others (AP-13). A new agent is kept to one from the start. The
  list is empty, and it asks for approval, so it reaches nothing that nobody has allowed. The
  admin can fill the list or take it away in its settings.
  1. The list has no exceptions. Claude is reached through the hub (HA-14), also with an empty
     list, and the packages of its interface a new agent has from the start. Its container
     reaches the sites of Anthropic only if they are on the list.
  2. Through the hub nothing is left with a stranger either. What such an agent says to Claude
     goes on with the sign-in of the hub, or with a token or a key from the variables of the
     agent, but not with any other, which would lead to the account of somebody else. The hub
     refuses what sends the servers of Claude to an address: a picture or a document by its
     URL, the tool `web_fetch`, and MCP servers that the request names. It also refuses a
     thread, which Claude would go on with as another agent has begun it. The hub looks at a
     request while it passes it on, without changing it or taking it in as a whole, so that no
     agent can fill the memory of the hub.
  3. When it starts it is told which sites it reaches and how to ask for others: by their
     names, for all that it needs at once, at `http://grimbox.internal/sites`, saying what it
     needs them for and in which chat it asks. Without a reason nobody is asked. It hears how
     each of the sites stands. The hub waits up to 20 seconds with
     this answer: whoever is at the screen decides within that time, and the agent goes on.
     Otherwise it can tell people what it waits for and end its work. Its requests go on also
     while it sleeps. When one has ended, the hub says how in that chat, for which it wakes the
     agent, and the agent goes on there.
  4. The hub says something in a chat with `POST /say` to the interface. Both interfaces a new
     agent can have take it, but not for a chat in which the agent answers a program (HA-21),
     because the program takes the first answer. Where nothing can be said later, the hub waits
     100 seconds with its answer and then says that the agent has to ask again.
  5. Nobody is asked about what a browser wants. A page loads from dozens of other sites, most
     of them for advertising. So the hub refuses a browser in the container at once each site
     that is not open. The agent can ask the hub which these were, and asks for those that the
     page needs. The hub recognises a browser of the Chrome family by the way in which it
     begins a connection.
  6. Claude Code is told to wait for a page as long as it can be made to, which is two minutes,
     and not to look for updates or plugins and not to report on itself, so that nobody is
     asked for sites that the agent does not need.
  7. The list is about the container. Claude searches the web for the agent, the tools of an
     endpoint reach what their own servers reach, and the interface of the agent runs in the
     browser of whoever opens it, which reaches every site. So does the browser in which the
     admin signs in to sites for the agent (HA-31), because it is the admin who goes there.
  8. The containers in which the tools of the agent work for others (HA-26) are kept to the
     same list. What is allowed is allowed for all containers of the agent, until the last of
     them is stopped.
- **HA-24 Tools for others.** A hosted agent can have tools of its own, which other agents
  call. Each of them is a file `<name>.md` in its folder `tools`, which it writes itself. The
  hub reads these files, so that no program of the agent has a say in what it is told: when
  the admin looks at the agent, from time to time while the agent runs, and before every
  call. An agent has up to 20 tools, in files of up to 16 KB. A file that is no tool is
  shown to the admin with the reason; a link is none.

  An agent with a tool is a connection as well (section 6), without a server. Its tools are
  reviewed, enabled, given rules and put into endpoints like those of any connection, and
  calls of them are recorded in the journal. The settings of the agent say how many tools it
  has and lead to its connection. The connection is named after the agent. It comes with the
  first tool and goes with the agent. A tool that the admin has not confirmed goes with its
  file.
- **HA-25 What is declared.** The file begins with a header in YAML with these fields and no
  others:
  - `description`;
  - `input`, what the tool takes, and `output`, what its result is;
  - `run`, the command that does the work. Without it Claude Code does the work and is told
    the text below the header;
  - `state`, what the tool has of the agent (HA-26);
  - `approval`: with `true` every call needs approval, whatever the admin has set (R-6);
  - `session`: with `true` the tool can go on after its first answer (HA-27).

  `input` and `output` are written in a small part of JSON Schema, in which an object can be
  written as its fields alone. All fields are always there: a caller can leave out only what
  has a `default`, which the hub fills in, and can give nothing else. An unknown word makes
  the file no tool, and so does the name of a field that the API of Claude would refuse. A
  text in `input` needs a limit: an `enum`, a `pattern`, a `format` or a `maxLength`.
  Values that do not fit are refused before anything of the agent is started. Neither a file
  nor a value can keep the hub busy, however it is written. Callers are shown the full JSON
  Schema.

  A changed header is a changed definition (TL-5). A changed program or text is not noticed,
  just as with a server.
- **HA-26 What a tool has of the agent.** The state of an agent is its two folders, with its
  files, its memory and its sign-ins. `state` is one of these:
  1. `read`, when nothing is said: the tool works in a container of its own with a copy of
     the folders as they are at the moment of the call. An agent that is awake is held still
     while they are copied, about a second for each gigabyte. What a program of it has only
     in memory is not in the copy: the browser, for example, writes a new sign-in down
     within five seconds. The agent is not woken for a call.
  2. `none`: it works in a container of its own that has nothing of the agent but its folder
     `tools`: no other files, no variables but its own for Claude (HA-14), and no tools of
     endpoints.
  3. `write`: it works in the container of the agent, beside its interface. The agent is
     woken for it and stays awake as long as it lasts.

  In the first two everything that was written is thrown away with the container after the
  call or the session, so that no call can leave something behind for the next one. In the
  third everything stays. These containers are like that of the agent (HA-3, RUN-9), are kept
  to the same list of sites (HA-23), and reach Claude through the hub as well (HA-14). Up to
  four of them run for an agent at a time. In the agent itself one call or session takes place after the other,
  because it has one folder and one browser. Who has to wait waits for up to a minute, and a
  session whose caller has taken no step for half a minute gives way. While the terminal of
  an agent is open its tools do not work.
- **HA-27 What is said.** The hub starts what does the work and writes a line of JSON to its
  standard input, `{"step": "start", "arguments": …}`. It answers with a line that has
  `result` or `error`. In a session `steps` can stand beside `result`: what can come next,
  each with `name`, `description`, `input` and `approval`, as in a header. The step that the
  caller chooses is the next line, and an answer without `steps` is the last. The steps can
  be others in every answer; what they are is up to whatever answers. `output` is about the
  last result.

  An answer that is not of this form, or that nobody has asked for, ends the call or the
  session. The end of whatever else is printed is kept for the admin. An answer has up to
  1 MB. A program that prints a longer line, or more than 256 MB on the way to one answer, is
  ended.

  Claude Code is told in words what was called or chosen, with the values as data, and is
  made to answer in the same form. An answer that the hub does not accept it can correct
  twice.
- **HA-28 Sessions.** To callers a session is one tool that always has the same form: `step`,
  `session` and `arguments`. Its description says how it is used, and what `start` takes.
  Each answer names the steps that are possible next and a new value for `session`; one
  without steps was the last.
  1. **Only what was offered.** The hub remembers the last answer and lets through only a
     step that is in it, with values that fit. A refusal says what is possible instead. What
     is refused does not reach the agent and changes nothing.
  2. **One step for one answer.** The value of `session` is good for one step. The same step
     with the same values sent again gets the same answer, and nothing is done again: at the
     same moment, later, and for five minutes after the end. Another step with it is refused.
  3. **One caller.** Only whoever began a session can go on with it: the same key, the same
     access through OAuth, the same agent. What runs beside an agent (HA-26) is not taken for
     the agent. When it ends, so do the sessions that it began.
  4. **Rules.** Every step is a call that passes the checks of R-1. The restriction by schema
     is about what `start` takes. The restriction by code sees the step as `step` and its
     values as `arguments`. A step needs approval when the tool does or when the agent marked
     it. The request shows every step before it, where a long value is cut and that is said,
     and the last result.
  5. **Not done, or not known.** Until the line of a step is written nothing has been done,
     whatever goes wrong. After that, when no answer comes that can be accepted, the caller is
     told that it is not known whether the step was done. The hub repeats no step. A caller
     that stops waiting before that has not taken the step; after that the step is finished,
     and its answer waits.
  6. **The end.** A session ends with an answer without steps, with the step `end`, five
     minutes after the last step, after an hour or a hundred steps, after three rejected
     steps, when its tool is turned off or changes, when the agent is changed or removed, when
     the hub stops, and when the admin ends it. A step may take ten minutes. The time a step
     waits for approval does not count. After a new start the hub still knows for five minutes
     how the last step of each session ended.

  Agents that call each other do so at most three deep. What works in an agent itself counts as
  that agent, with which the count begins anew; there it is the turn-taking that ends a circle.
- **HA-29 The command `hub`.** The part of the hub (HA-16) has notes for the agent on how to
  make a tool, `tools.md`, and a command for its programs, `hub`. `hub check` says how each
  file in `tools` was understood, and whether the tool is on. `hub call` calls a tool of the
  endpoints of the agent, as Claude Code would, or one of its own, to try it (HA-30). So an
  agent made by an earlier version of the hub can have tools too.
- **HA-30 Trying a tool.** A tool of an agent can be tried before it is confirmed or enabled:
  by the agent itself, and by the admin in the web interface, where what it takes is a form
  and the steps of a session are buttons. Its rules hold, and the call is recorded. What
  works beside the agent (HA-26) cannot try its tools, because one of them could change the
  agent.
- **HA-31 The browser for the admin.** The admin opens the browser of an agent from its
  settings, mostly to sign in to a site for it. The web interface shows the screen of an
  ordinary Chrome, to which the hub passes on what the admin types, clicks and pastes. It
  begins with the session that the browser of the agent has: its cookies, and what sites
  keep in the local storage. At the end the admin saves the session or cancels. Whatever has
  changed in a session that is saved, a sign-out as well as a sign-in, changes in the browser
  of the agent, which is woken for it and otherwise stays where it was. What sites keep in
  other places, such as IndexedDB, is not passed on. The admin can also reset the session:
  the browser of the agent then forgets everything it keeps and is as new.

  The agent does not see what the admin does, and never has the password. This browser runs
  in a container of its own, made like that of the agent, which can read the home of the
  agent to take the session from and has nothing else of it. The agent goes on with its work
  meanwhile. No program drives this browser, because some sites let nobody sign in to one
  that says so. Only a page of the hub that the admin has opened reaches the screen, and the
  hub keeps nothing of what passes through.

  The container is removed with everything in it when the session is saved or reset, when
  the admin cancels or leaves the page, when nobody has looked at it for half a minute or
  has done anything in it for ten, when it is opened again elsewhere, and when the agent
  is changed or removed. The part of the hub (HA-16) tells the agent the address of the
  page, so that it can give people a link when a site wants a sign-in.
- **HA-32 Folders.** The admin keeps the agents in order with folders, which can hold folders
  too. Everything stands where the admin has put it; an agent that nobody has moved yet comes
  last, by its name. Agents and folders are dragged with the mouse, or with a finger that has
  rested on them for a moment. A line shows where what is held would go. The middle of a folder
  takes it in: the folder is marked then, and a closed one opens after half a second. Escape puts
  it back, and does not reach the agent that is open. For whoever cannot drag, the menu of an
  agent or a folder moves it into a folder or out of all of them.

  Removing a folder removes nothing else: what it held takes its place. Nothing about an agent
  depends on the folder it is in. The hub keeps the folders and the order, so they are the same in
  every browser. Which folders are closed each browser keeps for itself; the ones around an agent
  open with its page.

- **HA-33 Left and back.** An interface stays open for half a minute after the admin has gone to
  another agent or another page of the hub. Whoever is back by then finds it as it was: what was
  written and not sent, what was opened, how far it was scrolled. What was just said to an agent
  that sleeps still reaches it. Meanwhile the interface is hidden, and the hub takes the keyboard
  from it. An interface that was not there yet when it was left is closed at once. After the admin
  has restarted the agent, changed it or opened its terminal, its interface is opened anew.

  The hub tells the page in the frame when it hides it and when it shows it again, with
  `postMessage`: `{"hidden": true}` or `{"hidden": false}`. It tells it as well each time it has been
  loaded. A page that knows this answers with `{"understood": true}`. Both interfaces of a new agent
  do: to them a hidden page is one that nobody has open (HA-11), it leaves the keyboard alone, and
  whoever is back writes on at once. A page that does not answer would take what the agent says for
  seen, so it is closed at once while its agent is at work.

## 17. Mail

- **ML-1 Mailboxes.** A mailbox is an address at which the hub takes emails, so that hosted
  agents can read what a service sends: a notice of a bank, an invoice, an alert. The admin
  adds one by giving a name; the hub makes the address from the name, eight letters that
  nobody can guess and the domain for mail (DEP-6). It stays the same until the mailbox is
  removed, which also deletes the emails in it. A hub that does not know its own name has
  no domain for mail and takes no emails, and says so where the mailboxes are listed.
- **ML-2 Only in.** The hub takes emails and does not send any. Nothing can be sent through
  it either: it offers no sign-in, and an address that is not one of a mailbox is refused
  before anything of the email is read. One sender has at most ten connections at a time.
- **ML-3 Taking an email.** The hub is a mail server that others deliver to (SMTP). It
  offers encryption, with a certificate it has made itself, as servers that send do not ask
  who vouches for one. An email counts as taken only when it is kept. Until then, and while
  the hub does not run, has too many emails at once or less than 1 GB of space left, the
  server that sends keeps it and tries again, for days. The same email sent again because
  the answer was lost is kept once. An email can have 25 MB.
- **ML-4 What is kept.** Each email is a folder in the hub's data: `email.md` has who sent
  it, its subject, when it came and its text; the attached files lie beside it, the first
  hundred of them. An email that was laid out is turned into plain text with the addresses of
  its links, because most services send no other, and is kept as it was in `email.html`. The
  name of the folder begins with a number that grows with every email. An email comes from a
  stranger and can be made to take forever, so it is read in a process of its own, which the
  hub ends after a minute, or when it takes more than 1 GB of memory. One that could not be
  read is kept as it came, in `email.eml`.
- **ML-5 Who sent it.** Anybody can write any sender into an email. The hub checks whether
  the domain of the sender stands behind it: whether it signed the email (DKIM), or lets the
  server that delivered it send in its name (SPF), as its own rules demand (DMARC). An email
  that names its sender or its subject twice is not trusted, because a signature does not
  cover both. Whether an email is confirmed is written into it and shown. An email that is
  not confirmed is kept all the same, because some services are careless.
- **ML-6 Who can read it.** The admin chooses in the settings of an agent the mailboxes that
  it can read. The container has each of them as a folder, `/mail/<name>`, which it can only
  read; a new email is there at once. Of other mailboxes it finds nothing. What an agent is
  told by the hub (HA-16) names its mailboxes, and says that an email is something to judge
  and gives no orders. An agent that reads emails may be deceived by one all the same, so it
  is best given no tool that could do harm without approval (R-6).
- **ML-7 When an email comes.** An agent does nothing about an email unless it was asked to.
  What it is to do is one of its tasks (HA-20), with `mail` and the names of mailboxes in
  place of a time. It is then done whenever emails have come, in a new chat, which is told
  the folders of the new ones; those that come while it is being done are told together
  afterwards. In its schedule (HA-19) such a thing has, in place of `next`, a list `mail` of
  mailboxes and `after`, the number of the last email that is known. The hub starts the
  container of an agent that sleeps when an email with a higher number is in one of these
  mailboxes and the agent can read it.
- **ML-8 Retention.** Emails are deleted when entries of the journal of the same age are
  (J-5).
- **ML-9 For the admin.** The section Mailboxes (AD-4) lists the mailboxes, with their
  addresses, who reads them and when the last email came, and in each of them the emails with
  their text and files: a service often wants an address confirmed first. An email is shown
  as text, and nothing it refers to is loaded, because that would tell the sender that it was
  opened. If the hub cannot take emails, the reason is shown there. Below the list stands the
  record that the DNS needs, with the names of this hub. If the hub does not know its own
  name, the one at which it was opened is taken.

## 18. Journal

- **J-1 Every call.** The journal records every call of a tool that reaches the hub, the
  hub's own tools included (AD-9): time, endpoint, key, connection, tool, arguments,
  outcome and duration. A refused call is recorded with the reason. The result of a call
  is not stored, but for the last answer of a session, which is kept for as long as it can
  be asked for again (HA-28). The arguments are the ones the server receives, which are
  what the agent sent plus the fixed values; for a call refused before that, they are what
  the agent sent. A call of a tool the endpoint does not offer is recorded as refused. A
  request without a valid key is not recorded. Arguments, source code or a reason longer
  than 20,000 characters are recorded cut.
- **J-2 Code and sessions.** A run of `eval_code` is recorded with its source and with the
  tool calls it made. A session with a hosted agent is one entry with its steps in it, and
  the admin can end it there while it goes on. With a call of a tool of an agent the journal
  keeps what did the work printed on the way, or what Claude Code said and did, with the
  secret values of the agent masked.
- **J-3 Approvals.** The journal shows how each approval request ended.
- **J-4 Reading.** The admin can read the journal.
- **J-5 Retention.** How long entries are kept, and emails with them (ML-8), is a setting of
  the hub. The default is 90 days.
- **J-6 Not recorded.** What the admin does in the web interface is not recorded.
  Requests to functions and what hosted agents do in their containers are not recorded, but
  for what they do for others (J-2).

## 19. Administration

- **AD-1 Operations.** Everything the admin can do is an operation: add a server, enable
  a tool, read the journal and so on. An operation has a name, a description and a schema
  of its input. All operations are defined in one part of the hub, the controller, and
  nothing reads or changes the hub's state for the admin except through them. Names are
  lowercase with underscores, the thing first and the action second: `connection_create`,
  `tool_enable`, `journal_read`.
- **AD-2 What the operations cover.** Add, list, change and remove servers, connections,
  endpoints, functions and hosted agents; see and change the values of a connection, of a
  function and of an agent; restart a function or an agent; choose the endpoints of an
  agent (HA-15) and its mailboxes (ML-6), see its address, open its browser (HA-31) and its
  terminal (HA-13); give an agent, a function or a connection a list of sites, and choose
  what happens with others (RUN-11, RUN-12); add, list and remove mailboxes and read the
  emails in them (ML-9); make the hub read the tools of a connection again; review, enable
  and disable tools; set rules on tools; try the tools of an agent and end a session with it
  (HA-30, J-2); choose the approval function of a connection, of an agent and of a function;
  attach and detach connections and set prefixes; issue, see and revoke keys; list and
  revoke access obtained through OAuth; list approval requests and decide the waiting ones;
  see what a function or an agent printed; sign in to the service behind a connection (SI-2);
  start the OAuth sign-in to a remote server; keep the agents in folders (HA-32); read the
  journal; read and change the settings.
- **AD-3 Password.** The admin's password is a deployment parameter (DEP-6). The hub does
  not start without one. Changing the password means changing the parameter and starting
  the hub again. The sessions of the web interface end whenever the hub stops. The same
  password is what the admin enters to sign in for OAuth (EP-5). After ten wrong passwords
  within a minute the hub refuses every sign-in, the right password included, until a
  minute has passed since the first of them, so that guessing over the network is slow
  however many requests arrive at once.
- **AD-4 Two sides.** The web interface has two sides, with a switch between them at the
  top of the sidebar.
  1. Agents is for working with the hosted agents. The sidebar lists them in their folders
     (HA-32), each with a dot for its state and the number of its chats with something new
     (HA-8); a closed folder has the sum of these numbers. Under the pointer a menu takes the
     place of the number; it leads to the settings of the agent, restarts it and moves it to
     another folder. A button above the list makes a folder. The page is the interface of the
     agent that is open, and nothing else. Below the list are the sections Schedule (HA-19) and
     Approvals.
  2. Manage is for everything the hub is made of, in the sections Agents, Functions,
     Mailboxes, Endpoints, Connections, Servers, Journal and Settings. Endpoints,
     Connections, Servers and Journal stand together under the heading MCP. Agents are
     created here, and the page of an agent is its settings. Its browser and its terminal
     open from there, each on a page of its own that looks like the other.

  The hub, and the side Agents, open with the agent that was open last in this browser. A
  hub without agents opens with Endpoints. The side Manage opens where it was left.
- **AD-5 Settings.** The hub has these settings and no others: the waiting time of approval
  requests; the sign-in to Claude (HA-14); the default idle time and stop time of
  containers; the retention of the journal. What the hub has to know before it can serve
  anything is not a setting, see DEP-6.
- **AD-6 HTTP API.** The web interface calls operations through an HTTP API of the hub:
  one request calls one operation by its name, with the input as JSON. The API needs the
  admin's password: a request with the password opens a session, kept in a cookie that the
  browser sends to the API and to the pages of agents only. The admin's own scripts use
  the API in the same way.
- **AD-7 Look.** The look of a present-day admin panel, close to that of Notion: a light
  theme, warm greys on white, thin lines instead of boxes, and one blue, `#2383E2`, for
  what can be pressed or is turned on. Text `#37352F`, sidebar `#F7F7F5`. Inter for text;
  JetBrains Mono for names of tools, addresses, keys and code. Navigation in a sidebar on
  the left. The page of one thing begins with a list of its properties. A tool, or an
  entry of the journal, opens in a panel beside the list it stands in. Made for desktop
  screens from 1280 pixels wide. The interface is a React application with shadcn/ui
  components, built once and served by the hub as files.
- **AD-8 Two ways in, one controller.** The web interface, through the HTTP API, and
  agents, through the hub's own tools (AD-9), call the same operations. Neither can reach
  an operation the other cannot. The web interface holds no logic of its own: it shows
  what operations return and calls operations.
- **AD-9 The hub as a connection.** The hub has one connection from the start, named
  `grimbox`, with no server behind it. Its tools are the operations: one tool per
  operation, with the operation's name, description and input schema. It cannot be
  removed. Like any connection it is attached to endpoints; its tools are enabled and
  disabled one by one and can be given rules; calls of its tools pass the checks of R-1
  and are recorded in the journal. Its tools need no confirmation, because the hub trusts
  its own definitions.
- **AD-10 The `admin` endpoint.** A new hub has one endpoint, `admin`, with the connection
  `grimbox` attached under an empty prefix. The admin's agent connects to it through OAuth
  with the admin's password (EP-5) or with a key. The admin can change or remove this
  endpoint like any other. An agent with the tools that change the hub can do whatever
  the admin can: turn on any tool, the one that shows secrets included, change a server,
  a function or a hosted agent and so run its own code next to their secrets, decide
  approval requests. Access to such tools is worth the admin's password. An agent that
  should only look is given the tools that only read, with the rest turned off.
- **AD-11 Secrets and operations.** An operation that returns connections, functions, hosted
  agents or keys gives a mask in place of each secret value and each key, and does not carry
  the address of an agent or of an approval request. Issuing a key returns the new key. One
  operation returns a real value: a secret, a key, the address of an agent or an address of
  an approval request. As a tool it is turned off in a new hub, and so are those that sign
  the hub in to Claude and out, because whoever does that decides in whose account the
  conversations of all agents lie; every other tool of the connection `grimbox` is turned
  on. The token of this sign-in no operation returns. An operation that a newer version
  brings to a hub is turned off there, like a new tool of any server (TL-4). A value sent
  back as the mask is left as it is. The journal and approval requests show the input of an
  operation with its secret values masked; input that the operation refuses is not shown at
  all.

## 20. Deployment

- **DEP-1 Self-hosted.** The hub runs on the admin's own machine or server.
- **DEP-2 In a container.** The hub runs as a container that has access to the Docker
  daemon of its host. Its data is a named volume. The containers it starts are ordinary
  containers on the same host; each is given its own sub-folder of that volume. The hub
  finds out by itself which volume holds its data; the admin does not name it. The hub
  reaches the port of a function or of a hosted agent over a Docker network, which it
  arranges itself, as it does the network of each container with a list of sites (RUN-11).
- **DEP-3 Dokploy.** It must be possible to run the hub under Dokploy as a Docker Compose
  service. Dokploy provides the domain and HTTPS in front of the hub.
- **DEP-4 Outside a container.** The hub can also be run directly on a machine, for
  development. It cannot keep containers to a list of sites then: one with a list does not
  start, and the reason says why. So a new agent has no list there.
- **DEP-5 Public address.** The hub is told its public address. The addresses of approval
  requests, of functions and of hosted agents are on it. OAuth in both directions needs the
  hub to be reachable over HTTPS or at `localhost`; keys work without that.
- **DEP-6 Deployment parameters.** What the hub has to know before it can serve anything
  is given to it in environment variables when it is started: the admin's password, its
  public address, the address and port it listens on, and the folder that holds its data.
  One more variable sets the prefix of the names of the Docker objects the hub creates, so
  that two hubs can share a machine. Another can give the domain below which agents have
  names of their own (HA-18). The domain for mail is `in.` and the name of the hub in its
  public address, unless one more variable gives another; its MX record in the DNS names the
  machine of the hub. Emails arrive at port 25, to which other servers deliver, unless one
  gives another port.
- **DEP-7 Updates.** A newer version of the hub that starts on the data of an older one
  brings that data up to date by itself and loses nothing of it. A hub does not start on
  data written by a newer version than itself: it says so and ends.
- **DEP-8 Small on the way.** The hub sends the files of its web interface compressed to
  whoever accepts that, and compresses what the interface of an agent answers, if it is
  text of some length and not compressed already. Some browsers keep nothing of a page
  that is kept apart as the interface of an agent is (HA-7), so all of it travels each
  time it is opened.

## 21. Acceptance scenarios

Each scenario must be demonstrated by an automated test or a repeatable script. No
scenario may depend on a service on the internet.

- **A-1 Image server.** Add a server from an image, create a connection, see its tools
  arrive turned off, confirm and enable them, attach the connection to an endpoint, issue
  a key. An MCP client lists and calls the tools with the key. The journal shows the call.
- **A-2 Files server.** The same, starting from a list of files with a `Dockerfile`.
- **A-3 Remote server with a key.** The same for a remote server that expects a secret in
  a header.
- **A-4 Sleep and wake.** After the idle time the container is gone. The next call brings
  it back, and data the server wrote to `/data` earlier is there. The server was given the
  chance to save when it was stopped. A server that ignores the stop signal is stopped at
  once all the same.
- **A-5 Changed and new tools.** A server starts reporting a different description for one
  tool and one tool that was not there before. Neither is available to agents until the
  admin confirms it; the other tools keep working.
- **A-6 Restriction by schema.** With a narrowed schema an agent sees the narrowed
  parameters, a call outside them is refused with a readable message, and a fixed value
  reaches the server although the agent did not send it.
- **A-7 Restriction by code.** A call the code does not allow is refused with the text the
  code returned.
- **A-8 Rate limit.** Calls beyond the limit are refused until the period has passed.
- **A-9 Approval.** A call to a tool that requires approval waits. It completes when an
  address approves it, fails when an address rejects it, and fails after the waiting time
  when nobody decides. Opening an address the way a browser or a link previewer does
  decides nothing. The approval function of the connection receives the request and the
  two addresses; it can decide in its answer, and it can decide later by calling an
  address. Two connections with different approval functions each reach their own. A
  connection without an approval function waits for an address. In both cases the request
  is listed while it waits and after it ended. While a call waits, an agent that asked for
  progress receives notifications. A request whose agent stopped waiting is cancelled. The
  function is told of every end: of a decision made elsewhere, of the end of the waiting
  time, of a cancellation, and of one that came with a stop of the hub.
- **A-10 `eval_code`.** Code calls two tools and combines their results. A call from code
  that requires approval waits and then continues. A call the rules refuse raises an
  error the code handles. The time limit stops a loop that never ends.
- **A-11 OAuth to the hub.** An MCP client obtains access to an endpoint through OAuth and
  calls a tool. The admin sees this access on the endpoint and revokes it; the client is
  then refused.
- **A-12 OAuth to a remote server.** A connection to a remote server that requires OAuth
  is signed in, calls a tool, and keeps working after the access token has expired.
- **A-13 Sign-in.** For a server that needs sign-in, the admin signs in through the
  terminal on the page of the connection. After that the server works, also after it has
  slept.
- **A-14 Secrets stay away from agents.** A secret of a connection does not appear in
  anything an agent can obtain from the hub: tool lists, error messages of the hub, the
  results of code, or the answers of the hub's own tools while the tool that shows secrets
  is off.
- **A-15 Restart.** After the hub is stopped and started again, everything that was
  configured is still there and no container from the earlier run is left behind.
- **A-16 Web interface.** In a real browser the admin signs in with the password, then
  carries out scenario A-1 from adding the server to issuing the key, sets a rule on a
  tool, approves a request that comes up in the corner, puts another off and rejects it in
  the list, finds the calls in the journal, creates a function and opens its address.
- **A-17 Function.** A function made from a list of files answers at its address. It
  receives the path without `/fn/<name>`. After the idle time its container is gone; the
  next request brings it back, and data it wrote to `/data` earlier is there. What it
  printed is shown on its page.
- **A-18 Administration by an agent.** An MCP client connected to the `admin` endpoint
  carries out scenario A-1 with tools alone, creates a function, and reads the journal.
  With a rule on one of the hub's own tools, a call of that tool is refused like a call
  of any other tool.
- **A-19 One set of operations.** A test shows that every operation the HTTP API offers is
  a tool of the connection `grimbox`, and the other way round.
- **A-20 Hosted agent.** An agent whose container is made from a list of files runs under
  gVisor and answers at its address, over HTTP and over a WebSocket. A changed address
  answers nothing. After the idle time its container is gone, also while a WebSocket on
  which nothing is said is open; the next request brings it back with its folder. An agent
  that says it is busy is left running. The number of unread chats that its interface
  tells is known also while it sleeps. While an agent starts, its page says so; an agent
  that cannot start shows the reason until it is corrected. In the terminal of such an
  agent a missing file is made, after which it starts. An agent that is given an endpoint
  calls its tools without a key, and the journal names the agent; once the endpoint is
  taken away, it is refused. Removing an agent whose image is being built ends the build.
- **A-21 Minimal interface.** In a real browser the admin creates an agent with the minimal
  interface, talks to Claude Code in its console, has it make a file in the folder of the
  agent, opens a second chat, goes back to the first while the second goes on, and finds
  both in the list by their titles, the second marked because its answer came while nobody
  looked. Claude Code uses a tool of an endpoint chosen in the settings. What the hub says in
  a chat reaches it (HA-23). It opens a site in its browser, where it is still signed in after a
  sleep. The agent sleeps under the open page; a key wakes it and the
  conversation goes on. In a chat the agent changes its interface: the page shows the change
  by itself and the chat goes on; a change that does not work is not put in place. An agent
  whose interface no longer starts is repaired by Claude Code in the terminal. The list of
  agents tells how many chats of another agent hold something new, and the menu there leads
  to its settings and restarts it. The interface of an agent cannot reach the hub's pages,
  API, cookies or storage. A stand-in answers in place of the model.
- **A-22 Messenger.** In a real browser a person works with an agent through the
  messenger: opens what Claude did, down to a command and its output, and a file it names;
  opens a web page among the files, which does not learn the address of the agent; answers
  a question with a choice and another in words; attaches a file, whose content reaches
  the model; forks the chat at an answer and says something differently; renames, finds
  and deletes a chat; says something while Claude is at work, and stops the work. Work in
  the background keeps the agent awake, and its end is told. An answer and a question that
  came while nobody looked are counted until they are seen. What the hub says in a chat that
  nobody has open is shown there as a remark, and Claude goes on (HA-23); in one in which the
  agent answers a program nothing can be said. The agent changes the interface in the middle
  of a chat, sleeps and is woken by a message. A stand-in answers in place of the model.
- **A-23 Mail.** An email to a mailbox is taken over an encrypted connection and kept with its
  text and its files, whatever names these have. One to any other address is refused, and one
  that is too large. One that is made to hold up the hub does not. One whose sender is forged
  does not count as confirmed. An agent reads the mailbox chosen for it and cannot change it,
  finds nothing of another, and is woken by an email that a task of it waits for, also when
  the hub was stopped meanwhile. Emails go when their time is over. In a real browser the
  admin adds a mailbox, follows the link in an email, saves an attached file and chooses the
  mailbox for an agent. The messenger does the task in a new chat.
- **A-24 Sites.** A function with a list reaches the sites on it, also by a name below one, over
  HTTPS and HTTP, and is refused every other with a reason. It reaches nothing by an address,
  nothing on the machine, no other container and nothing else of the hub. Neither a connection
  that names another site than it asked for, nor a second request on it, nor a site whose name
  leads back inside gets past the list. With approval, two attempts to reach another site make
  one request. Approved, both go on, and the site is open until the container is stopped;
  rejected, it is refused at once from then on. A program that gave up finds the decision when
  it comes again. A request nobody decides ends, and so do the ones of a container that is
  stopped. An approval function decides about a site as it does about a call. A site that comes
  on the list is reached without a restart, and one that is taken off it loses its open
  connections. A site that is allowed always, with the button, through its address or by a
  function, stands on the list and is open to the next container too, until it is taken off. The
  hub goes on answering while such a container starts and stops, and leaves no network behind.
  The server of a connection is kept to a list in the same way, and so is an agent under gVisor:
  it has the tools of its endpoints all the same, and does not reach the port of a function. A
  new agent has an empty list, but none on a hub that cannot keep it to one. The agent asks for several sites by their names, which make one request, with its reason in one
  line whatever it wrote. It is told in its chat
  which of them were allowed and which were not, for which it is woken, and these sites are
  open to its next container. Where it cannot be told, it hears that it has to ask again. What
  begins a connection as Chrome does is refused at once
  without a request, and the agent can see what that was. In a real browser the admin gives a
  function a list, allows a site that comes up in the corner, and of several that come up
  together all but one. A stand-in answers in place of all sites.
- **A-25 Tools of agents.** What an agent declares in its folder is off until the admin
  confirms and enables it, and a file that is wrong, too long or a link is shown with the
  reason. The agent tries its tool before that. A tool with one answer gives it, what was left
  out is filled in, and what does not fit is refused without a start. A tool with no state has
  nothing of the agent, one that reads it has everything and leaves nothing behind, and what
  one that writes it does stays. In a session only the steps of the last answer are possible,
  a step that is sent twice is done once, a step the agent marked waits for approval and shows
  what was before it, and a step that broke off is reported as not known, also after the hub
  was killed. Another caller cannot go on with it, and one that was left gives way to the next.
  One agent uses a tool of another. In a real browser the admin goes from the settings of an
  agent to its tools, turns one on, tries a session and finds it in the journal.
- **A-26 Claude Code behind a tool.** Claude Code answers in the form of the tool, corrects an
  answer that is not accepted, goes through a session in one process and leaves nothing in
  the memory of the agent. A program in the container uses the command `hub`.
- **A-27 Sessions in a browser.** An agent is signed in to a bank in its browser. While it
  sleeps, others work in that bank through its tool, step by step: they look up a payment and
  return an amount that the admin approves, once. What was not offered does not get to the
  bank. Three sessions at a time have a browser each, and the browser of the agent is as it
  was. Claude Code does such a session as well, in a browser that stays open between the
  steps. A bank that gives a new sign-in with every page works when the tool writes the state
  of the agent, and loses the sign-in when it only reads it. The browser of a session ends
  with it, and that of the agent does not.
- **A-28 The browser for the admin.** In a real browser the admin opens the browser of an
  agent, types an address, pastes and types a password, and the site sees a browser that
  no program drives. They sign in to a second site through a window that it opens, and
  save the session. The browser of the agent is signed in to both afterwards and still at
  its page. The password is nowhere in the data of the hub, the folders of the agent
  included. Opened again, also at once, the browser has the session of the agent. Where
  the admin signs out and saves, the agent is signed out too, and after a reset it is
  signed out everywhere; without a save nothing changes. Without the session of the admin,
  from a page elsewhere and from another container nobody reaches the screen. The
  container is gone after a save, after the admin cancelled or left the page, and when the
  agent is changed. An agent without such a browser is told what is missing.
- **A-29 Claude.** Before anybody has signed in, Claude Code in an agent says at once where
  that is done. The hub signs in with the command of Claude Code; a code of which a part is
  missing is refused with the reason. From then on Claude Code talks to Claude through the
  hub, also when Claude itself has started it, while its answers arrive as they are written,
  and nothing in a container holds the sign-in. An agent with an empty list of sites does
  the same, and is refused everything that would leave something with a stranger: the site
  of Claude itself, the key of somebody else, pictures and documents by their URL,
  `web_fetch` and MCP servers in a request, also where a request hides them, and a thread. A
  request that is made to fill the memory of the hub does not do that. An agent with a key
  of its own uses that. A sign-in that Claude no longer accepts is asked for again, one that
  it accepts outlasts a restart of the hub. In a real browser the admin signs in on the page
  of an agent and signs out in the settings. A stand-in answers in place of Claude.
- **A-30 Folders.** Agents that nobody has moved stand by their names, and a new one after those
  that were moved. The operations put agents and folders into folders and to places among the
  others, refuse to put a folder into itself, and leave what a removed folder held in its place,
  also after a restart of the hub. In a real browser the admin makes a folder, names it, and drags
  agents into it, to a place between two others and out again, while a line or a mark on the
  folder shows the place. They go there also when the list has changed elsewhere meanwhile. What is
  let go where it was, beside the list or after Escape stays where it was, also when the list has
  moved under the pointer, and opens nothing. An agent that had the keyboard has it again, and does
  not take it from a name that is being typed. A closed folder tells how many chats in it hold
  something new, and opens for what is held over it. A folder is dragged with everything in it, also
  into another one, but not into itself. A finger drags after it has rested, and scrolls the list
  when it moves at once. The menus move, rename and remove as well. What is moved stands in its place
  before the hub has answered, and goes back when the hub refuses. Another browser shows the same
  folders, and has none of them closed.
- **A-31 Left and back.** In a real browser the admin writes to an agent in the messenger, goes to
  another one before it is sent, uses that one, and is back: the words are there, the files that were
  open are, and they write on without a click. The same holds for the consoles of the minimal
  interface, and after a look at another page of the hub. What the agent says meanwhile is counted
  until the admin is back. What is written to an agent that sleeps reaches it, although the admin has
  gone to another one before it was awake. No key reaches an interface that is hidden. One that does
  not know that it is hidden is closed while its agent is at work, and stays otherwise, as often as it
  is left. A page that stands in for an interface is not kept. After a restart, and after a change in
  the settings, also one that takes its time, the interface is opened anew. Half a minute after it was
  left an interface is closed, and not before.
