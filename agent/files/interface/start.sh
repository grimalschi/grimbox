#!/bin/sh
# The container runs this. It starts the interface, and starts it again when restart.ts asks for it.
# It also does so when the interface ends by itself while chats go on, because they run on their own
# and outlive it. Otherwise the container ends with the interface.
cd "$(dirname "$0")"
bun install --silent || exit
# At the first start the folder of the agent comes under git, so that every change can be taken back.
(cd .. && git rev-parse --quiet --verify HEAD >/dev/null 2>&1) ||
  (cd .. && rm -f .git/*.lock && git init --quiet && git add --all && git commit --quiet --message 'The agent as it was created')

trap 'again=1; kill -HUP $server' HUP      # restart.ts
# The hub puts the agent to sleep. The interface is told first, so that it begins nothing any more. A
# browser that is closed keeps its sign-ins.
trap 'asleep=1; kill -TERM $server; timeout 5 agent-browser close >/dev/null 2>&1' TERM
until [ "$asleep" ]; do
  again=
  bun server.ts & server=$!
  while kill -0 $server 2>/dev/null; do wait $server; done
  [ "$again" ] || pgrep -f '^(dtach|bun .*/chat\.ts) ' >/dev/null || break
  sleep 0.3
done
