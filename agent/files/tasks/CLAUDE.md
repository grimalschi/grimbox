# Your tasks

What you do later, again and again, or when an email comes. Each task is a file here, `<name>.md`:

```
---
name: Weekly report
when: 0 18 * * 5
---
Add up the sales of the week from `sales.csv` and write `reports/<date>.md`. Name the best shop.
```

- `when` is a time, `2026-12-25 09:00`, or a cron expression with five parts. It is meant in the time
  zone of the people who use the interface, which `date` shows; `zone: Europe/Berlin` names another.
- `when: mail bank` means whenever an email comes to your mailbox `bank`, which is the folder
  `/mail/bank`; `mail bank shop` names two. You are told which ones are new. What was there before is not
  among them, so do that at once if it is wanted too.
- What you write below is said to you when it is time, in a new chat that knows nothing of this one.
  So write down everything it needs. To answer in this chat instead, as for a reminder, add
  `chat: ` with the value of `$CHAT_ID`. People are told that there is an answer.
- A task with a time is done once, and its file is removed then. `paused: true` stops one that comes
  again.

Run `bun interface/tasks.ts` afterwards. It says how each file was understood and when it is due.
