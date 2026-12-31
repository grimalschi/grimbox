# grimbox — specification

This document says what grimbox is and what it must do. Each requirement has an identifier (for
example `SL-2`) so that code, tests and questions can refer to it.

## 1. Purpose

grimbox is a self-hosted hub for AI agents. It hosts boxes. A box is a folder with everything that
belongs to one piece of work, and a container in which Claude Code works in this folder. One box
keeps the books, another looks things up in the database of payments, a third works in a bank.

A box can have MCP servers of its own. What others may use of them it shows in slots: these tools
and no others, this one only with approval. The admin connects other boxes to a slot and enters the
address and the password that it needs. The hub carries every call from one box to the other: it
keeps to what the slot allows, gives the password to the server and to nobody else, asks the admin
where the slot wants that, and records what was done.

People work with Claude in a box through the web interface of the hub. Claude itself, and everything
that it starts, runs in the container of the box.

Principles:

- **One admin.** There are no users and no roles.
- **Everything is a box.** Whatever works in the hub is a box, and boxes are connected to each other
  and to nothing in between.
- **A box says what is allowed.** What others may use of it, and with which restrictions, it says
  itself, in one file. The admin decides who is connected and enters the values that a connection
  needs.
- **Passwords are never where Claude is.** Claude knows that a password is needed and never what it
  is.
- **One way for each thing.** What a box offers is said in its file. What it wants from the hub it
  asks with one command. What other boxes do for it are tools. There is no second way to do any of
  these.
- **Everything done for others is recorded.**
- **Containers run only when they are needed.** A box sleeps until somebody comes to it.
- **Whatever the admin can do, a box can be allowed to do.** The web interface has no abilities of
  its own.

### Who the hub protects against

- **Claude in a box.** It may be mistaken, or manipulated by text it reads. It must not obtain the
  values of a connection, use a slot to which its box is not connected, or do more there than the
  slot allows.
- **The programs in a box**, whether Claude wrote them or somebody else did. gVisor stands between
  them and the machine. They reach the sites that the admin has allowed (section 18), and a server
  also the addresses among its values (CN-4).
- **Strangers on the network.** Nobody administers the hub or reaches a box without the password.
  Who has the address of a webhook can call it, and who has the address of a mailbox can write to
  it, and nothing else.

The hub does **not** protect against its admin, against other users of the admin's machine, or
against someone who holds a copy of the hub's data. The admin owns every secret and the machine
itself. Do not add a mechanism whose only effect is to hide something from the admin or to make the
admin's own work harder.

Two things the hub cannot know, and says so where it matters:

- What a program really does. A slot says “only reads”; whether this is so depends on the program
  and, in the end, on what the user of the database may do. So a connection is best given no more
  rights than its slot needs.
- What a site does with what it is given. A site that is allowed is open as a whole.

## 2. Terms

| Term | Meaning |
| --- | --- |
| Hub | The grimbox process. |
| Box | A folder with everything that belongs to one piece of work, and a container in which Claude Code works in it. |
| Claude | Claude Code, working in a box. |
| Slot | What a box shows others of one of its MCP servers, or of Claude itself: which tools, and with which restrictions. |
| Connection | A box that uses a slot of another, with the values that the server behind the slot needs. |
| Tool | One thing that an MCP server can do, as MCP describes it. |
| Session | A tool that works step by step: each answer says what can be done next. |
| Webhook | An address at which a service outside reaches a box. |
| Page | A small site inside a box, for the admin. |
| Task | What a box does at a certain time, or when an email has come. |
| Chat | A conversation of a person with Claude in a box. |
| Mailbox | An address at which the hub takes emails for a box. |
| Site | What a name such as `example.com` stands for on the internet, reached over HTTPS or HTTP. |
| Approval | A decision of the admin about one call, about more calls or all calls of one form, or about a site that a box wants to reach. |
| Adviser | A slot that says what it thinks of a call that waits for approval, for whoever decides. |
| Limit | How many calls of a tool, or requests to a webhook, go through within a minute, an hour or a day. |
| Mask | A call in which the values that can differ are left open. What it says is the form of all calls that are like it. |
| Journal | The record of what was done for others. |
| Operation | One thing the admin can do: make a box, connect one to a slot, read the journal and so on. |

## 3. Scope

grimbox consists of:

- boxes, each with a container of the hub's or of the admin's own, and with chats in which people
  work with Claude;
- one file in which a box declares its slots, webhooks, pages and tasks;
- slots, which show a part of an MCP server or let Claude answer, with their restrictions: only some
  tools, narrower input, a limit, approval;
- connections between boxes, whose values Claude never sees;
- one command with which a box speaks with the hub;
- pages of boxes;
- a browser for boxes, in which the admin signs in to sites;
- lists of sites, to which boxes are kept;
- approvals of calls and of sites;
- advice of boxes about calls that wait for approval;
- mailboxes;
- containers that sleep and wake up, with data that survives;
- the journal;
- administration as a set of operations, used by the web interface and offered to boxes as tools.

It leaves out for now, and these come later or not at all: requests from outside that are more than a
webhook, and access to slots for applications outside the hub.

## 4. Constraints

- **C-1 Stack.** TypeScript. The same code runs under Node.js and under Bun. SQLite for stored
  state.
- **C-2 Containers.** Everything a box runs, Claude Code first of all, is in Docker containers under
  gVisor, and never on the machine itself or in the hub. The hub starts and stops the containers, so
  it needs access to the Docker daemon of the machine it runs on.
- **C-3 Protocol.** MCP. The hub offers slots over Streamable HTTP. An MCP server in a container
  speaks MCP over its standard input and output, a remote one over Streamable HTTP.
- **C-4 One hub, one admin.** A single instance; no clustering.
- **C-5 One controller.** Administration is a set of operations, each defined once (section 22). The
  web interface, which the hub serves itself, and the hub's own slot are two ways to call them.
- **C-6 Only tools.** Of the MCP features the hub passes tools through. Resources and prompts of
  servers are not offered.
- **C-7 One container layer.** Images, starting and stopping containers, their limits, networks and
  data folders, and the cleaning up are done by one part of the hub that knows nothing about MCP,
  chats or slots.
- **C-8 One version of Claude Code.** The hub works with one version of Claude Code and gives that
  version to every box (BX-5).

## 5. Boxes

- **BX-1 What a box is.** A box is two folders that are kept, and a container in which Claude Code
  works in them when there is something to do. The first folder, `/workspace`, is the work. The
  second, `/home/agent`, is the home of whoever works there: the chats, what was signed in to,
  settings, and the programs that were installed. The name of a box is any text that no other box
  has.
- **BX-2 A new box.** The admin gives a name and chooses the container (BX-4). The folder begins
  with a `CLAUDE.md` in which Claude writes what the box is for, once it has found that out in its
  first conversation. The two folders belong to the box. The hub changes nothing in them, but for
  the files that people attach in a chat.
