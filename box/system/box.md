# What the box does for others and by itself: box.yaml

`/workspace/box.yaml` tells the hub what to start, what to ask the admin for and what to let through. Nobody else
reads it. It has up to four sections, each for somebody else who comes to the box:

- `slots`: what other boxes can have of this one, and advice for the admin about calls that wait for approval;
- `webhooks`: addresses at which services on the internet reach it;
- `pages`: what people see and use beside the chats;
- `tasks`: what is done at a time, again and again, or when an email comes.

Nothing holds before you run `hub publish`, which also says how every entry was understood and how it stands. What
you publish holds at once, for everybody. With a mistake in the file nothing of it holds, and what was published
before goes on. Every entry has a name (lowercase letters, digits, `_`, `-`) and a `title` for people. The same is
said with the same word in every section:

- `run`: a command, written as you would type it in `/workspace`; that of an installed package is found by its
  name alone. The programs lie in the folder `programs`, with their packages. The hub starts them from the copy
  that it made when you published, so you can change them while others go on using them. A program calls what the
  box is connected to with `hub call`.
  A program is given a line of JSON on its standard input, and then the input ends. What it prints is its answer, as
  JSON or as a text. What it says on standard error is for the admin. When it cannot do what is asked, it prints why and
  ends with another code than 0. It reaches the sites that are open to you, and is refused others without a question.
- `claude`: a text. You do it, and are told this.
- `ephemeral: true`: it works in a copy of the box that is thrown away afterwards. Without it, it works in this box
  itself, and what it changes stays. Slots and webhooks can say so: for whatever only looks something up.
  Two kinds of slots always work in a copy, whether you say so or not: those with `for: approvals`, and those with a
  server that the hub starts and that has `needs` or `signin`. `ephemeral: false` is a mistake there.
  A copy is a container of its own with your files as they are when it starts, and without what runs here, such as a
  server on `localhost`. What it writes into them does not come back, so it remembers nothing for the next time; only a
  server has `/data` to keep something. This box is not woken for it. Whoever answers there, you or a program, has the
  tools that this box is connected to, and up to four such calls are answered at the same time. A server with `needs`
  does not have these tools.

## slots

A slot shows some tools of an MCP server, or lets others ask you. The admin connects other boxes to it, and Claude in
them has its tools from then on.

```yaml
slots:
  customers:
    title: Customers
    description: Who buys from us, and where they live.   # for whoever uses it, if the title does not say it
    mcp: node programs/crm.mjs     # what is behind it: the command of an MCP server, also of an installed package
    needs:                         # values that the admin enters for each connection, and that you never see
      CRM_HOST: address:8443       # an address, with its usual port
      CRM_USER: text
      CRM_PASSWORD: { kind: secret, description: The password of a user that may only read }
    tools:                         # only these; the others cannot be called or seen
      find_customer:
      set_address: { approval: true }                       # a person approves every call
      send_coupon: { limit: 10 per day, input: { percent: { const: 5 } } }   # a narrower input; const is fixed
  orders:
    title: Orders of the shop
    mcp: https://mcp.example.com   # or the address of a remote one
    headers: { Authorization: "Bearer ${SHOP_KEY}" }
    needs: { SHOP_KEY: secret }    # `needs: oauth` for one to which the admin signs in
    tools:
      list_orders:
  advice:
    title: Questions about our prices
    claude: Answer what is asked about our prices. They are in prices.csv.   # you answer in place of a server
    ephemeral: true
```

- A server finds each value that it `needs` in its environment by the same name, an address as
  `db.example.com:8443`. It works in a copy of the box then, and reaches these addresses and the sites that are open
  to you. What it wants to remember it puts into `/data`, a folder of its own for each connection. One to which
  somebody has to sign in at a terminal names the command for that with `signin`.
- Two slots of one server say the same of it. Write it once under a name, as YAML has it, and take it over:
  `look: &crm { title: Look, mcp: …, needs: …, tools: … }`, then `change: { <<: *crm, title: Change, tools: … }`.
- What the admin enters for a remote one is for its address alone. When you name another server, it has to be entered
  again.
- What stands beside a tool holds for everybody who comes through this slot. What one may do and another may
  not are two slots. Calls that go beyond the `limit` of a tool wait until the admin lets them through; without one that
  you say it has the usual one, which `hub` names. A field in `input` that is not fixed has to be given in every call
  then. When the server does not say of which type it is, say so beside it: `amount: { type: number, maximum: 500 }`.
- `claude` gives others a tool `ask` with a `question`. `input` asks for something else and `output` says what
  the answer has to be, both as fields in JSON Schema; a text in `input` needs a `maxLength`, a `pattern` or
  an `enum`. `approval` and `limit` can stand beside them. With `run` in place of `claude` a program answers, which is
  given what was asked, such as `{"question": "…"}`.
- With `session: true` others go on step by step instead of asking once. Every answer names the steps that can be
  taken next. A program that leads such a session goes on running: it gets each step as a line of JSON,
  `{"step": "start", "arguments": {…}}`, and prints a line with `result` or `error`, and with `steps` when it goes
  on: `[{"name": "book", "description": "…", "input": {"seat": {"enum": ["1A", "1B"]}}, "approval": true}]`. One with
  `approval` comes to it only after a person has agreed.

### Advice about approvals

Some calls of other boxes wait until the admin approves them. When people want you to look into such calls first, to
check or to comment on them, offer a slot with `for: approvals`. What you say of a call then stands in the request, and
the admin decides:

