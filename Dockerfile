# The web interface, built.
FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force
# The interface and the hub agree on what a chat tells.
COPY src/chat-item.ts ./src/
COPY web ./web
RUN npm run build

# The hub, with what it needs to run. OpenSSL makes the certificate with which it takes emails.
FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY box ./box
COPY --from=web /app/web/dist ./web/dist
ENV GRIMBOX_HOST=0.0.0.0 \
    GRIMBOX_PORT=8080 \
    GRIMBOX_DATA=/data
EXPOSE 8080 25
CMD ["node", "src/main.ts"]
