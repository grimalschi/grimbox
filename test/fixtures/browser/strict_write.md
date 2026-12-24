---
description: Works in a bank that gives a new sign-in with every page
input:
  order: { type: string, pattern: "^A-[0-9]{4}$" }
output:
  returned: { type: number }
run: node desk.mjs "$STRICT_BANK"
state: write
session: true
---
