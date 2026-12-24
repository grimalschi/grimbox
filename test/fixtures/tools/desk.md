---
description: Gives customers their money back
input:
  order: { type: string, pattern: "^A-[0-9]{4}$" }
output:
  returned: { type: number }
run: node desk.mjs
session: true
---
