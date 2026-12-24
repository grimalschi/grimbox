---
description: Works in the bank, looks up the payment for an order and gives money back
input:
  order: { type: string, pattern: "^A-[0-9]{4}$" }
output:
  returned: { type: number }
run: node desk.mjs "$BANK"
session: true
---
