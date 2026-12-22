# The web interface, built.
FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force
COPY web ./web
RUN npm run build

# The hub, with what it needs to run.
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY agent ./agent
COPY --from=web /app/web/dist ./web/dist
ENV GRIMBOX_HOST=0.0.0.0 \
    GRIMBOX_PORT=8080 \
    GRIMBOX_DATA=/data
EXPOSE 8080
CMD ["node", "src/main.ts"]
