# What the hub brings into the container of every box, whatever that is made from: Claude Code, a shell that it
# works with, and the usual commands for a container that has none.
FROM node:24-alpine
RUN apk add --no-cache bash busybox-static setpriv \
  && npm install -g @anthropic-ai/claude-code@2.1.354 && npm cache clean --force
COPY lend.mjs /
RUN node /lend.mjs
