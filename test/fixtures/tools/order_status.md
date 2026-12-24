---
description: Tells what was paid for an order
input:
  order: { type: string, pattern: "^A-[0-9]{4}$" }
  currency: { enum: [RUB, EUR], default: RUB }
output:
  paid: { type: number }
  currency: { type: string }
run: node order_status.mjs
---
