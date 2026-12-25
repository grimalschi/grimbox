# Your interface

What people see of you: a web page and its server, `server.ts`, which runs under Bun. It can become
anything that a web server can serve. What it is now, and what is where, is in `README.md`.

## Changing it

1. Change the files. The interface that is running does not notice. What takes longer is made in a
   copy, `git worktree add ~/next`, because the next container starts what lies here.
2. Run `bun restart.ts` in this folder. It tries the changed interface beside the running one. If
   it does not work, it says why and leaves the running one alone. Otherwise it restarts the
   interface, and prints what goes wrong in the pages that are open. Chats go on meanwhile, the one
   you do this in too.
3. It does not try what happens when somebody uses the page. For that, start your own with
   `PORT=8081 bun server.ts` and ask it with curl. You do not see the page, so ask the person
   whether it looks as it should.
4. Commit it when it works. `git revert` and a restart take it back.

What goes wrong later is in `/tmp/interface.log`. When no chat can be opened any more, the admin of
the hub can open a terminal with you in your settings. There, and in a copy, `bun restart.ts` only
says whether the interface works.

## What a changed server or a new page has to keep to

- It listens on the port given in `PORT`. Inside the container it is at
  `http://localhost:$INTERFACE_PORT/`. `start.sh` installs the packages in `package.json` and
  starts it.
- Addresses in its pages are relative, `fetch('list')` and not `fetch('/list')`: it does not stand
  at the root of the hub's address.
- Its pages have no cookies and no storage in the browser. What has to be remembered, the server
  writes to a file.
- Other containers on the machine can reach it. It answers only the hub, which sends the value of
  `GRIMBOX_SECRET` in the header `X-Grimbox-Secret`, and what asks from inside the container, but
  not a page from elsewhere, whose requests name another `Origin`.
- When people go to another page of the hub, yours stays open for half a minute, hidden. The hub tells it
  with `postMessage`: `{hidden: true}`, and `{hidden: false}` when it has been loaded and when they are
  back. A page that answers `{understood: true}` to `parent` counts what comes meanwhile as not seen,
  leaves the keyboard alone, and puts the caret back when it is shown again: in some browsers it is lost.
  One that does not answer is closed at once while you are at work.
- Its address is the key to you. Nothing from a stranger, a web page for example, may run at it.
- The hub asks for `/ping`. `{"status": "HealthyBusy"}` keeps you awake; an open page does not.
  `{"status": "Healthy", "unread": 2}` shows a 2 beside your name: that many chats hold something
  nobody has seen. `"schedule": [{"name", "when", "next"}]` tells what is planned, `when` in words.
  The hub shows it, and starts the container at the time in `next`, an ISO date. In place of `next`
  there can be `mail`, a list of mailboxes, and `after`, a number: the hub starts the container when an
  email with a higher number lies in one of them. What is due then is up to the interface: `tasks.ts`
  reads the files in `tasks/` and says it.
- `POST /trigger` comes from the hub when a program calls a trigger of yours, which the admin has made
  in your settings: `{"name", "instruction", "input", "output"}`, where `output` is the JSON Schema of
  the answer. It is answered with `{"output": …}`, or with another status and `{"error": "…"}`.
  `triggers.ts` does this.
- `POST /say` comes from the hub when it has something to say in a chat, for example that the admin has
  allowed a site: `{"chat", "text"}`. It is said to Claude as the next message, whether or not the chat is
  open. Without `text` the hub only asks whether this is possible. It is not in a chat that you do not have
  or in which you answer a program: these get the status 404.
- It starts Claude Code with its own environment, in which Claude Code finds how it is signed in.
- While the hub gives you MCP servers, in `/etc/claude-code/managed-mcp.json`, Claude Code does not
  start with others (`mcpServers`, `--mcp-config`). Tools inside your program work
  (`createSdkMcpServer`).
- `SIGTERM` means that you go to sleep and have a few seconds to save, `SIGHUP` that the interface
  is restarted.
