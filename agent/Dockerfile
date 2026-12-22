# The container of an agent: Claude Code, and the programs that it and the interface need.
FROM node:24-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl dtach git jq less openssh-client procps python3 ripgrep unzip \
  && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /uvx /usr/local/bin/
RUN npm install -g bun@1.4.4 @anthropic-ai/claude-code@2.1.354 && npm cache clean --force
# Claude Code runs without asking for permissions, which it refuses to do as root.
RUN usermod --login agent --home /home/agent node && groupmod --new-name agent node
USER agent
# Only /workspace and /home/agent are kept. What the agent installs with `npm install -g` goes to the second.
ENV HOME=/home/agent \
    PATH=/home/agent/.local/bin:$PATH \
    NPM_CONFIG_PREFIX=/home/agent/.local \
    LANG=C.UTF-8 \
    DISABLE_AUTOUPDATER=1
WORKDIR /workspace
CMD ["sh", "interface/start.sh"]
