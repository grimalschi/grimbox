// Answers once. It also prints what is no answer.
process.stdin.once('data', (line) => {
  const { step, arguments: { order, currency } } = JSON.parse(line);
  console.log(`looking for ${order}`);
  if (order === 'A-0000') console.log(JSON.stringify({ error: 'There is no such order.' }));
  else console.log(JSON.stringify({ result: { paid: order === 'A-9999' ? 'much' : Number(order.slice(2)), currency: step === 'start' && currency } }));
});
