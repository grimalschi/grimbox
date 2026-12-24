# The interface as it is

A list of chats, each of them the console of Claude Code. It is meant as a beginning: small enough
to be read at once and to be changed into anything. This file tells what is where; keep it true
when you change something.

- `index.html` is the page: the list and the console.
- `server.ts` is the server behind it. It keeps the list and runs the consoles, each on its own
  under `dtach`, so that they go on while the interface is restarted.
- `triggers.ts` answers programs that call a trigger.
- `tasks.ts` reads the tasks in `../tasks` and says what is due; `server.ts` does each in a chat.

To show something in place of the console, hide the element `#console`: it leaves the keys, the
focus and copying alone then.
