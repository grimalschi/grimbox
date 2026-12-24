# The web interface, built.
FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force
COPY web ./web
RUN npm run build

# What a new agent begins with, together with the packages of its interface: it starts without fetching any.
FROM oven/bun:1-slim AS agent
WORKDIR /agent
COPY agent ./
RUN for folder in templates/*/interface; do \
    (cd $folder && bun install --frozen-lockfile --config=/agent/files/interface/bunfig.toml) || exit 1; \
  done

# The hub, with what it needs to run. OpenSSL makes the certificate with which it takes emails.
FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY --from=agent /agent ./agent
COPY --from=web /app/web/dist ./web/dist
ENV GRIMBOX_HOST=0.0.0.0 \
    GRIMBOX_PORT=8080 \
    GRIMBOX_DATA=/data
EXPOSE 8080 25
CMD ["node", "src/main.ts"]
