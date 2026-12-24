// A session in the browser of the agent, which is signed in to a bank. Each answer offers what can be
// done on the page that is open. It tells the numbers of the page and not the texts, because payers
// have written them.
import { execFileSync } from 'node:child_process';
import readline from 'node:readline';

const [bank] = process.argv.slice(2);
const browser = (...args) => execFileSync('agent-browser', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const page = (code) => JSON.parse(browser('eval', code));
const left = () => Number(page('document.querySelector("#left").textContent'));
let order;
let returned = 0;

const now = () => ({
  result: `${left()} of ${order} can be returned.`,
  steps: [
    { name: 'refund', description: `Returns money for ${order}`, input: { amount: { type: 'number', exclusiveMinimum: 0, maximum: left() } }, approval: true },
    { name: 'where', description: 'Tells which page is open' },
    { name: 'finish', description: 'Ends the work on this order' },
  ],
});
const steps = {
  start(asked) {
    order = asked.order;
    browser('open', `${bank}/in?q=${order}`);
    if (page('location.pathname') === '/login') return { error: 'The agent is not signed in to the bank.' };
    if (!page('!!document.querySelector("li a")')) return { error: 'There is no such order.' };
    browser('click', 'li a');
    browser('wait', '#left');
    return now();
  },
  refund({ amount }) {
    browser('click', '#refund');
    browser('fill', 'input[name=amount]', String(amount));
    browser('click', 'dialog button');
    browser('wait', '#said');
    returned += amount;
    browser('open', `${bank}/in/${order}`);
    return now();
  },
  where: () => ({ ...now(), result: page('location.pathname') }),
  finish: () => ({ result: { returned } }),
};

for await (const line of readline.createInterface({ input: process.stdin })) {
  const { step, arguments: given } = JSON.parse(line);
  console.log(JSON.stringify(steps[step](given)));
}
