// The sign-in command: asks for an account and a one-time code in the terminal,
// then keeps the session in /data so the server stays signed in after it sleeps.
import fs from 'node:fs';
import readline from 'node:readline/promises';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log('\x1b[1mMessenger sign-in\x1b[0m');
const account = (await rl.question('Phone number or account name: ')).trim();
const code = String(Math.floor(100000 + Math.random() * 900000));
console.log(`A code was sent to ${account}. (This demo shows it here: \x1b[33m${code}\x1b[0m)`);
for (let attempt = 1; attempt <= 3; attempt++) {
  const given = (await rl.question('Enter the code: ')).trim();
  if (given === code) {
    fs.writeFileSync('/data/session.json', JSON.stringify({ account, at: new Date().toISOString() }));
    console.log('\x1b[32mSigned in.\x1b[0m The session is saved in /data.');
    rl.close();
    process.exit(0);
  }
  console.log('That code is not right.');
}
console.log('Sign-in failed.');
rl.close();
process.exit(1);
