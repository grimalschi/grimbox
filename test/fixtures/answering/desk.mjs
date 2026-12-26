// A session whose steps are others each time. It writes down every refund, so that a test sees how
// often one was made and what is left of it.
import fs from 'node:fs';
import readline from 'node:readline';

const BOOK = '/workspace/book.txt';
let order;
let left = 3450;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { step, arguments: a } = JSON.parse(line);
  const say = (answer) => console.log(JSON.stringify(answer));
  if (step === 'start') order = a.order;
  if (step === 'refund') { fs.appendFileSync(BOOK, `${order} ${a.amount}\n`); left -= a.amount; }
  if (step === 'die') process.exit(3);
  if (step === 'mumble') { say({ steps: 'What?' }); continue; }
  if (step === 'twice') say({ result: 'One.', steps: [{ name: 'close', description: 'Ends it' }] });
  if (step === 'slowly') await new Promise((resolve) => setTimeout(resolve, a.ms));
  if (step === 'read') { say({ result: fs.existsSync(BOOK) ? fs.readFileSync(BOOK, 'utf8') : 'nothing', steps: steps() }); continue; }
  if (step === 'close') say({ result: { returned: 3450 - left } });
  else if (step === 'give_up') say({ error: 'The bank is closed.' });
  else if (step === 'fail') say({ error: 'Not today.', steps: steps() });
  else say({ result: `${left} of ${order} can be returned.`, steps: steps() });
}

function steps() {
  const amount = { type: 'number', exclusiveMinimum: 0, maximum: left };
  return [
    ...(left ? [{ name: 'refund', description: `Returns money for ${order}`, input: { amount }, approval: true }] : []),
    { name: 'slowly', description: 'Takes its time', input: { ms: { type: 'integer' } } },
    ...['read', 'die', 'mumble', 'twice', 'fail', 'give_up', 'close'].map((name) => ({ name, description: name })),
  ];
}
