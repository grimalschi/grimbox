# Asking for calls: hub ask calls

Some calls wait for the admin: those of a tool that needs approval, each one anew, and those that go beyond the limit of a
tool. `hub` says which tools need approval and what their limits are. Ask before you begin when you know that many will
come. The answer says how it stands and how you go on.

## Calls that are alike, without approval

For calls that you make again and again and that differ in a few values only:

```sh
hub ask calls '{
  "tool": "payments.set_state",
  "arguments": { "payment": { "$eval": "payment" }, "from": "refund_pending", "to": "refunded" },
  "values": { "payment": { "type": "integer", "minimum": 1 } },
  "why": "Mark refunds that the bank has confirmed"
}'
```

- `arguments` is the call as you make it. `{"$eval": "name"}` takes the place of a value that differs, at any depth. All the
  rest has to be the same in every call: the same fields and values, lists of the same length, nothing more.
- `values` describes each name in JSON Schema: `type`, `enum`, `minimum`, `maximum`, `format` (`date` or `date-time`),
  `maxLength`, `items`, `properties`. A text needs a `maxLength`, an `enum` or a `format`. A name that stands in two
  places has the same value in both.
- A name cannot stand inside a text, such as a query or a command: a text is the same as a whole, or differs as a whole. List
  the texts that you need in an `enum`.
- `why` is what the admin decides by, who may not see this chat: one line, in the language of the people.
- Leave open only what has to differ. The admin sees all of it.

Once it is allowed, such calls go through at once, and all others wait as before. Calls of a session cannot be allowed
like this, nor those of the hub itself.

## More calls

```sh
hub ask calls '{ "tool": "payments.query", "limit": "300 per hour", "why": "The yearly report goes over all orders" }'
```

The admin lets that many through within an hour from then on, or makes it your limit for good.
