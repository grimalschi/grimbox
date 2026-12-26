// What it gives is a list.
process.stdin.once('data', (line) => {
  const { most } = JSON.parse(line).arguments;
  console.log(JSON.stringify({ result: [2115, 2116, 2117].slice(0, most).map((paid) => ({ order: `A-${paid}`, paid })) }));
});
