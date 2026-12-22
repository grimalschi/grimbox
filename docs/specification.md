# grimbox — specification

This document says what grimbox is and what it must do. Each requirement has an identifier
(for example `SRV-2`) so that code, tests and questions can refer to it.

## 1. Purpose

grimbox is a self-hosted hub for AI agents. It is a gateway between agents and MCP
servers, and it hosts functions: small HTTP services of the admin's own.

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
- **Containers run only when they are needed.** A server or a function sleeps until it is
  used.
- **Whatever the admin can do, an agent can be allowed to do.** The web interface has no
  abilities of its own.

### Who the hub protects against

- **Agents.** An agent may be mistaken or manipulated by text it reads. It must not obtain
  secrets, reach tools it was not given, or act outside the rules.
- **The servers the hub runs.** A server is someone else's code. It must not change what
  agents see without the admin noticing.
- **Strangers on the network.** Nobody uses an endpoint or administers the hub without
  the key or password for it. The address of a function is the exception: it is public,
  and the function decides itself whom it answers.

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
| Connection | A server plus everything that belongs to one use of it: the values of its fields, its secrets, its own data, the tools that are enabled and the rules on those tools. |
| Tool | An MCP tool reported by the server of a connection. |
| Endpoint | An MCP server published by the hub at its own address. It offers the tools of the connections attached to it. |
| Key | What an agent presents to use one endpoint. |
| Function | An HTTP service of the admin's own that the hub runs in a container and publishes at an address. |
| Container | What the hub runs the server of a connection or a function in. |
| Approval | A decision about one tool call, made before the call is carried out. |
| Journal | The record of what agents did. |
| Code | Python source run inside the sandbox. There are two uses of code, see section 11. |
| Operation | One thing the admin can do: add a server, enable a tool, read the journal and so on. |

## 3. Scope

grimbox consists of:

- servers of all three kinds, connections, discovery and review of tools;
- rules on tools: restriction of input by schema and by code, rate limit, approval;
- endpoints with keys and with OAuth;
- functions;
- approvals, decided through addresses and through a function chosen for the connection;
- the `eval_code` tool;
- OAuth towards remote servers;
- sign-in through a terminal;
- containers that sleep and wake up, with data that survives;
- the journal;
- administration as a set of operations, used by a web interface and offered to agents as
  tools.

## 4. Constraints

- **C-1 Stack.** TypeScript. The same code runs under Node.js and under Bun. SQLite for
  stored state.
- **C-2 Containers.** Servers and functions run in Docker containers. The hub starts and
  stops them itself, so it needs access to the Docker daemon of the machine it runs on.