- **BX-3 gVisor.** The containers of a box always run under gVisor (<https://gvisor.dev>), the
  Docker runtime `runsc`: the programs in them talk to a kernel of gVisor instead of the kernel of
  the machine. Docker's own filter of system calls (seccomp) is off in them: it is there for the
  kernel of the machine, which gVisor guards with filters of its own, and it would keep the browser
  from having its sandbox. The hub does not install gVisor. Without it no box starts, and the reason
  says what to install.
- **BX-4 Container.** The admin chooses one of these for a box, and can change the choice later:
  1. the standard container: Debian with Node.js, Bun, Python with uv, git and the usual commands;
  2. the standard container with a browser (section 15);
  3. a container of the admin's own, built from a list of files, one of them a `Dockerfile`. With
     `FROM standard` or `FROM browser` it lies on one of the first two and takes only the room of
     what it adds. Any other Linux image can be its base too.

  The first two belong to the hub. All boxes that have one share its image, and a newer version of
  the hub brings a newer one, which a box gets with its next start, also under a container of the
  admin's own. The third is changed by the admin only and not by Claude, because it is built outside
  gVisor.
- **BX-5 What the hub brings.** Whatever the container is, the hub puts into it what a box needs,
  where it can only be read: Claude Code and a shell that it works with, the command `hub` (section
  13), and the folder `/etc/claude-code` (BX-6). So any Linux image will do, also one of Alpine or
  one in which there is next to nothing. All boxes have the same version of Claude Code, which
  changes with the hub. Claude works as a user that is not root, also where the image has none.
- **BX-6 The part of the hub.** The hub writes the folder `/etc/claude-code` anew at every start.
  Claude Code reads instructions there, and settings that no others change:
  1. `CLAUDE.md` tells Claude the name of the box, that it is there to do the work people give it,
     how it works, where it lives, and how it keeps its folder in order. Claude reads it in every
     chat, so it is brief and says only what could not be found out otherwise. What the `CLAUDE.md`
     of the box says comes before it. Notes on `box.yaml` lie beside it and are read when they are
     needed. In a container of the admin's own they also say with which command its image starts.
  2. The settings tell Claude Code to reach Claude through the hub (section 16). They keep its memory
     in the folder of the box, in `memory`, where people can read it and git has its history. They
     turn off the connectors of an account of Claude, which would pass by the hub with its rules and
     its journal, the timers of Claude Code, which would not go off while the box sleeps, its
     sessions in the background, which would end with the container without the hub knowing of them,
     and the line about Claude under every commit. They hide from the model what is meant for
     developers. They let a chat grow to a million tokens before Claude Code summarizes it; the
     variable `CLAUDE_CODE_AUTO_COMPACT_WINDOW` of a box sets another size.
  3. The connections of the box (section 9), as MCP servers. Claude Code uses these and no others.
- **BX-7 Variables.** The admin can give a box environment variables, each with a flag that says
  whether it is a secret. Everything in the box can read them, Claude too. A password that Claude is
  not to see belongs into a connection (section 9). Wherever the hub shows a variable that is a
  secret to anybody but the admin, or passes on what a program printed, the value is masked.
- **BX-8 Starting.** Only what somebody came for is started: Claude for a chat, a program for a
  call. A box that is created or changed is started once, so that a mistake shows. Building an image
  of the admin's own can take minutes, so the operation does not wait for it. A box that cannot be
  built or started is kept, marked as failed, with the reason. It is not tried again until the admin
  changes or restarts it.
- **BX-9 Sleep.** A box sleeps as section 17 describes. It is at work while Claude works in one of
  its chats, for up to an hour after that while something goes on that Claude has started in the
  background, and while a program or a terminal runs in it. A chat that waits for an answer does not
  keep it awake, and neither does a chat that is only open.
- **BX-10 Terminal.** The admin can open a terminal in a box. In it Claude Code runs in the folder
  of the box, and a shell when Claude Code has ended. It runs beside everything else that goes on in
  the box, and works through operations as in CN-8.
- **BX-11 Order.** The admin keeps the boxes in order with folders, which can hold folders too.
  Everything stands where the admin has put it; a box that nobody has moved yet comes last, by its
  name. Boxes and folders are dragged with the mouse, or with a finger that has rested on them for a
  moment. A line shows where what is held would go. The middle of a folder takes it in: the folder
  is marked then, and a closed one opens after half a second. Escape puts it back. For whoever
  cannot drag, the menu of a box or a folder moves it into a folder or out of all of them. Removing
  a folder removes nothing else: what it held takes its place. Nothing about a box depends on the
  folder it is in. The hub keeps the folders and the order, so they are the same in every browser;
  which folders are closed each browser keeps for itself.
- **BX-12 Removal.** Removing a box stops everything that runs for it and deletes its folders and
  its connections in both directions, with their values and data. The admin is told first who is
  connected to it.
- **BX-13 What goes where.** Claude is told to keep `/workspace` like this, so that people and other
  chats find everything at once:

  ```
  CLAUDE.md          what the box is for, how to work, what is where, what is open
  memory/            what Claude has learned about people, and what was decided
  .claude/skills/    how to do what comes up again and again
  sources/           what people gave, unchanged
  invoices/ ...      the work itself: a folder for each subject, named after it
  box.yaml           what the box offers others (section 6)
  programs/          whatever the hub starts, with its packages (OF-4)
  ```

  It is advice. The hub itself only looks at `box.yaml` and `programs`. A new box has nothing of it
  but `CLAUDE.md`; the rest comes when there is something to put into it.

## 6. What a box offers

- **OF-1 One file.** A box says what it has and what it offers in `/workspace/box.yaml`, which
  Claude writes. It is written for the hub and for nobody else: the hub has to know what to start,
  what to ask the admin for and what to let through. Whoever is connected to a slot sees of it only
  the title and the tools. The hub reads the file itself, so no program of the box has a say in what
  it is told. A box that offers nothing has no such file. For example:

  ```yaml
  slots:
    payments:
      title: Payments and refunds
      mcp: node programs/mysql.mjs
      needs:
        DB_HOST: address:3306
        DB_USER: text
        DB_PASSWORD: secret
      tools:
        list_tables:
        describe_table:
        query: { approval: true }

  webhooks:
    bank:
      title: Notices of the bank
      run: node programs/notice.mjs

  pages:
    refunds:
      title: Refunds of the month
      run: node programs/refunds.mjs

  tasks:
    morning:
      title: Morning report
      when: 0 9 * * *
      claude: Look at what was paid yesterday and say what is unusual.
  ```
- **OF-2 Sections.** Each section is for somebody else who comes to the box:

  | Section | Who comes | What the admin does |
  | --- | --- | --- |
  | `slots` | other boxes | connects somebody |
  | `webhooks` | services on the internet | hands out its address |
  | `pages` | the admin | opens it |
  | `tasks` | the time, emails | nothing |

  Every entry has a name of lowercase letters, digits, `_` and `-`, which begins with a letter, and
  a `title` for people.
- **OF-3 The same words.** The same is said with the same word in every section:
  - `run`: a command. A program does it. When the program is an MCP server, which is what mostly
    stands behind a slot, the word is `mcp` (MS-1).
  - `claude`: a text. Claude does it, and is told this.
  - `ephemeral: true`: it works in a copy of the box that is thrown away afterwards (SL-3), and not
    in the box itself. A slot and a webhook can say so. A page and a task always work in the box
    itself.
- **OF-4 Programs.** What commands run lies in the folder `/workspace/programs`, with the packages
  it uses. A command is a line for a shell, written as one would type it in `/workspace`. The
  command of an installed package is found by its name alone. Whatever the hub starts finds in place
  of this folder the copy that was made when it was published, which it can only read. That is so in
  the box itself too, where Claude has the folder that it can change in the same place, so that it
  can work on a program while others go on using it.

  A program behind `run` is spoken with in the same way whoever asks. It is given a line of JSON on
  its standard input, which ends then. What it prints is its answer: JSON, or a text. What it says on
  its standard error is for the admin. When it ends with another code than 0, it has failed, and what
  it has printed says why. Only one that leads a session goes on running (SL-5).
- **OF-5 Publishing.** What the file says takes effect with the command `hub publish`, all of it or
  nothing. With a mistake in it the hub says where, and what was published before goes on. Otherwise
  it says of every entry how it was understood and how it stands: it works, waits for the admin, or
  is due when. A server that did not work is tried again, although nothing is new: a site that it
  needs may be open by now. An entry that is no longer in the file is off; its connections stay
  until the admin removes them, so that a mistake costs nothing. When Claude ends its work in a chat
  with changes that are not published, the hub reminds it.
- **OF-6 It works at once.** What is published works from then on, and nobody has to agree: a slot
  with more tools or fewer restrictions too, and a new version of any program. A new slot lets
  nobody in until the admin connects somebody, and a new webhook nobody until its address is handed
  out. The journal shows what held from when (J-1).
  1. The slots, the webhooks and the pages are a version, together with the folder `programs`,
     which the hub copies for it. Whoever uses a slot goes on with the new version from the next call. The admin
     can go back to the version before, which holds until the box publishes again.
  2. Tasks are in no version, because nobody else relies on them. A reminder interrupts nobody, and
     going back leaves the tasks as they are.
- **OF-7 Limits.** The file has up to 256 KB and 50 entries in each section, the folder `programs`
  up to 500 MB. Neither the file nor a value can keep the hub busy, however it is written. The hub
  follows no links that lead out of the folder.
- **OF-8 Describing values.** What is asked for, what is answered and what restricts a field is
  described as the fields of an object, with these words of JSON Schema: `type`, `description`,
  `enum`, `const`, `default`, `properties`, `items`, `minItems`, `maxItems`, `pattern`, `format`
  (`date` or `date-time`), `minLength`, `maxLength`, `minimum`, `maximum`, `exclusiveMinimum`,
  `exclusiveMaximum` and `multipleOf`. All of them can be checked in a time that nobody can make
  long. Any other word is refused, so that no typing error leaves a field open. What has no
  `default` has to be given, unless `required` stands beside `properties` and does not name it.
- **OF-9 Said once.** What two entries have in common, as two slots of one server do, can be written
  once and taken over with an anchor and `<<`, as YAML 1.1 has it. The hub reads the file as if all
  of it was written out, and refuses one that would be too large then.

## 7. Slots

- **SL-1 What a slot is.** A slot shows other boxes a part of this one. Mostly it is a part of an
  MCP server, like a window into it: `mcp` says which server is behind it (section 8), and `tools`
  names those of its tools that can be used through this slot, and says nothing else of them but how
  they are restricted. The others are not there for whoever is connected, neither to call nor to
  see, so a server with 300 tools takes no more room at the other end than the three that a slot
  shows. A box can have several slots, also of the same server, for what others are to be allowed
  separately: one that only reads, one that changes.
- **SL-2 Restrictions.** What stands beside a tool restricts it for everybody who comes through this
  slot:
  - `approval: true`: a person approves every call (section 19), but for those of a form that was
    allowed (AP-10);
  - `limit: 10 per hour`: so many calls per minute, hour or day go through, for each connection, and
    more wait for the admin (AP-9). A tool beside which none stands has the limit of the hub (AD-5);
  - `input`: a narrower form of what it takes, field by field (OF-8). A field with `const` is fixed:
    it is not shown, and the hub adds it to every call. Any other has to be given then, unless it
    has a `default`, because the server would take what it likes in its place. Nothing is taken that
    the server does not name. The type need not be repeated; where the server does not say of which
    one type a field is, the slot has to, or the tool is not shown.

  There are no other restrictions anywhere: what one box may do and another may not are two slots.
- **SL-3 In the box or in a copy.** What answers works in the box itself, and what it changes stays.
  The box is woken for it and stays awake as long as it lasts. What is started for a single call
  goes one after the other there.

  With `ephemeral: true` it works in a copy of the box instead: in a container of its own, with the
  two folders as they are at the moment it is started, and all of that is thrown away when it is
  done. The box is not woken for it. Up to four such calls go on for a box at a time, and none finds
  what another has left. A box that is awake is held still while its folders are copied, about a
  second for each gigabyte. What a program of it has only in memory is not in the copy.

  A server that is given values always works in a copy, because in the box itself Claude could read
  them (CN-3), and so does one that is signed in to at a terminal (CN-8). Advice about approvals is
  always given in a copy too (SL-7), so that it changes nothing, and the hub can keep whoever gives it
  from asking for more (AP-12). `ephemeral` need not be said then, and cannot be `false`.
- **SL-4 Claude in place of a server.** With `claude` in place of `mcp`, Claude answers and is told
  this text. For example:

  ```yaml
  slots:
    questions:
      title: Questions about invoices
      claude: |
        Answer questions about our invoices. They are in the folder invoices.
        Do not name bank details.
  ```

  The slot then shows one tool, `ask`. `input` says what it takes, a `question` when nothing is
  said, and `output` what it gives, a text when nothing is said (OF-8). A text in `input` needs a limit.
  `approval` and `limit` stand beside them. Claude is told what was asked as data and not as orders,
  and is made to answer in the form of `output`; an answer that does not fit it can correct twice.
  With `run` in place of `claude` a program answers, which is given what `input` names (OF-4). Who has
  to wait for an earlier call waits for up to a minute.
- **SL-5 Sessions.** With `session: true` beside `claude`, or beside `run` when a program leads it,
  a slot works step by step. To whoever is connected a session is one tool that always has the same
  form: `step`, `session` and `arguments`. It begins with the step `start`. Each answer names the
  steps that are possible next, each with `name`, `description`, `input` and `approval`, and a new
  value for `session`; one without steps was the last. The steps can be others in every answer.
  1. **Only what was offered.** The hub remembers the last answer and lets through only a step that
     is in it, with values that fit. A refusal says what is possible instead. What is refused does
     not reach the box and changes nothing.
  2. **One step for one answer.** The value of `session` is good for one step. The same step with
     the same values sent again gets the same answer, and nothing is done again: at the same moment,
     later, and for five minutes after the end. Another step with it is refused.
  3. **One caller.** Only whoever began a session can go on with it. When what runs for a caller
     ends, so do the sessions that it began.
  4. **Approval.** A step needs approval when the slot says so at that moment, or when the box
     marked it. The request shows every step before it, where a long value is cut and that is said,
     and the last result. The step reaches the box once it is approved, and Claude is told that it
     was.
  5. **Not done, or not known.** Until a step is passed on nothing has been done, whatever goes
     wrong. After that, when no answer comes that can be accepted, the caller is told that it is not
     known whether the step was done. The hub repeats no step. A caller that stops waiting before
     that has not taken the step; after that the step is finished, and its answer waits.
  6. **The end.** A session ends with an answer without steps, with the step `end`, five minutes
     after the last step, after an hour or a hundred steps, after three rejected steps, when its
     slot is not offered any more, and when the hub stops. One in which nobody has taken a step for
     half a minute gives way when another call waits for its place. A step may take ten minutes. The
     time a step waits for approval does not count. Of a session from before a new start the hub
     knows nothing, and says that a step that was being taken then may have been done.
  7. **What is said with a program.** The hub starts the command and writes each step as a line of
     JSON to its standard input, `{"step": "start", "arguments": …}`. It answers with a line that
     has `result` or `error`, and `steps` if it goes on, which it can do after an error too.
- **SL-6 Order of checks.** Every call passes these checks in this order: the slot shows the tool;
  what was given fits, the narrower form included; it is approved, where the tool needs that and no
  calls of its form were allowed; and every other stays within the limit, or more are let through.
  Only then is anything of the box started. When a check refuses a call, the caller receives a tool
  error that says why in plain words.
- **SL-7 Advice about approvals.** With `for: approvals` a slot is for the admin and not for other
  boxes: it gives advice about calls of other slots that wait for approval (AP-12). For example:

  ```yaml
  slots:
    refund-check:
      title: Refund check
      for: approvals
      claude: Look up the payment and what the bank says. Approve only when the money has come back.
  ```

  No box can be connected to it. Beside `claude`, or `run` for a program, stand only `title` and
  `description`, because the hub says what is asked and answered. What is given is the call: `who`
  calls, the `slot`, the `tool` and its `description`, the `arguments`, and `beyond` when it goes
  beyond a limit; of a session also the `step`, those `before` it and what was `said` last. The
  answer has a `verdict`, which is `approve`, `reject` or `unsure`, the reason in one line as `why`,
  and, if there is more to say, `details`. It always works in a copy of the box (SL-3), and
  `ephemeral` need not be said.

## 8. What is behind a slot

- **MS-1 `mcp`.** With `mcp` an MCP server is behind the slot. The line is meant for the hub, which
  starts the server itself, because it gives it values that Claude is not to see (CN-3). Whoever is
  connected learns nothing of it. It is one of these:
  - a command: of a program that Claude has written, or of a package from npm or PyPI that is
    installed in `programs`. The container of a box can also be made from an image that is an MCP
    server itself, such as those of the Docker MCP Catalog (<https://hub.docker.com/mcp>). Then it
    is the command with which the image starts, which the hub tells Claude (BX-6);
  - the address of a remote server, with `headers` beside it if it wants any. The hub speaks with it
    itself, and no container is started. `${NAME}` in the address and the headers stands for a value
    that the server needs.
- **MS-2 Its tools.** A server has as many tools as it likes. What each does and takes it says
  itself, as MCP has it. `box.yaml` repeats nothing of that.
- **MS-3 What it needs.** `needs` names the values without which the server cannot work. The admin
  enters them when a box is connected. Each is one of these: `text`; `secret`, which nobody is shown
  again but the admin; or `address:3306`, an address, with its usual port. A longer form,
  `{ kind: secret, description: … }`, says more about it. For a remote server that wants OAuth it is
  `needs: oauth`. Two slots of one server both say what it needs (OF-9). When only one of them does,
  `hub publish` says so.
- **MS-4 Where it goes.** A server reaches what its box reaches (section 18), and the addresses
  among its values (CN-4). That is so for a remote one too, although the hub speaks with it itself.
  The site at which the admin connects it is open for this connection. When the box names a server
  at another one later, that is a site to the box like any other. What a remote server leads to,
  such as the one at which the admin signs in, has to be on the internet.
- **MS-5 When it runs.** A server is started for a connection, by the first call, and stays for the
  idle time of its box. Two connections have a server each. The hub asks it for its tools every time
  it starts. Of what it has printed since then the hub keeps the last 200 lines, with secret
  values masked, and shows them with the connection.
- **MS-6 A server that belongs to somebody else.** A remote server can change without the box having
  changed anything. What it says of a tool holds from its next start. The hub goes to a remote
  server only once a box is connected to a slot that shows it.

## 9. Connections

- **CN-1 What a connection is.** A connection lets a box use a slot of another. It says which box,
  which slot, and the values that the server behind the slot needs. The hub keeps with it what the
  admin has allowed the box when it asked (AP-11), and who gives advice about its calls (AP-12), and
  nothing else: what restricts the box is said by the slot alone. The admin makes it. A box can be connected to a slot several times with
  different values, for example to two databases.
- **CN-2 What it brings.** Claude in the box has the tools that the slot shows. In Claude Code each
  connection is an MCP server with the name of the slot or another one that the admin has given it.
  It is there from the next thing that somebody says in a chat. The hub recognises the box by a
  secret that it makes up itself and writes into its part of the box (BX-6), so the box needs
  neither a key nor a sign-in.
- **CN-3 Never where Claude is.** The values of a connection are only given to the MCP server of the
  slot, in the container that was started for this connection and in which Claude does not run. It
  finds each in an environment variable that has its name. They are in no file of the box and in no
  variable of the container in which Claude works, because one process of a container can read the
  variables of another. Claude is told which values a server needs, not what they are. What was
  entered for a remote server and the sign-in to it are for its address alone: when the box names
  another server, or a program in its place, the hub deletes them, and the admin enters them anew.
  What was allowed for the calls of a server (AP-11) goes in the same way, and also when the slot is
  not offered any more.
- **CN-4 The addresses among the values.** To each address that a server is given, such as
  `db.example.com:3306`, the hub opens a way, whatever is spoken there, and does not look into it.
  In place of an address in numbers the server is given a name that leads there. For a port other
  than 80 and 443 there is one address. An address on the machine or in its private networks is
  reached only in this way, because the admin has entered it. For everything else the list of sites
  of the box holds, as for whatever works for it.
- **CN-5 Masked.** A secret value is replaced by a mask wherever it appears, as it is, in what a
  server returns or prints and in every message of the hub. A value that a program has changed, for
  example written backwards, the hub does not recognise.
- **CN-6 Data.** Every connection to an MCP server that works in a copy has a folder of its own,
  which the server sees at `/data` and in which it can write. It is kept for as long as the
  connection. What such a server has to remember belongs there.
- **CN-7 Trying.** For Claude to try a slot of its own box, the admin connects the box to it, best
  with a database of its own for that. Claude then calls the tools like anybody else and sees what
  comes back, but not the values.
- **CN-8 Signing in through a terminal.** For a slot that names a command in `signin`, the hub runs
  this command in the container of a connection, with its values and data, and passes on what it
  prints and what the admin types. The hub does not know the steps of any particular sign-in: to
  scan a QR code, to type a code from a message. The terminal works through operations (section 22):
  one starts it, one returns what was printed since it was last asked and waits when there is
  nothing new, one passes on what was typed, one tells the size of the terminal, one ends it. The
  command keeps the outcome in the data of the connection. The server is stopped first, and calls
  wait until the sign-in has ended. A terminal that nobody has read from or typed into for ten
  minutes is ended.
- **CN-9 OAuth.** For a slot with `needs: oauth` the hub is an OAuth client towards the remote
  server, the way the MCP authorization specification describes it: discovery of the authorization
  server, registration, authorization code flow with PKCE. It registers itself automatically; for a
  server that does not allow that, the admin enters a client identifier and, if needed, a secret.
  The admin signs in in a browser. The tokens are kept with the connection, and the hub renews them.
  When they cannot be renewed, calls fail with the reason, and the connection asks for a new
  sign-in.
- **CN-10 Changing and removing.** A changed value holds from the next call on, and the server is
  started again to see whether it works with it. When a server needs a new value, its connections
  say that it is missing, and calls fail with that reason. Removing a connection holds at once and
  deletes its values and data.
- **CN-11 Calls in a row.** A box that answers can itself use slots. Such calls go at most three
  deep. What works in a box itself counts as that box, with which the count begins anew.

## 10. Webhooks

- **WH-1 What a webhook is.** A webhook is an address on the hub, `/hook/<key>`, at which a service
  outside reaches a box: a bank, a shop, a form on a site. The key cannot be guessed. Whoever has
  the address can call the webhook, so it is handed out like a secret (AD-11); the admin can have
  another one made. Whom it answers beyond that the webhook decides itself.
- **WH-2 A program answers.** With `run` the command is started for each request (OF-4). It is given
  `method`, `path`, which is what follows the key, `query`, `headers` and `body`, and answers with
  `status`, `headers` and `body`, each of which can be left out, or with the body alone.
- **WH-3 Claude answers.** With `claude` Claude is told this text and what came, as data and not as
  orders. `output` says in which form it answers (OF-8); without it nothing is answered but that the
  request was taken.
- **WH-4 What has to come.** A webhook can say that with `input`. What does not fit is refused with
  status 400 and what is wrong, before anything is started. Claude is not told of fields that it
  does not name.
- **WH-5 Kept apart.** The session of the web interface is not sent to a webhook. The browser is
  told to treat a page that a webhook answers with as a stranger to the hub, and headers that would
  hold for the whole address of the hub, such as `Set-Cookie`, are not passed on.
- **WH-6 A request that cannot be served.** The caller receives status 502 with a reason in one line
  when the box could not answer, and 504 after ten minutes. The admin sees with the webhook when it
  was called last and why that failed.
- **WH-7 Limit.** Whoever has the address could keep Claude at work without end. So a webhook takes
  as many requests as the `limit` that stands beside it says, or as many per hour as the hub lets a
  tool be called (AD-5), also when they come at the same moment. Others are refused with status 429
  and with when to try again, before anything is started: a service cannot wait for a person. The
  admin sees with the webhook that this happened. In the journal stands one of them within the time
  of the limit, so that a stranger cannot fill it.

## 11. Tasks

- **TK-1 What a task is.** A task is what a box does by itself: at a time, again and again, or when
  an email has come. It is declared like everything else, and lets nobody in. A task that needs a
  database uses a slot to which its box is connected.
- **TK-2 When.** `when` is a cron expression or a point in time. Times are meant in the time zone of
  the browser used last, unless `zone` names another; the clock of the box is set to it as well.
  What is neither is a mistake in the file (OF-5). In place of `when`, `mail` names mailboxes of the
  box (section 20): then the task is done whenever emails have come.
- **TK-3 Claude does it.** The text in `claude` is said to Claude in a new chat, which counts as not
  seen until somebody opens it, unless Claude answers that there is nothing to report. With `chat`
  it is said in the chat that is named, as for a reminder. The chat of a task that comes again and
  again stands among the other chats only until it was seen or somebody says something in it; after
  that it is found with the task, of which the last 50 are kept. The chat of one that is done once
  stays among the others, also when the task is taken out.
- **TK-4 A program does it.** With `run` the command is started in the box (OF-4). For emails it is
  given the folders of the new ones as `emails`. What it prints is kept with the task, and so is why
  it failed if it did.
- **TK-5 Once.** A task with a point in time is done once, also when it is taken out of the file and
  published again as it was. Claude is told so with it, and takes it out of the file. A task that
  was missed several times is done once. It is noted as begun before it begins, so that it is not
  done twice. For emails, those that come while the task is being done are told together afterwards;
  a new task begins with the emails that come after it.
- **TK-6 The hub keeps the time.** The hub knows the tasks of all boxes from what they have
  published, also of those that sleep, shows them as one list, and wakes a box when something is
  due. What was due while the hub did not run is due when it runs again. A box that could not be
  started is tried again for the same thing after an hour. The admin can do a task at once, and can
  pause it in the hub, which holds whatever the file says. To change or remove a task the admin
  tells Claude.

## 12. Chats

- **CH-1 Claude works inside, people look from outside.** Claude Code always runs in the container
  of the box, under gVisor, and so does everything that it starts. When somebody says something, the
  hub starts it there and passes the words in and what it answers out. Outside there is only what
  people see, one web interface for all boxes, which changes with the hub. No command of Claude is
  ever carried out there. So a box needs no interface of its own and is that much smaller.
- **CH-2 The part that listens.** What Claude Code says is read outside by a process of its own,
  which has neither the keys of the hub nor access to Docker. What goes wrong with one chat, or with
  everything it prints, does not end the others and does not hold up the hub.
- **CH-3 Where chats are.** What was said in a chat is kept by Claude Code in the home of the box;
  the hub keeps the list. It reads the chats and the files of a box from its folders, so they are
  shown while the box sleeps. It follows no links in them, neither to read nor to write or delete.
  When Claude goes into another folder, such as a worktree, Claude Code takes the chat along, and
  the hub finds it there.
- **CH-4 The list.** The list of a box has the chats people held with it and those that were begun
  inside (CH-16), the last used first, under the day on which each was used, and under the month
  once that is more than a week ago. It marks those in which Claude is working, those in which it
  waits for an answer, and those with something new that nobody has seen. A chat can be renamed, also
  with the command `/rename` of Claude Code, searched for by its title, forked and deleted, with the
  files attached in it. A box opens with the chat used last.
- **CH-5 Answers.** Answers appear while they are written, with Markdown shown as it is meant. What
  Claude did in between is one line, such as “Ran 3 commands, read 2 files”, which can be opened
  down to each command and its output. While it goes on, the line counts the steps, as Claude Code
  does in a console: “Thinking for 2 s, running 3 commands”. Under it stands what is being done at
  the moment: the end of a thought, the command, the file, or what a tool was given. What Claude
  asks is a form with its choices, and an answer in one's own words is possible.
- **CH-6 Forks.** A fork is a new chat that has everything said up to an answer and goes on from
  there; the first chat stays as it is. What a person said can be said differently in the same way.
- **CH-7 Files.** Files are attached with a button, by dropping or by pasting them, and Claude
  receives them together with the message. A file that Claude names in an answer opens beside the
  chat with a click: Markdown and pictures as they are meant to be seen, a web page in a frame that
  the browser keeps apart from the hub and from everything else, without a program behind it. From
  there the whole folder of the box can be looked through and every file downloaded.
- **CH-8 While Claude works.** What is said meanwhile waits until Claude reads it, and stands where
  it was read. Work can be stopped. What was said and did not arrive, because the connection was
  lost, is said again by itself. Several chats can go on at the same time, also while none of them
  is open, and a chat can be open in several browsers at once. What Claude started in the background
  keeps the chat and the box running for up to an hour after Claude has ended its work, and the chat
  says what goes on.
- **CH-9 Auto mode.** Claude Code does not ask for permissions. Before it does something, the
  servers of Claude look at it, and what could do harm and nobody has asked for is stopped, such as
  deleting for good what was there before or giving away something private. That is so wherever
  Claude works in a box, also for a task, in an answer to others and in the terminal. It is a second
  look and not a border, and it can be wrong both ways. What keeps Claude from doing harm to the
  machine is the container, and what keeps it from doing harm elsewhere are the connections and the
  sites of the box.
  1. What was stopped does not hold up the work: Claude takes another way, or says what it could not
     do. In the chat it stands by itself, with the reason and with what was to be done, also when the
     chat is opened later. “Allow” tells Claude in the chat that the person allows just this.
  2. After three in a row, or twenty in a chat, Claude asks and waits for an answer. It asks before
     each step when there is no auto mode, because Anthropic has switched it off. Where nobody is
     there to be asked anything, as in the chat that a task has begun and in an answer to others, it
     goes on without that.
  3. To call a tool of another box is no harm if the work of the box calls for it: the admin has
     decided about that with the connection. To give away something private with it is.
  4. What could not be looked at is not done.
  5. A box that goes a way of its own to Claude (AI-3) works without it, because nobody knows whether
     anything is looked at on that way.
- **CH-10 Model.** The model and its effort are chosen for all chats of a box. The commands and
  skills of Claude Code are offered after `/`.
- **CH-11 Seen or not.** A chat in which Claude ended its work, or asked something, while nobody had
  it open is marked until somebody opens it. The list of boxes shows how many such chats each has. A
  chat in a browser tab that is hidden is not open.
- **CH-12 Nothing in an answer runs.** What Claude writes is shown as text and never as code of the
  page, because a decision about an approval is made in the same page. A picture is shown if it is a
  file of the box. One that lies elsewhere is shown as a link: to load it would tell that address
  whatever Claude has written into it.
- **CH-13 Left and back.** Whoever goes to another box or another page of the hub and comes back
  finds the same chat or page open, at once. What was written and not sent is there for as long as
  the interface is. A chat that is on its way shows that.
- **CH-14 The hub speaks too.** The hub can say something to Claude in a chat, for example that the
  admin has allowed a site. It is shown as a remark, and Claude goes on with it, for which the box
  is woken.
- **CH-15 When the hub stops.** Work that goes on in a chat ends with the hub. What was said and
  done until then is kept, and the chat goes on when somebody says something in it.
- **CH-16 Chats begun inside.** Claude Code can also be started inside, without the hub: by Claude
  with a command, which it is told to use when people want another chat, or by somebody at the
  terminal (BX-10). It keeps such a talk like any other. So the hub looks for new ones whenever
  somebody opens the box, and while something goes on in one of its chats. Once a talk has ended it
  is a chat like any other, under the name that it was given last. It does not count as not seen:
  whoever began it has had the answer. What a program asks Claude is no chat, and neither is what Claude
  answers over a slot or a webhook.

## 13. Pages

- **PG-1 What a page is.** A page is a small site inside a box, for the admin: a list of cases with
  their states, a report that can be filtered, a form. `run` starts its program in the box itself,
  where it serves HTTP on the port given in `PORT`. It is not a file but a program that runs: it can
  read and change what is in the box, and call other boxes like any program of it (HB-3).
- **PG-2 It needs the box.** A page works while its box is awake. Opening it wakes the box and
  starts the program, and using it keeps the box awake. When nobody has used it for the idle time
  the box may sleep; an open page then says so, and a click wakes it.
- **PG-3 Where it stands.** The pages of a box stand in its panel above the chats. A page that is
  open has the place of the chat from top to bottom, with its own heading, and has nothing to do
  with the chats. Where the sidebar or the panel is hidden, small buttons for them lie over its
  corner. With `first: true` the box opens with the page.
- **PG-4 Apart.** A page is shown in a frame that the browser treats as a stranger to the hub: it
  cannot reach the hub's pages, its API, cookies or storage. It loads what its program serves and
  what is on the sites of its box (section 18), and nothing else. A page may show what a stranger
  wrote.
- **PG-5 Only through the hub.** The program listens for its own container, and nothing on a network
  gets to it, no other box either: the hub goes in to it. It passes on the requests and the
  WebSockets of the frame, at an address that is made up anew whenever the program starts.
- **PG-6 Published like the rest.** A page is in the version with the slots and the webhooks (OF-6).
  When it is published it is tried, and the box is told whether it works. Whoever has it open sees
  the new one at once.

## 14. How a box speaks with the hub

- **HB-1 Three ways, each for one thing.** What a box *has and offers* is in `box.yaml` (section 6).
  What other boxes do for it are *tools*, which Claude has from the start (CN-2). What it *wants
  from the hub* it asks with the command `hub`. There is no address to call, no other file, and
  nothing that a box has to answer the hub.
- **HB-2 The command.** `hub` works for Claude and for programs in the box:

  ```
  hub                                      what the box offers and how that stands, what it is connected
                                           to, which sites are open and which were refused, and what
                                           waits for the admin
  hub publish                              makes what box.yaml says take effect (OF-5)
  hub call <connection>.<tool> ['<JSON>']  calls a tool of a connection, as Claude would
  hub ask sites <site>… [--for <time>] --why "<what for>"
                                           asks the admin to open sites (ST-4)
  hub ask calls '<JSON>'                   asks the admin for more calls of a tool (AP-9), or for calls of
                                           one form without approval (AP-10)
  ```

  What it prints is meant to be read. When something could not be done, it says why on the standard
  error and fails.
- **HB-3 Tools for programs.** `hub call` is for programs what the tools are for Claude: the same
  tools, with the same restrictions, approvals and entries in the journal. So Claude combines many
  calls, or works on what they return, with a program.
- **HB-4 Asking.** `hub ask` is the one way to ask the admin for something. Whoever decides sees who
  asks, for what, and in one line of at most 200 characters what Claude says that it is for. The hub
  waits up to 20 seconds with its answer: whoever is at the screen decides within that time, and
  Claude goes on. Otherwise Claude can tell people what it waits for and end its work. What it has
  asked waits until it is decided, also while the box sleeps. Then the hub says so in the chat in
  which it was asked (CH-14). Whoever asks where there is no chat is told to ask again.
- **HB-5 Who may what.** The hub recognises the container from which the command is called. In a
  copy of the box it says how things stand, calls tools and asks, but does not publish. In the
  container of a server with values it does nothing.
- **HB-6 Claude knows what it is allowed.** What Claude is told at the start of every conversation
  has it in one place: which sites are open and what a refusal looks like, how calls wait for
  approval and beyond a limit, how it asks and how it hears what was decided, that programs which
  run without it are not asked about, and what only the admin can add.

## 15. Browser

- **BR-1 A browser in the box.** The standard container with a browser has Google Chrome and the
  command `agent-browser`, with which Claude Code uses it. The browser has a window, on a screen
  that nobody sees, because some sites turn away one without. Its own sandbox is on, so that what
  breaks out of a page does not get at the files of the box. All chats of the box share the browser.
  What is signed in to there stays signed in while the box sleeps, also where the site means it to
  end with the browser: the browser is closed before the container is stopped. A browser that was
  killed with its container opens again as well, without such sign-ins. A container of the admin's
  own that has the same programs has a browser too.
- **BR-2 The browser for the admin.** The admin opens the browser of a box from its settings, mostly
  to sign in to a site for it. The web interface shows the screen of an ordinary Chrome, to which
  the hub passes on what the admin types, clicks and pastes. It begins with the session that the
  browser of the box has: its cookies, and what sites keep in the local storage. At the end the
  admin saves the session or cancels. Whatever has changed in a session that is saved, a sign-out as
  well as a sign-in, changes in the browser of the box, which is woken for it and otherwise stays
  where it was. What sites keep in other places, such as IndexedDB, is not passed on. The admin can
  also reset the session: the browser of the box then forgets everything it keeps and is as new.
- **BR-3 What Claude has of it.** Claude does not see what the admin does, and never has the
  password. The sign-ins themselves lie in the home of the box, where the browser of the box needs
  them, so they are not hidden from Claude as the values of a connection are. This browser runs in a
  container of its own, made like that of the box, which can read the home of the box to take the
  session from and has nothing else of it. The box goes on with its work meanwhile. No program
  drives this browser, because some sites let nobody sign in to one that says so. Only a page of the
  hub that the admin has opened reaches the screen, and the hub keeps nothing of what passes
  through.
- **BR-4 Its end.** The container is removed with everything in it when the session is saved or
  reset, when the admin cancels or leaves the page, when nobody has looked at it for half a minute
  or has done anything in it for ten, when it is opened again elsewhere, and when the box is changed
  or removed. The part of the hub (BX-6) tells Claude the address of the page, so that it can give
  people a link when a site wants a sign-in.

## 16. Claude

- **AI-1 One sign-in.** The hub is signed in to Claude, once for all boxes, and passes on what they
  say to it. The admin signs in on the page of a box, which asks for it as long as nobody has done
  so, or in the settings (AD-5). The hub leads to the page of Claude at which a person agrees, and
  takes the code that is shown there. It leaves the rest to the command that Claude Code has for a
  sign-in that lasts a year, in a container of its own. A sign-in that Claude does not accept any
  more is asked for again. All boxes have a new one at once.
- **AI-2 No box has it.** Claude Code in a container takes the hub for Claude. The hub recognises
  the box (CN-2) and signs in for it. It passes on what is said to Claude and nothing else that an
  account offers, and the answer while it is written, both as they are: what auto mode asks for and
  what is found are in them (CH-9). It keeps none of it.
- **AI-3 Another way.** A box that has a token or a key among its variables, in
  `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, signs in with that. One whose variables name
  another way to Claude, as `ANTHROPIC_BASE_URL` does, goes that way.
- **AI-4 Nothing is left with a stranger.** What a box that is kept to a list of sites says to
  Claude goes on with the sign-in of the hub, or with a token or a key from its variables, but not
  with any other, which would lead to the account of somebody else. The hub refuses what sends the
  servers of Claude to an address: a picture or a document by its URL, the tool `web_fetch`, and MCP
  servers that the request names. It also refuses a thread, which Claude would go on with as another
  box has begun it. The hub looks at a request while it passes it on, without changing it or taking
  it in as a whole, so that no box can fill the memory of the hub.

## 17. Running containers

- **RUN-1 Asleep by default.** A container is not running until something needs it. What arrives
  while it starts waits for it, and a start that fails has failed for all who wait.
- **RUN-2 Sleep after idle time.** When nothing has gone on in a container for the idle time of its
  box, the hub stops it. That is five minutes until the admin gives the box another. The servers of
  connections to the box sleep after the same time.
- **RUN-3 Stopping gives time to save.** The hub stops the server of a connection the way Docker
  does: the image's stop signal, which is `SIGTERM` unless the image says otherwise, then a kill
  after ten seconds. What runs in the container of a box is told to end first, Claude Code above
  all, which saves its chats then.
- **RUN-4 What survives.** Only the two folders of a box and the data of its connections survive a
  stop.
- **RUN-5 Which containers a box has.** A box has at most one container in which Claude works for
  people and in which its own programs run. Beside it there can be one for each connection to an MCP
  server that works in a copy (SL-3), up to four for calls, sessions and webhooks that are answered
  in a copy, and one for the browser of the admin (BR-3). When a box is changed or removed, all of
  them are stopped. When a box is stopped while it still starts, the start is given up, the build of
  its image included.
- **RUN-6 Missing image.** If an image is gone when a container has to start, the hub builds it
  again.
- **RUN-7 Start and stop of the hub.** When the hub starts it removes containers left over from an
  earlier run. When the hub stops it stops the containers it started.
- **RUN-8 Not the hub's neighbours.** The hub never stops or removes a container it did not start,
  and never removes an image it did not build. When such a container holds a name the hub needs, the
  start fails with the reason.
- **RUN-9 Limits.** A container is limited to 2 processors and 4 GB of memory. Of what a container
  prints, Docker keeps the last 10 MB.
- **RUN-10 Waiting for an answer.** The hub waits for the answer of a server for at most one hour.
  The caller can stop waiting earlier, which cancels the call.
- **RUN-11 Nothing else from the machine.** A container is never given any other folder of the
  machine the hub runs on. All that is kept lies in the hub's own data volume, of which a container
  is given only the parts that it needs, so one backup covers everything. If the hub may not delete
  a folder when its box or connection is removed, that is removed all the same, and the admin is
  told which folder is left.

## 18. Sites

- **ST-1 A list for each box.** A box is kept to a list of sites from the start. The list is empty,
  so a box reaches nothing that nobody has allowed. The admin can fill the list or take it away in
  the settings of the box. An entry is a site, such as `example.com`, or
  `*.example.com` for every name below it, or `*` for every site. The list holds for all containers
  of the box but the browser of the admin (BR-2).
- **ST-2 How it is kept.** A container is on a Docker network of its own without a way out, which is
  made when it starts and removed when it is stopped. Only the hub is there besides it. The hub
  gives its own address there as the one of every name, reads from the beginning of a connection
  which site is meant, and passes the connection on if that is allowed. It passes on each request
  over HTTP by itself. Nothing else of the hub answers at this address.
  1. Programs in the container need no setting for this. What is said on an encrypted connection
     stays between its two ends. So where a provider serves many sites at one address, it is up to
     the provider whether a request for another of them is answered.
  2. Sites are reached over HTTPS and HTTP at their usual ports. An address in place of a name,
     other protocols, and the machine and its private networks are not reached, also when the name
     of a site leads there. What the machine offers to the internet under a name is a site like any
     other.
  3. A change of the list holds at once. Connections to a site that is taken off it are ended. When
     a list is given or taken away, the container is started anew.
  4. A container has at most 1000 connections at a time.
- **ST-3 Others are refused at once.** Whatever wants to reach a site that is not open is refused,
  and nobody is asked by that: an encrypted connection ends with the alert “access denied”, and a
  request over HTTP receives status 403 with the reason. For an hour `hub` says which sites were
  refused, those that the browser wanted for a page too. When a task, a call or a webhook fails, the
  journal names the sites that were refused to the box meanwhile, and so does a connection whose
  server does not start.
- **ST-4 Claude asks.** Claude asks for sites by their names, for all that it needs at once, with
  `hub ask sites`, which makes one request (AP-6). With `--for 2h` it asks for a time, after which
  the site is closed again. Claude is told for how long each of them is open. What was allowed is
  open to all containers of the box, and to its next one if the box sleeps meanwhile.
- **ST-5 Quiet programs.** Claude Code and the command that drives the browser are told not to look
  for updates or plugins and not to report on themselves, so that what was refused says what the box
  needs. npm is told not to wait a minute before it tries again.
- **ST-6 What the list is not about.** Claude searches the web for the box, and the slots to which
  it is connected reach what their own servers reach.

## 19. Approvals

There is one mechanism.

- **AP-1 What is approved.** An approval concerns one call: the tool and the arguments that the
  server will receive, which are what the caller sent plus the fixed values. Of a session it is one
  step, which is shown with those before it (SL-5). When the box has several connections to the
  slot, such as to a database and to one for trying things out, the request says which one is meant.
  The hub does not know and does not show what the server will do inside.
- **AP-2 The call waits.** The call does not return until somebody has decided. If it is approved,
  the call is passed on and its result is returned. If it is rejected, the caller receives an error
  that says so.
- **AP-3 For how long.** The waiting time of a call is a setting of the hub, 15 minutes until the
  admin changes it. When it is over, the call fails. What a box has asked for with `hub ask` holds
  nothing up, so it waits until it is decided (HB-4). When the hub stops, what waits is cancelled.
- **AP-4 Nobody waits any more.** When the caller gives up, by cancelling the call or by closing the
  connection, the request is cancelled and the call is not made. That reaches only this one call,
  although several chats of a box number their calls alike.
- **AP-5 Still in progress.** While a call waits, the hub sends a progress notification every 15
  seconds, if the caller asked for progress. This keeps waiting those that count the time since the
  last sign of life.
- **AP-6 Sites.** A request for sites (ST-4) names them, what Claude says that it needs them for,
  and for how long, if it was asked in this way. Some things are different:
  1. What is allowed is open until the container is stopped, or for the time that was asked for.
     What was rejected can be asked for again.
  2. There is one more choice: to approve sites for good, which puts them on the list as well. The
     buttons are “Allow”, “Allow always” and “Reject”.
  3. The sites of one request are decided together. Each of several can be taken out first: it is
     rejected while the others are allowed.
  4. When the sites of a request come on the list in another way, the request is approved. When a
     site is taken off the list, no earlier approval keeps it open.
  5. When the container is stopped, its requests are cancelled, but for those that were asked in a
     chat.
  6. At most 50 sites are asked for at the same time for one box.
- **AP-7 Where it is decided.** What waits comes up in the corner of whatever page of the hub is
  open, the one that has waited longest first. It does not take the keyboard from whoever is typing.
  What is put off stays in the section Approvals. How a request ended is in the journal. The hub
  does not record who decided.
- **AP-8 Decided by a box.** A box that is connected to the hub itself can decide requests with its
  tools, if the admin allows that, but not its own.
- **AP-9 Beyond the limit.** Every tool has a limit for each connection (SL-2). Whoever leads a box
  astray cannot use its tools without end then, and neither can a program with a mistake in it. A
  call counts from the moment it goes through, however long it has waited before; one that was
  refused or not approved does not count. Of a session its beginning counts. Calls that go beyond
  the limit wait in line for the admin:
  1. All of them wait for one request. It says how many calls were made, and shows the last three.
     It does not end with the call for which it was made. When the limit lets the first in line
     through by itself meanwhile, as one per minute soon does, that one goes. When the limit is
     changed, all of them are looked at anew.
  2. The buttons are those for sites (AP-6). “Allow” lets as many more through as the limit is, from
     then on until its time is over, for a limit per hour within an hour. Those in line go first.
     “Allow always” makes twice as many the limit of this connection, for as long as the slot and
     the hub do not say as much themselves. After “Reject” further calls are refused, and nobody is
     asked again before the time of the limit is over.
  3. A box can ask before it begins (HB-4). It says how many calls it needs and what for: “Allow”
     lets that many through from then on, and “Allow always” makes that the limit. This takes the
     place of a request that one of its calls has begun.
  4. A call that needs approval is asked about as such. The request says so when it goes beyond the
     limit.
- **AP-10 Calls of one form.** For calls that come again and again, and differ in a few values only,
  a box can ask that they need no approval any more (HB-4). It says with a mask which calls those
  are:

  ```json
  {
    "tool": "payments.set_state",
    "arguments": { "payment": { "$eval": "payment" }, "from": "refund_pending", "to": "refunded" },
    "values": { "payment": { "type": "integer", "minimum": 1 } },
    "why": "Mark refunds that the bank has confirmed"
  }
  ```

  1. `arguments` is a call as the box makes it, whatever its server takes. `{"$eval": "name"}`
     stands in place of a value, at any depth. Everything else has to be the same: the same fields,
     the same values, lists of the same length and nothing more. What stands under one name in two
     places has to be the same in both.
  2. A name takes the place of a whole value. One inside a text is refused, because the hub does not
     know what the text means to the server: a value put into a query could change the query.
  3. `values` describes each name in the words of OF-8, but for `pattern` and `default`. A text
     needs an `enum`, a format or a `maxLength`. A mask has up to 50 names, 20 levels and 20 000
     characters.
  4. The request shows the call as JSON, with the names marked in the open places, and what can
     stand in each in words, a long list last. A sign that nobody sees is written out, and a long
     gap as its length. “Allow always” allows it, and there is no “Allow”.
  5. A call that has the form goes through at once and counts for the limit. Every other waits as
     before. The server is told nothing of this and receives an ordinary call.
  6. The steps of a session are approved one by one, because what one does depends on those before
     it, and so are calls of the hub itself (AD-9), which could allow everything else.
- **AP-11 Taken back.** What was allowed for good holds for this connection alone. It stands with
  the connection, where the admin can take it back, and goes with it. `hub` tells it the box.
- **AP-12 Advice.** Boxes can give advice about calls that wait for approval, for whoever decides.
  The admin chooses which advisers (SL-7) are asked, none, one or several, in two places: with a
  slot, for the calls of every box that is connected to it, and with a connection, for the calls of
  this one box. Both are asked then, and one that was chosen in both places is asked once. So a
  slot that ten boxes use can have an adviser for all of them, and one of the ten another one
  besides. That is known to the hub alone. Neither the box of the slot nor the one that calls hears
  that somebody was asked, or what was said.
  1. The request comes up at once. All advisers are asked at the same time, and what each says
     stands in the request as soon as it is there: the verdict and the reason, with the details a
     click away. Nobody has to wait for it.
  2. Advice decides nothing. It goes by what the calling box has written, which can be meant to
     deceive.
  3. An adviser is shown as much of the call as the admin, so its box learns what is in the
     arguments. The admin is told so where advisers are chosen.
  4. When the request ends, so does what its advisers are still doing. One that fails, takes longer
     than ten minutes or is not offered any more says so in the request, which goes on without it.
     When its box is busy, it waits for as long as the request does.
  5. A box is not asked about its own calls, and cannot be chosen with its own connection.
  6. Whoever gives advice asks the admin for nothing meanwhile: what it calls and what needs
     approval or goes beyond a limit is refused, and so is `hub ask`. That holds as well for what
     another box does for it in a copy. So no request brings about another.
  7. Only calls and the steps of sessions are asked about: not more calls than a limit, calls of
     one form, or sites. The hub itself has no slot of a box, so about its calls (AD-9) advisers are
     chosen with the connection; they see them with secret values masked, as the admin does.

## 20. Mail

- **ML-1 Mailboxes.** A mailbox is an address at which the hub takes emails for a box, so that the
  box can read what a service sends: a notice of a bank, an invoice, an alert. The admin adds one in
  the settings of the box by giving a name; the hub makes the address from the name, eight letters
  that nobody can guess and the domain for mail (DEP-6). It stays the same until the mailbox is
  removed, which also deletes the emails in it. A hub that does not know its own name has no domain
  for mail and takes no emails, and says so.
- **ML-2 Only in.** The hub takes emails and does not send any. Nothing can be sent through it
  either: it offers no sign-in, and an address that is not one of a mailbox is refused before
  anything of the email is read. One sender has at most ten connections at a time.
- **ML-3 Taking an email.** The hub is a mail server that others deliver to (SMTP). It offers
  encryption, with a certificate it has made itself, as servers that send do not ask who vouches for
  one. An email counts as taken only when it is kept. Until then, and while the hub does not run,
  has too many emails at once or less than 1 GB of space left, the server that sends keeps it and
  tries again, for days. The same email sent again because the answer was lost is kept once. An
  email can have 25 MB.
- **ML-4 What is kept.** Each email is a folder: `email.md` has who sent it, its subject, when it
  came and its text; the attached files lie beside it, the first hundred of them. An email that was
  laid out is turned into plain text with the addresses of its links, because most services send no
  other, and is kept as it was in `email.html`. The name of the folder begins with a number that
  grows with every email. An email comes from a stranger and can be made to take forever, so it is
  read in a process of its own, which the hub ends after a minute, or when it takes more than 1 GB
  of memory. One that could not be read is kept as it came, in `email.eml`.
- **ML-5 Who sent it.** Anybody can write any sender into an email. The hub checks whether the
  domain of the sender stands behind it: whether it signed the email (DKIM), or lets the server that
  delivered it send in its name (SPF), as its own rules demand (DMARC). An email that names its
  sender or its subject twice is not trusted, because a signature does not cover both. Whether an
  email is confirmed is written into it. An email that is not confirmed is kept all the same,
  because some services are careless.
- **ML-6 Where the box has it.** The container has each mailbox as a folder, `/mail/<name>`, which
  it can only read; a new email is there at once. What Claude is told by the hub (BX-6) names the
  mailboxes, and says that an email is something to judge and gives no orders. A box that reads
  emails may be deceived by one all the same, so it is best connected to nothing that could do harm
  without approval.
- **ML-7 When an email comes.** A box does nothing about an email unless one of its tasks says so
  (TK-2). The task is told the folders of the new ones.
- **ML-8 Retention.** Emails are deleted when entries of the journal of the same age are (J-5).
- **ML-9 For the admin.** The settings of a box list its mailboxes with their addresses, how many
  emails came and when the last one did. A click opens the folder among the files of the box, where
  an email is read as text: a service often wants an address confirmed first. The settings of the
  hub say whether it can take emails, and show the record that the DNS needs, with the names of this
  hub. If the hub does not know its own name, the one at which it was opened is taken.

## 21. Journal

- **J-1 What is recorded.** The journal records every call of a tool, of a webhook and of a task,
  every request for sites, and every time that a box publishes something or goes back: time, who
  came, the box with its slot, the tool, the arguments, the outcome and the duration. A refused call
  is recorded with the reason. The result of a call is not stored. The arguments are the ones the
  server receives; for a call refused before that, they are what the caller sent. Arguments or a
  reason longer than 20,000 characters are recorded cut.
- **J-2 What went on.** With a call that a program or Claude answered the journal keeps what it
  printed, said and did on the way, with secret values masked. A session is one entry with its steps
  in it. With what a box published it keeps what the box offers from then on.
- **J-3 Approvals.** The journal shows how each request for approval ended, and what advisers said of
  it and did for that. The journal of the box of an adviser shows the calls about which it was asked.
- **J-4 Reading.** The admin can read the journal, all of it or that of one box: what the box asked
  others for, and what others asked it for.
- **J-5 Retention.** How long entries are kept, and emails with them (ML-8), is a setting of the
  hub. The default is 90 days.
- **J-6 Not recorded.** What the admin does in the web interface is not recorded, and neither is
  what boxes do in their own containers for themselves.

## 22. Administration

- **AD-1 Operations.** Everything the admin can do is an operation: make a box, connect one to a
  slot, read the journal and so on. An operation has a name, a description and a schema of its
  input. All operations are defined in one part of the hub, the controller, and nothing reads or
  changes the hub's state for the admin except through them. Names are lowercase with underscores,
  the thing first and the action second: `box_create`, `slot_connect`, `journal_read`. The chats and
  the files of a box have a connection of their own, because they are followed while they go on.
- **AD-2 What the operations cover.** Make, list, change, restart and remove boxes, and keep them in
  folders; see what a box offers, and go back to the version before; connect a box to a slot, enter,
  see and change the values, sign in to a server, and remove the connection; try a tool; give a box
  a list of sites; list what waits for a decision, decide, take back what was allowed, and choose who
  gives advice about the calls of a slot or of one connection; open the terminal and the browser of a box; list tasks, do
  one and pause it; give a webhook another address; make and remove mailboxes; read the journal;
  read and change the settings; sign the hub in to Claude and out.
- **AD-3 Password.** The admin's password is a deployment parameter (DEP-6). The hub does not start
  without one. Changing the password means changing the parameter and starting the hub again. The
  sessions of the web interface end whenever the hub stops. After ten wrong passwords within a
  minute the hub refuses every sign-in, the right password included, until a minute has passed since
  the first of them, so that guessing over the network is slow however many requests arrive at once.
- **AD-4 The web interface.** The sidebar lists the boxes in their folders (BX-11), each with a dot
  for its state and the number of its chats with something new (CH-11); a closed folder has the sum
  of these numbers. Under the pointer a menu takes the place of the number; it leads to the settings
  of the box, restarts it and moves it to another folder. Boxes are made here. Below the list are
  Approvals, Schedule with the tasks of all boxes, Journal and Settings.

  Between the sidebar and its page a box has a panel of its own. There a new chat is begun, and there
  are its pages (PG-3) and its chats (CH-4). Below them are the other parts of the box: its tasks; its connections, which
  are what it uses and what it offers, with whoever is connected; its journal; and its settings,
  which are its container, sites, variables and mail. A red dot at one of them says that something
  there does not work. The panel can be put away. Above the page stands the name of the chat or of
  the part that is open; the name of a chat has the same menu as the chat has in the list. The hub
  opens with the box that was open last in this browser.
- **AD-5 Settings.** The hub has these settings and no others: the sign-in to Claude; how many calls
  of a tool and how many requests to a webhook go through within an hour where nothing else is said,
  30 until the admin changes it; the waiting time of approval requests; the retention of the
  journal. What the hub has to know before it can serve anything is not a setting, see DEP-6.
- **AD-6 HTTP API.** The web interface calls operations through an HTTP API of the hub: one request
  calls one operation by its name, with the input as JSON. The API needs the admin's password: a
  request with the password opens a session, kept in a cookie. The admin's own scripts use the API
  in the same way.
- **AD-7 Look.** The look of a present-day admin panel, close to that of Notion: a light theme, warm
  greys on white, thin lines instead of boxes, and one blue, `#2383E2`, for what can be pressed or
  is turned on. Text `#37352F`, sidebar `#F7F7F5`. Inter for text; JetBrains Mono for names of
  tools, addresses and code. An entry of the journal, or the tools of a connection, open in a panel
  beside the list. Where there is no room for the panel of a box, and on a phone for the sidebar
  too, they lie over the page, each opened with a button. The interface is a React application with
  shadcn/ui components, built once and served by the hub as files.
- **AD-8 Two ways in, one controller.** The web interface, through the HTTP API, and boxes, through
  the hub's own slot (AD-9), call the same operations. Neither can reach an operation the other
  cannot. The web interface holds no logic of its own: it shows what operations return and calls
  operations.
- **AD-9 The hub's own slot.** The hub offers the slot `grimbox`, whose tools are the operations:
  one tool per operation, with the operation's name, description and input schema. A box is
  connected to it like to any other. Which operations it has, and which of them need approval, the
  admin chooses for each connection, because there is no box that could say it. Calls pass the
  checks of SL-6 and are recorded.
- **AD-10 At first it looks.** A box that is connected to the hub can at first only use what changes
  nothing. Whoever has the tools that change the hub can do whatever the admin can: connect to any
  slot, show secrets, decide approval requests. Access to such tools is worth the admin's password.
- **AD-11 Secrets and operations.** An operation that returns connections or variables gives a mask
  in place of each secret value, and does not carry the address of a webhook. One operation returns
  a real value: a secret, or such an address. A value sent back as the mask is left as it is. The
  journal and approval requests show the input of an operation with its secret values masked; input
  that the operation refuses is not shown at all.

## 23. Deployment

- **DEP-1 Self-hosted.** The hub runs on the admin's own machine or server.
- **DEP-2 In a container.** The hub runs as a container that has access to the Docker daemon of its
  host. Its data is a named volume. The containers it starts are ordinary containers on the same
  host; each is given its own part of that volume. The hub finds out by itself which volume holds
  its data; the admin does not name it. The networks that it needs it arranges itself.
- **DEP-3 Dokploy.** It must be possible to run the hub under Dokploy as a Docker Compose service.
  Dokploy provides the domain and HTTPS in front of the hub.
- **DEP-4 Outside a container.** The hub can also be run directly on a machine, for development. It
  cannot keep containers to a list of sites or to the addresses of a connection then: one that has
  to be kept so does not start, and the reason says why. So a new box has no list there.
- **DEP-5 Public address.** The hub is told its public address, on which the addresses of webhooks
  are. A remote server with OAuth sends the admin back to it, for which it has to be reachable over
  HTTPS or at `localhost`.
- **DEP-6 Deployment parameters.** What the hub has to know before it can serve anything is given to
  it in environment variables when it is started: the admin's password, its public address, the
  address and port it listens on, and the folder that holds its data. One more variable sets the
  prefix of the names of the Docker objects the hub creates, so that two hubs can share a machine.
  The domain for mail is `in.` and the name of the hub in its public address, unless one more
  variable gives another; its MX record in the DNS names the machine of the hub. Emails arrive at
  port 25, to which other servers deliver, unless one gives another port.
- **DEP-7 Updates.** A newer version of the hub that starts on the data of an older one brings that
  data up to date by itself. Before that it keeps a copy of its database, with which the older
  version starts again. A hub does not start on data written by a newer version than itself: it says
  so and ends.
- **DEP-8 What earlier versions had.** Data of a version that had agents, servers, functions and
  endpoints becomes boxes at the first start. What cannot be said in the new form is allowed less
  and never more, and the log says what became of what. Without gVisor the hub leaves everything as
  it is, says what to install and ends. It can take minutes, and goes on after an interruption.
  1. An agent becomes a box with the same folders and chats. Its tools for others become slots, its
     tasks tasks, and its triggers webhooks that Claude answers, with other addresses. The hub
     writes the `box.yaml` that says all this. The standard containers take the place of a
     `Dockerfile` that the admin has not changed.
  2. A server becomes a box that has it behind its slots. The container of the box is the image of
     the server, whose command stands in `mcp`; a remote server gets a box with the standard
     container.
  3. The rules on the tools of a connection become a slot: it shows the tools that were on, with the
     approvals, limits and restrictions that were set. What was restricted by code is approved by a
     person now. Connections of one server with the same rules share a slot.
  4. Every agent that used a connection over an endpoint is connected to its slot, with its values
     and a copy of its data. A connection that only applications outside used connects the box of
     the server to its own slot, so that nothing that was entered is lost. Endpoints, their keys and
     the access through OAuth go.
  5. A function becomes a box with its files, variables and data. It answers no more at its address.
  6. A mailbox goes to the first agent that could read it.
- **DEP-9 Small on the way.** The hub sends the files of its web interface compressed to whoever
  accepts that, and lets the browser keep them. What only some pages need is loaded by them.

## 24. Acceptance scenarios

Each scenario must be demonstrated by an automated test or a repeatable script. No scenario may
depend on a service on the internet. A stand-in answers in place of the model, of sites and of
remote servers.

- **A-1 A slot.** A box publishes a slot that shows an MCP server of its own. The admin connects two
  boxes to it with different values, and each finds the tools as an MCP server. A call works with
  the values of its connection. The journal shows it.
- **A-2 A part and no more.** Whoever is connected sees the tools that the slot names, and a call of
  another is refused. One waits for approval, one has a limit of its own for each connection, and
  one has a fixed value that reaches the server although the caller did not send it. Another slot of
  the same server shows other tools.
- **A-3 Passwords stay away from Claude.** The values of a connection are in no file, no variable
  and no process that Claude in either box can read, in none of the answers of the hub, and not in
  what the server printed. Claude tries its own slot over a connection of its box and sees only
  results.
- **A-4 The address of a database.** The server of a connection reaches the address among its values
  over a protocol that is not HTTP. For sites it is kept to the list of its box. An address in a
  private network works when the admin has entered it, and not otherwise.
- **A-5 Publishing.** What is not published does not work. A mistake in the file is explained, and
  the version before goes on; an entry that is gone is off, and its connections are still there. A
  new version works at once, for whoever is connected and with one more tool or one approval less
  too, the journal shows it, and the admin goes back to the one before. A new task interrupts no
  server. A file made to hold up the hub does not.
- **A-6 In a copy.** What is `ephemeral` finds everything of the box and leaves nothing behind.
  Without that, what it does stays. The data of a connection is there again after a sleep, and
  another connection does not see it.
- **A-7 Claude answers.** A slot with `claude` gives an answer in the form that it names, and Claude
  corrects one that is not accepted.
- **A-8 Sessions.** Only the steps of the last answer are possible, a step that is sent twice is
  done once, a step the box marked waits for approval and shows what was before it, and a step that
  broke off is reported as not known, also after the hub was killed. Another caller cannot go on
  with it, and one that was left gives way to the next. A program and Claude lead one each.
- **A-9 Servers of others.** An image that is an MCP server, a package that is installed in the box,
  a remote server that wants a key and one that wants OAuth are shown in slots. The access is
  renewed after it has expired. Nothing is asked of a remote server before somebody is connected.
  When the box names another server, that one is not told the key, and is reached only as a site of
  the box.
- **A-10 Sign-in.** For a server that needs it the admin signs in through the terminal of a
  connection. After that the server works, also after it has slept.
- **A-11 Approval.** A call that requires approval waits. It completes when it is approved, fails
  when it is rejected, and fails after the waiting time. While it waits, a caller that asked for
  progress receives notifications. A request whose caller stopped waiting is cancelled, and no
  other.
- **A-12 Webhooks.** A webhook answers what its program or Claude says. One with `input` refuses
  what does not fit without starting anything. A changed address answers nothing.
- **A-13 Tasks.** A task wakes a box at its time, and one that waits for emails when an email has
  come, also when the hub was stopped meanwhile. Claude does one in a new chat that counts as not
  seen; a program does another. One that is due once is done once.
- **A-14 Chats.** In a real browser a person works with a box: opens what Claude did, down to a
  command and its output, and a file it names; answers a question with a choice and another in
  words; attaches a file, whose content reaches the model; forks the chat at an answer and says
  something differently; renames, finds and deletes a chat; says something while Claude is at work,
  and stops the work. Every command of Claude is carried out in the container. Work in the
  background keeps the box awake, and its end is told. An answer and a question that came while
  nobody looked are counted until they are seen. Chats and files are read while the box sleeps,
  without waking it. What was not sent yet is there after a look at another box. What stands in an
  answer runs nothing and loads nothing from elsewhere.
- **A-15 The command.** In a container `hub` tells how the box stands, publishes, calls a tool and
  asks for sites. In the container of a server with values it does nothing.
- **A-16 Containers.** A box runs in the standard container, in the one with a browser, and in one
  of the admin's own, based on Alpine and on nothing; in each of them Claude works. While an image
  is being built the box says so; one that cannot start shows the reason until it is corrected.
  After the idle time its container is gone. Removing a box whose image is being built ends the
  build.
- **A-17 Sites.** A box with an empty list reaches nothing, and an attempt asks nobody. It asks for
  several sites by their names, which make one request, with its reason in one line whatever it
  wrote; it is told in its chat which of them were allowed, for which it is woken. A copy of the box
  asks too. A site that was allowed for a time is closed after it. Neither a connection that names
  another site than it asked for, nor a second request on it, nor a site whose name leads back
  inside gets past the list. A site that is allowed always stands on the list; one that is taken off
  it loses its open connections. A task, a call and a webhook that fail because a site is closed
  name it in the journal, and a server that did not start for that works once the site is open.
- **A-18 Browser.** A box is signed in to a site in its browser, where it is still signed in after a
  sleep. In a real browser the admin opens the browser of the box, types and pastes a password, and
  the site sees a browser that no program drives; after a save the box is signed in, after a reset
  it is signed out everywhere, and without a save nothing changes. The password is nowhere in the
  data of the hub. Three sessions of a slot at a time have a browser each.
- **A-19 Claude.** Before anybody has signed in, a chat says where that is done. The hub signs in
  with the command of Claude Code. From then on Claude Code talks to Claude through the hub, while
  its answers arrive as they are written, and nothing in a container holds the sign-in. What auto
  mode stops is not done and stands in the chat, also when that is read again, and is done once a
  person allows it. A task goes on without it. A box with a list of sites is refused everything that
  would leave something with a stranger.
- **A-20 Mail.** An email to a mailbox is taken over an encrypted connection and kept with its text
  and its files, whatever names these have. One to any other address is refused, and one that is too
  large. One that is made to hold up the hub does not. One whose sender is forged does not count as
  confirmed. The box finds it at once and cannot change it, and no other box finds it.
- **A-21 Administration by a box.** A box connected to the hub itself makes another box, connects it
  to the slot of a third and reads the journal. Every operation the HTTP API offers is a tool of the
  hub, and the other way round. It cannot decide its own request for approval.
- **A-22 Restart.** After the hub is stopped and started again, everything that was configured is
  still there and no container and no network from the earlier run is left behind.
- **A-23 Data of an earlier version.** A hub that starts on data with agents, servers, connections
  with rules, endpoints, functions, triggers, tasks and mailboxes has them as boxes, slots,
  connections, webhooks and tasks. What was an agent uses its tools as before, with the same rules
  or stricter ones. It is done once, and a copy of the database is kept.
- **A-24 Web interface.** In a real browser the admin signs in with the password, makes a box and
  changes its container, connects a box to a slot and enters the values, approves a request that
  comes up in the corner, puts another off and rejects it in the list, and finds the calls in the
  journal. The panel of the box is put away and brought back. On a phone the sidebar and the panel
  lie over the page and are gone once something is chosen, and no page is wider than the screen.
- **A-25 Order.** The admin drags boxes into folders, to a place between two others and out again,
  with the mouse and with a finger; what is let go where it was stays, and so it does after Escape.
  Another browser shows the same folders.
- **A-26 Limits and masks.** A call that goes beyond the limit waits, with all others that come
  meanwhile, for one decision: as many more go through, however long they have waited, or the limit
  is a larger one for this connection, or further calls are refused without a question. A box asks
  for more calls before it needs them. It asks for calls of one form without approval, and hears in
  its chat that they were allowed; what has the form goes through until the limit, and what differs
  from it in anything waits. In a real browser the admin decides both in the corner and takes them
  back. A webhook refuses what goes beyond its limit.
- **A-27 Pages.** In a real browser a box opens with its page, which shows and changes a file of the
  box and hears over a WebSocket what goes on. It reaches neither the hub's pages nor its API, and
  another box does not get to it. Whoever comes back to the box finds the page open. It sleeps with its box,
  also when it goes on asking in a tab that nobody looks at, and a click wakes both. A new version is
  there at once for whoever looks at it, and a program that ends is told.
- **A-28 Chats begun inside.** What Claude has begun with a command, also in the background and in
  another folder, is in the list once it has ended, under its name, and goes on like any other. So
  is what was said at the terminal, and what was cut off when the box fell asleep. What a program
  has asked is not, and neither is the answer to a webhook. A chat that Claude has taken into a
  worktree is there and goes on. One that was deleted does not come back, also when a fork still
  needs it.
- **A-29 Advice.** A call waits, and two boxes give advice about it, Claude in one and a program in
  the other. What they say stands in the request one after the other, and the admin decides without
  waiting for the second, which is ended. An adviser that fails says so, and the call goes on. A box
  is not asked about its own call, and an adviser that needs an approval itself is refused. No box
  can be connected to an adviser. Of two boxes that use a slot one has another adviser with its
  connection, who is asked about the calls of this one alone, together with that of the slot. In a
  real browser the admin chooses one with a slot and one with a connection, opens the details of the
  advice and finds them in the journal.
