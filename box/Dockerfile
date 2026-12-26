# The containers for boxes that belong to the hub. What a box needs besides, Claude Code first of all, the hub
# brings into any container.
FROM node:24-slim AS standard
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git jq less openssh-client procps python3 ripgrep unzip \
  && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /uvx /usr/local/bin/
RUN npm install -g bun@1.4.4 && npm cache clean --force
# Claude Code works without asking for permissions, which it refuses to do as root.
RUN usermod --login agent --home /home/agent node && groupmod --new-name agent node
USER agent
# Only /workspace and /home/agent are kept. What is installed with `npm install -g` goes to the second.
ENV HOME=/home/agent \
    PATH=/home/agent/.local/bin:$PATH \
    NPM_CONFIG_PREFIX=/home/agent/.local \
    LANG=C.UTF-8
WORKDIR /workspace

# The same with a browser. It has a window, on a screen that nobody sees, because some sites turn away one
# without. The admin can use it as well: the hub runs it in a container of its own, whose screen tigervnc passes on.
FROM standard AS browser
USER root
RUN curl -fsSLo /tmp/chrome.deb "https://dl.google.com/linux/direct/google-chrome-stable_current_$(dpkg --print-architecture).deb" \
  && apt-get update \
  && apt-get install -y --no-install-recommends /tmp/chrome.deb fonts-liberation fonts-noto-color-emoji fonts-noto-core xauth xvfb \
    matchbox-window-manager tigervnc-standalone-server \
  && rm -rf /tmp/chrome.deb /var/lib/apt/lists/*
# In a container the tools that drive a browser turn its sandbox off. Under gVisor it works, so it stays
# on. A browser that was killed with its container has left a lock, for which it would not start again.
RUN printf '%s\n' '#!/bin/bash' 'for a; do shift; [ "$a" = --no-sandbox ] || set -- "$@" "$a"; done' \
    '[[ $(readlink "$AGENT_BROWSER_PROFILE/SingletonLock") = "$HOSTNAME"-* ]] || rm -f "$AGENT_BROWSER_PROFILE"/Singleton*' \
    'exec google-chrome-stable "$@"' > /usr/local/bin/browser \
  && chmod +x /usr/local/bin/browser
# For everybody, and not into the home of whoever works there, which is a folder of the box.
RUN NPM_CONFIG_PREFIX=/usr/local npm install -g agent-browser@0.45.1 && npm cache clean --force && rm -rf /home/agent/.npm
USER agent
# The browser is one for all chats. Its sign-ins are kept, those too that would end with the browser. They
# are in the files within five seconds, for the copies in which others are answered.
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/local/bin/browser \
    AGENT_BROWSER_HEADED=1 \
    AGENT_BROWSER_PROFILE=/home/agent/.config/browser \
    AGENT_BROWSER_SESSION=main \
    AGENT_BROWSER_RESTORE=main \
    AGENT_BROWSER_AUTOSAVE_INTERVAL_MS=5000
