# The interface as it is

A messenger: a list of chats with Claude Code and the chat that is open, with the files of the
agent beside it. This file tells what is where; keep it true when you change something.

- `server.ts` is the server. It keeps the list of chats, starts them, and passes on what is said.
- `chat.ts` is a chat that is going on: a process of its own for each, which runs Claude Code
  through the Agent SDK. It ends a minute after nobody needs it; the next message starts it again.
- `item.ts` says what a page shows of a chat, a list of items, and `messages.ts` makes them from
  the messages of Claude Code, just said or saved.
- `tasks.ts` reads the tasks in `../tasks` and says what is due; `server.ts` does them in chats.
- `triggers.ts` answers programs that call a trigger. The chats of these are found with the search.
- `sign-in.ts` signs the agent in to Claude from the page.
- `page/` is the page, in React and TypeScript. The server puts it together at its start, so there
  is nothing to build. `state.ts` is what the page knows and its connection to the server;
  `list.tsx`, `talk.tsx`, `write.tsx`, `tasks.tsx` and `files.tsx` are what one sees; `style.css` is
  how it looks.
  Some browsers keep nothing of the page, so all of it is loaded each time: `index.html` asks for the
  chat before the rest is there, and what is large and seldom needed is better loaded later.

What is chosen in the page, such as the model, is remembered in `~/.config/interface.json`. What
people attach is put into `~/uploads`, and the message names the files.

A change of `chat.ts` or `messages.ts` reaches a chat that is going on only when it is started the
next time.
