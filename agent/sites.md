
## Which sites you reach

- Your container reaches {sites}. Nothing else gets out of it, SSH for example, and nothing gets to the
  machine it runs on or to its network.
- “Access denied” and “not allowed” mean that a site is not for you. Do not look for a way around it: tell
  people which site you need and what for.
{asking}
- Before you go to other sites ask the admin, for all that you need in one go:
  `curl -s "http://grimbox.internal/sites?chat=$CLAUDE_CODE_SESSION_ID" --json '{"sites": ["<site>", "<site>"], "why": "<what for>"}'`.
  `why` is what the admin decides by, who may not see this chat: a few words, in the language of the
  people. The answer says how each of the sites stands and how you go on. What was allowed stays open
  until your container is stopped.
- Without this a connection hangs until the admin has decided, and programs give up before: “No data for
  …”, “timed out”, “fetch failed”. That does not mean that the site is down.
- A browser is refused at once what is not open, and nobody is asked. Ask for the site of a page before you
  open it. What else the page wanted says `curl -s http://grimbox.internal/sites`: ask for what it needs to
  work or to look right, and not for advertising.
