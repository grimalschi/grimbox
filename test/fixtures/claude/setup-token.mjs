#!/usr/bin/env node
// Stands in for `claude setup-token` while the hub signs in to Claude: it prints what that prints, with the
// marks of a terminal in it. Any code with a # in it is right, unless it says otherwise, and the token
// is made of what stands before that.
const say = (...lines) => process.stdout.write(lines.map((line) => `${line}\r\r\n`).join(''));
// Claude Code moves the cursor on where another program would print a space.
const words = (text, at = 2) => text.split(' ').map((word) => { const placed = `\x1b[${at}G${word}`; at += word.length + 1; return placed; }).join('');
const address = `https://claude.ai/oauth/authorize?code=true&state=${process.pid}${Date.now()}`;
// Before it asks for something, so that nothing typed at once is lost.
process.stdin.setRawMode(true).setEncoding('utf8');
say('', words("Browser didn't open? Use the URL below to sign in"), '', `\x1b]8;id=1;${address}\x07\x1b[2m${address}\x1b[22m\x1b]8;;\x07`, '', words('Paste code here if prompted'), `${words('>')}\x1b[7m \x1b[27m`);

let typed = '';
process.stdin.on('data', (text) => {
  // Several signs at once count as pasted: they are shown, and an Enter among them is none.
  if (text !== '\r') { typed += text.replaceAll('\r', ''); process.stdout.write('*'.repeat(text.length)); return; }
  const code = typed;
  typed = '';
  if (!code.includes('#')) return say(`\x1b[2G\x1b[95m✘${words("That doesn't look like the full code.", 4)}\x1b[39m`, words('Copy all of it, including the # in the middle.', 4));
  say(`\x1b[2G· ${words('Finishing sign-in…', 4)}`);
  if (code.startsWith('wrong')) return say("\x1b[2G\x1b[95m✘\x1b[4GOAuth error: That code wasn't accepted.\x1b[39m", '', words('Press Enter to retry'));
  say(' \x1b[32m✔ Long-lived authentication token created\x1b[39m', '', ' Your OAuth token (valid for 1 year):', '', `\x1b[93msk-ant-oat01-${code.split('#')[0]}\x1b[39m`, '', " \x1b[2mStore this token securely. You won't be able to see it again.\x1b[22m", '');
  process.exit();
});
