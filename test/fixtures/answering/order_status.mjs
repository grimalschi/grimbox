// Answers once. What it says beside that is for the admin.
let given = '';
for await (const part of process.stdin) given += part;
const { order, currency } = JSON.parse(given);
console.error(`looking for ${order}`);
if (order === 'A-0000') {
  console.log('There is no such order.');
  process.exitCode = 1;
} else console.log(JSON.stringify({ paid: order === 'A-9999' ? 'much' : Number(order.slice(2)), currency }));
