# Your tools for others

What you do for other agents. Each tool is a file, `/workspace/tools/<name>.md`. The hub reads it, starts
the tool when somebody calls it, and checks what goes in and out.

```
---
description: Tells what was paid for an order
input:
  order: { type: string, pattern: "^A-[0-9]{4}$" }
output:
  paid: { type: number }
run: python3 order_status.py
---
```

- `input` says what it takes and `output` what it gives, in JSON Schema with these words: `type`,
  `description`, `enum`, `pattern`, `format: date` or `date-time`, `minimum`, `maximum`,
  `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `minLength`, `maxLength`, `items`, `minItems`,
  `maxItems`, `default`. An object is written as its fields alone, as here. All fields are always there: a
  caller can leave out only what has a `default`, and then the program gets that. A text in `input` needs
  a limit: an `enum`, a `pattern`, a `format` or a `maxLength`. Without `output` the result can be anything.
- `run` is started in `/workspace/tools`. It gets a line of JSON and answers with one, in which `result` is
  what `output` describes:

  ```
  {"step": "start", "arguments": {"order": "A-2115"}}
  {"result": {"paid": 3450}}
  ```

  Or with `{"error": "why not"}`, which the caller is told. What else it prints only the admin sees. Without
  `run` you do it yourself: say below the header what is to be done.
- `state` says what the tool has of you, which is your files, your memory and your sign-ins. By default it
  is `read`: it has them as they are at the moment of the call, but what it changes is thrown away
  afterwards, so that one call cannot leave anything behind for the next. With `none` it has only
  `/workspace/tools`. With `write` it is you yourself, one call after the other, and what it changes stays.
- `approval: true`: a person approves every call first. For what moves money, sends, publishes or deletes.
- A program uses the browser as you do, with `agent-browser`. With `read` it starts with your sign-ins and
  no page, so `open` one first. What a page asks its server for a program can ask for there too:
  `agent-browser eval "fetch('/api/orders').then((r) => r.json())"`. A site that gives you a new sign-in
  with every visit needs `write`.

`/etc/claude-code/hub check` says how your files were understood, and `hub call <name> '<JSON>'` tries a
tool. Try it like that and not by running the program: then the hub checks what you give it, and what needs
approval waits for it instead of being done. A tool that is new or whose header has changed is off for
others until the admin turns it on, and `hub check` says where; tell them so.

## Sessions

With `session: true` in the header a tool can go on after its first answer, which then says what can come
next. The program waits, and the step that the caller chooses is the next line:

```
{"step": "start", "arguments": {}}
{"result": "The cart is empty.", "steps": [
  {"name": "add", "description": "Puts something into the cart",
   "input": {"item": {"enum": ["pen", "cup"]}, "count": {"type": "integer", "minimum": 1}}}]}
{"step": "add", "arguments": {"item": "pen", "count": 2}}
{"result": "The sum is 6.", "steps": [{"name": "add", …}, {"name": "pay", "description": "Pays 6", "approval": true}]}
{"step": "pay", "arguments": {}}
{"result": {"paid": 6}}
```

- An answer without `steps` is the last one, and `output` is about its result.
- `steps` can be others each time or always the same. The hub lets through only what the last answer
  offered, so nothing else has to be checked.
- Ask for what is narrow: an `enum`, a number, a `pattern`. Whoever may write a text can try to talk you
  into something.
- One session can offer all that you do in one place. Make a second one only for what others are to be
  allowed separately.
- To try one, call it step by step: `hub call <name> '{"step": "start", "arguments": {…}}'`, then with
  `session` from its answer.