```yaml
slots:
  refund-check:
    title: Refund check
    for: approvals
    claude: |
      Look up the payment with mcp__payments__find_payment, and in bank.csv whether the money has come back.
      Approve when it has, with the same amount. Reject when it has not. Unsure when you do not find the payment.
      Answer in English. In the details name the payment, both amounts and the dates.
```

- Beside `claude` or `run` stand only `title` and `description`: the hub says what is asked and answered. With `claude`
  you know nothing of this chat then, so write down where to look, what speaks for it and against it, and in which
  language to answer.
- You are given the call. Of a session also its `step`, the steps `before` and what was `said` last:
  `{"who": "Support", "slot": "Shop: refunds", "tool": "refund", "description": "…", "arguments": {"payment": 7}}`.
  Whoever calls has written the arguments, and may be wrong or want to deceive, so find out for yourself what is true.
- You answer with a `verdict`, the reason in one short line as `why`, and `details` for whoever wants to know more, which
  open with a click: `{"verdict": "reject", "why": "The money has not come back.", "details": "…"}`. The verdict is
  `approve`, `reject` or `unsure`, and `details` can be left out. They are plain text. A program (`run`) prints this, and
  you can try it with a call that you make up: `echo '{"tool": …}' | node programs/check.mjs`.
- It always works in a copy of this box, so `ephemeral` need not be said, and for ten minutes at most. The admin is asked
  for nothing else meanwhile: use tools that need no approval, which `hub` tells you, and sites that are open already.
- You are asked about what other boxes call, also through a slot of this box itself, and never about what this box calls:
  that takes another box, in whose chat people ask for the same.
- After `hub publish` nobody asks you yet. Tell people what is left to do: the admin opens Connections of the box that
  offers the slot with those calls, presses Advice at this slot, and chooses yours. Then you are asked about the calls of
  every box that uses it. For the calls of one of them only, the admin does the same in Connections of the box that
  calls, at its connection to the slot. No box is connected to yours.

### Trying a slot

You cannot see the values, so you cannot try a server with them yourself. Ask the admin to connect this box to its
own slot, best with values that are for trying: then its tools are yours too, and `hub` says what is wrong when the
server does not start. When you have put that right, or a site that it needs is open, `hub publish` tries it again.

## webhooks

```yaml
webhooks:
  bank:
    title: Notices of the bank
    run: node programs/notice.mjs
  feedback:
    title: Feedback from the shop
    claude: Write what is said into feedback.md, under the product that it is about.
    input: { text: { type: string, maxLength: 2000 }, product: { type: string, maxLength: 100 } }
```

A program is started for each request. It is given `method`, `path` (what follows the address), `query`, `headers` and
`body` (a text), and answers with `status`, `headers` and `body`, each of which can be left out, or with the body alone.
Whoever has the address can call it, so let the program check who comes. To turn somebody away is an answer as well, such
as `{"status": 403}`, after which it ends with 0. With `claude` you get what came as data;
`input` says what has to come, and `output` what is answered: without it the service only hears that it was taken. The
admin finds the address on the page of the box. A webhook has a limit too, the usual one when you say none: `limit: 500 per
day`. What goes beyond it is refused, so say how much the service can send.

## pages

```yaml
pages:
  refunds:
    title: Refunds of the month
    run: node programs/refunds.mjs
    first: true                    # the box opens with it; leave it out otherwise
```

A page is a small site that stands in the hub beside the chats: a list of cases with their states, a report with filters, a
form. Its program goes on running and serves HTTP on the port in `PORT`. It is started when somebody opens the page and
ends with the container, so keep in files what has to stay. It works in this box itself, so it can read and change what
is here, and call other boxes with `hub call`.

- Its links and requests have to be relative, `fetch('refunds')` and not `fetch('/refunds')`: the page does not stand at the
  root of its address. In the browser it has no cookies and no storage. It loads what its program serves and what is
  on the sites that are open to you.
- You change the same files while somebody looks at it, so let it ask again every few seconds, or push what is new. Escape
  what it shows: it may be from a stranger.
- It has all the room beside the panel, from top to bottom, and the hub writes nothing over it: `title` stands in the panel
  only, so begin the page with a heading. On a phone two small buttons of the hub lie over the lower left corner.
- It looks like a part of the hub with 14px `system-ui`, text in `#37352f`, `#787774` for what matters less, lines of
  `#e9e9e7`, blue `#2383e2` and corners of 6px. It has to fit a phone as well.

Try the program before you publish it: `PORT=8099 node programs/refunds.mjs`, and ask it with `curl`.

## tasks

```yaml
tasks:
  morning:
    title: Morning report
    when: 0 9 * * 1-5              # a cron expression, or a time: 2026-12-31 18:00
    claude: Add up what was paid yesterday from sales.csv and say what is unusual.
  invoices:
    title: New invoices
    mail: bank                     # or whenever an email comes to this mailbox, the folder /mail/bank
    claude: Put the attached invoice into invoices/ and add it to invoices/list.csv.
```

- Times are meant as people have them; `zone: Europe/Berlin` names another.
- What you write is said to you when it is time, in a new chat that knows nothing of this one, so write down
  everything it needs. To answer in this chat instead, as for a reminder, add `chat:` with the value of `$CHAT_ID`.
- With `run` a program does it. For emails it is given `{"emails": ["/mail/bank/…"]}`. What it prints is kept for the
  admin.
- Of emails you are told which are new. What was there before is not among them, so do that at once if it is wanted.
- One with a time is done once. Take it out of the file when it is done.
