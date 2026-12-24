---
description: Lists the latest payments
input:
  most: { type: integer, minimum: 1, default: 2 }
output:
  type: array
  items:
    order: { type: string }
    paid: { type: number }
run: node payments.mjs
approval: true
---