- **C-3 Sandbox.** All code (section 11) runs in Monty, the Python sandbox by Pydantic
  (<https://github.com/pydantic/monty>, npm package `@pydantic/monty`). No other engine is
  used for code.
- **C-4 Protocol.** MCP. Endpoints speak Streamable HTTP. A server in a container speaks
  MCP over its standard input and output. A remote server is reached over Streamable HTTP.
- **C-5 One hub, one admin.** A single instance; no clustering.
- **C-6 One controller.** Administration is a set of operations, each defined once
  (section 17). The web interface, which the hub serves itself, and the hub's own tools
  are two ways to call them.
- **C-7 Only tools.** Of the MCP features the hub passes tools through. Resources and
  prompts of servers are not offered to agents.
- **C-8 One container layer.** Building or pulling images, starting and stopping
  containers, their limits, their data folders and the cleaning up are done by one part of
  the hub that knows nothing about MCP or about HTTP. Servers and functions both use it
  (section 12).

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
  One backup of the hub's volume covers them all.
- **CON-8 Several connections per server.** Any number of connections may use the same
  server. Each has its own values, data, tools and rules, and its own container when it
  runs.
- **CON-9 Removal.** Removing a connection stops its server and deletes its data.
- **CON-10 Reading the tools again.** The admin can at any time make the hub start the
  server of a connection and read its tools. This is also how the admin tries again after
  a failure (CON-3).
- **CON-11 Approval function.** A connection can name one function that receives the
  approval requests for its tools (section 10). It is one function for all tools of the
  connection. Different connections can name different functions.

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
  none is refused. An access token lasts one hour and is renewed with a refresh token.
  The admin can list the access obtained this way next to the keys of the endpoint, with
  the name of the application, when it was granted and when it was last used, and can
  revoke it; a revoked application is refused at once. The page on which the admin signs
  in names the application and says where the access will be handed. That is an HTTPS
  address, an address on the same machine, or the address of an application, which has a
  scheme of its own; nothing else is accepted. Any application can register itself with
  the hub, as that specification asks. The hub keeps the applications that obtained
  access and the latest thousand of the others.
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
  server will receive, which are what the agent sent plus the fixed values. The hub does
  not know and does not show what the server will do inside.
- **AP-2 Request and two addresses.** A call to a tool that requires approval creates an
  approval request. The request has two addresses on the hub's public address: one
  approves it and one rejects it. An address cannot be guessed. Whoever has it can decide.
- **AP-3 Using an address.** A `POST` request to an address decides at once; this is what
  a program sends. A `GET` request shows the request and a button, and the decision is
  made when the button is pressed; this is what a browser sends when a person opens the
  address. A program that only previews links sends `GET`, so it decides nothing.
- **AP-4 Approval function.** When a request is created for a tool of a connection that
  names an approval function (CON-11), the hub sends the request with its two addresses
  to that function (FN-11). The function can decide in its answer, decide later by
  calling an address, pass the addresses to a person or to another program, or do
  anything else. Whatever it needs to know, such as the token of a bot, is in its own
  values (FN-6). If the function fails, the request keeps waiting, and the failure is
  shown with the request.
- **AP-5 The call waits.** The call does not return until the request is decided. If it is
  approved, the call is passed to the server and its result is returned. If it is rejected
  or nobody decides in time, the agent receives an error. While a call waits, the hub
  sends the agent a progress notification every 15 seconds, if the agent asked for
  progress; this keeps waiting those agents that count time since the last sign of life.
- **AP-6 Waiting time.** How long a request waits is a setting of the hub. The default is
  15 minutes.
- **AP-7 An agent that stops waiting.** When the agent is no longer waiting for the call,
  the request is cancelled and the call is not made.
- **AP-8 Every request is listed.** The admin sees every approval request, whether or not
  its connection names an approval function: the waiting ones, each with a way to decide
  it, and the latest hundred of the ended ones with how each ended. Deciding there does
  the same as a `POST` to the address. An address decides, so the hub shows the two
  addresses of a waiting request the way it shows secrets (AD-11). Ended requests are
  kept as long as the journal (J-5).
- **AP-9 No record of who decided.** The hub records how a request ended: approved,
  rejected, timed out or cancelled. It does not record who or what decided.
- **AP-10 Restart.** Requests that are waiting when the hub stops are cancelled.
- **AP-11 With and without a function.** The function is an addition, not another path.
  Without one, a request waits until the admin, or an agent the admin allowed, decides it
  (AP-8). With one, the hub does the same and also sends the request to the function.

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

This section applies to the container of a connection and to the container of a function
alike. A container is *used* by a tool call, for a connection, or by an HTTP request, for
a function.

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
- **RUN-4 What survives.** Only the data folder survives a stop. Saving everything that
  matters into it is the job of the server or the function.
- **RUN-5 One container each.** A connection or a function never has more than one
  container at a time. A new start waits until the previous stop has finished.
- **RUN-6 Missing image.** If the image is gone when the container has to start, the hub
  pulls or builds it again.
- **RUN-7 Start and stop of the hub.** When the hub starts it removes containers left over
  from an earlier run. When the hub stops it stops the containers it started.
- **RUN-8 Not the hub's neighbours.** The hub never stops or removes a container it did
  not start, and never removes an image it did not build. When such a container holds a
  name the hub needs, the start fails with the reason.
- **RUN-9 Limits of a container.** A container is limited to 1 processor and 2 GB of
  memory.
- **RUN-10 Waiting for an answer.** The hub waits for the answer to a call or a request
  for at most one hour. The caller can stop waiting earlier, which cancels it.

## 13. Sign-in

- **SI-1 Why.** Some servers need a person to sign in once before they can work: scan a QR
  code, type a code from a message.
- **SI-2 A terminal into the container.** The hub runs the sign-in command named by the
  server in the container of the connection, with the connection's values and data. What
  the command prints the admin sees, and what the admin types the command receives. The
  hub does not know the steps of any particular sign-in. The terminal works through
  operations (section 17): one starts the sign-in, one returns what the command has
  printed since it was last asked and waits when there is nothing new, one passes on what
  was typed, one tells the command the size of the terminal, one ends it. The web
  interface shows them as a terminal on the page of the connection; an agent can use the
  same operations as tools. Whoever uses them has a terminal inside the container, and
  with it the secrets of the connection.
- **SI-3 Instead of the server.** During sign-in the container of the connection runs the
  sign-in command instead of the server: the command is the whole command line and
  replaces the image's entry point. The server is stopped first, and calls that arrive
  meanwhile wait. Ending the sign-in stops the command. A sign-in that nobody has read
  from or typed into for ten minutes is ended by the hub.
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
- **FN-11 Approval requests.** A function that a connection names as its approval
  function receives each approval request as a `POST` to its root in the CloudEvents
  format, binary mode: the headers `ce-specversion: 1.0`,
  `ce-type: grimbox.approval.requested`, `ce-source` with the hub's public address and
  `ce-id` with the identifier of the request, and a JSON body with `id`, `endpoint`,
  `key`, `connection`, `tool`, `arguments`, `approve_url`, `reject_url` and `expires_at`.
  If the function answers with the JSON body `{"decision": "approve"}` or
  `{"decision": "reject"}`, that decides the request. Any other answer leaves the request
  waiting; the function, or whoever it passed the addresses to, decides later by calling
  an address. The function may keep the request open for as long as the approval request
  waits. The hub sends the request to the container directly, not through the function's
  public address, and refuses a request to that address which carries this `ce-type`: a
  function can trust that an approval request comes from the hub.
- **FN-12 Removal.** Removing a function stops its container and deletes its data. A
  function that a connection names as its approval function cannot be removed.
- **FN-13 Output.** The hub keeps the last 200 lines the container of a function printed
  and shows them on the page of the function, so that the admin can see why a function
  misbehaves. A secret value of the function that appears in a line is replaced by a
  mask.

## 16. Journal

- **J-1 Every call.** The journal records every call of a tool that reaches the hub, the
  hub's own tools included (AD-9): time, endpoint, key, connection, tool, arguments,
  outcome and duration. A refused call is recorded with the reason. The result of a call
  is not stored. The arguments are the ones the server receives, which are what the agent
  sent plus the fixed values; for a call refused before that, they are what the agent
  sent. A call of a tool the endpoint does not offer is recorded as refused. A request
  without a valid key is not recorded. Arguments, source code or a reason longer than
  20,000 characters are recorded cut.
- **J-2 Code.** A run of `eval_code` is recorded with its source and with the tool calls
  it made.
- **J-3 Approvals.** The journal shows how each approval request ended.
- **J-4 Reading.** The admin can read the journal.
- **J-5 Retention.** How long entries are kept is a setting of the hub. The default is
  90 days.
- **J-6 Not recorded.** What the admin does in the web interface is not recorded.
  Requests to functions are not recorded.

## 17. Administration

- **AD-1 Operations.** Everything the admin can do is an operation: add a server, enable
  a tool, read the journal and so on. An operation has a name, a description and a schema
  of its input. All operations are defined in one part of the hub, the controller, and
  nothing reads or changes the hub's state for the admin except through them. Names are
  lowercase with underscores, the thing first and the action second: `connection_create`,
  `tool_enable`, `journal_read`.
- **AD-2 What the operations cover.** Add, list, change and remove servers, connections,
  endpoints and functions; see and change the values of a connection and of a function;
  make the hub read the tools of a connection again; review, enable and disable tools; set
  rules on tools; choose the approval function of a connection; attach and detach
  connections and set prefixes; issue, see and revoke keys; list and revoke access
  obtained through OAuth; list approval requests and decide the waiting ones; see what a
  function printed; sign in to the service behind a connection (SI-2); start the OAuth
  sign-in to a remote server; read the journal; read and change the settings.
- **AD-3 Password.** The admin's password is a deployment parameter (DEP-6). The hub does
  not start without one. Changing the password means changing the parameter and starting
  the hub again. The sessions of the web interface end whenever the hub stops. The same
  password is what the admin enters to sign in for OAuth (EP-5). After ten wrong passwords
  within a minute the hub refuses every sign-in, the right password included, until a
  minute has passed since the first of them, so that guessing over the network is slow
  however many requests arrive at once.
- **AD-4 Sections.** The web interface has these sections: Endpoints, Connections,
  Servers, Functions, Approvals, Journal, Settings. The first three stand together under
  the heading MCP.
- **AD-5 Settings.** The hub has these settings and no others: the waiting time of
  approval requests; the default idle time and stop time of containers; the retention of
  the journal. What the hub has to know before it can serve anything is not a setting,
  see DEP-6.
- **AD-6 HTTP API.** The web interface calls operations through an HTTP API of the hub:
  one request calls one operation by its name, with the input as JSON. The API needs the
  admin's password: a request with the password opens a session, kept in a cookie that
  the browser sends to the API only. The admin's own scripts use the API in the same way.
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
  the admin can: turn on any tool, the one that shows secrets included, change a server
  or a function and so run its own code next to their secrets, decide approval requests.
  Access to such tools is worth the admin's password. An agent that should only look is
  given the tools that only read, with the rest turned off.
- **AD-11 Secrets and operations.** An operation that returns connections, functions or
  keys gives a mask in place of each secret value and each key, and the list of approval
  requests does not carry their addresses. Issuing a key returns the new key. One
  operation returns a real value: a secret, a key or an address of an approval request.
  As a tool it is turned off in a new hub; every other tool of the connection `grimbox`
  is turned on. A value sent back as the mask is left as it is. The journal and approval
  requests show the input of an operation with its secret values masked; input that the
  operation refuses is not shown at all.

## 18. Deployment

- **DEP-1 Self-hosted.** The hub runs on the admin's own machine or server.
- **DEP-2 In a container.** The hub runs as a container that has access to the Docker
  daemon of its host. Its data is a named volume. The containers it starts are ordinary
  containers on the same host; each is given its own sub-folder of that volume. The hub
  finds out by itself which volume holds its data; the admin does not name it. The hub
  reaches the port of a function's container over a Docker network, which it arranges
  itself.
- **DEP-3 Dokploy.** It must be possible to run the hub under Dokploy as a Docker Compose
  service. Dokploy provides the domain and HTTPS in front of the hub.
- **DEP-4 Outside a container.** The hub can also be run directly on a machine, for
  development.
- **DEP-5 Public address.** The hub is told its public address. The addresses of approval
  requests and of functions are on it. OAuth in both directions needs the hub to be
  reachable over HTTPS or at `localhost`; keys work without that.
- **DEP-6 Deployment parameters.** What the hub has to know before it can serve anything
  is given to it in environment variables when it is started: the admin's password, its
  public address, the address and port it listens on, and the folder that holds its data.
  One more variable sets the prefix of the names of the Docker objects the hub creates, so
  that two hubs can share a machine.
- **DEP-7 Updates.** A newer version of the hub that starts on the data of an older one
  brings that data up to date by itself and loses nothing of it. A hub does not start on
  data written by a newer version than itself: it says so and ends.

## 19. Acceptance scenarios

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
  progress receives notifications. A request whose agent stopped
  waiting is cancelled.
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
  tool, sees a waiting approval request and decides it, finds the call in the journal,
  creates a function and opens its address.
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
