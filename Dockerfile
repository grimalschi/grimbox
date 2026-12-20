FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY web ./web
ENV GRIMBOX_HOST=0.0.0.0 \
    GRIMBOX_PORT=8080 \
    GRIMBOX_DATA=/data
EXPOSE 8080
CMD ["node", "src/main.ts"]
