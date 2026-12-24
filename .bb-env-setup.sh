#!/usr/bin/env bash
# bb runs this in every new worktree. One whose hub does not start is opened all the same.
node dev/worktree.ts up || echo 'This worktree has no hub yet: node dev/worktree.ts up' >&2
