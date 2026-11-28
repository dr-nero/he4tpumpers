FROM node:22-slim AS frontend-builder

WORKDIR /repo/frontend/prototype
COPY frontend/prototype/package.json frontend/prototype/package-lock.json ./
RUN npm ci
COPY fixtures/reonic/checklist/checklist.example.en.json /repo/fixtures/reonic/checklist/checklist.example.en.json
COPY fixtures/reonic/transcripts/transcript-1.json /repo/fixtures/reonic/transcripts/transcript-1.json
COPY frontend/prototype/build.mjs ./
COPY frontend/prototype/src ./src
COPY frontend/prototype/assets ./assets
RUN npm run build

FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY shared ./shared
COPY migrations ./migrations
COPY public ./public
COPY fixtures/reonic/checklist/checklist.example.en.json ./fixtures/reonic/checklist/checklist.example.en.json
COPY fixtures/reonic/image_catalog.json ./fixtures/reonic/image_catalog.json
COPY --from=frontend-builder /repo/frontend/prototype/dist ./frontend/prototype/dist

RUN mkdir -p /app/uploads && chown -R node:node /app

ENV NODE_ENV=production \
    PORT=8080 \
    UPLOAD_DIR=/app/uploads \
    RUN_INLINE_WORKER=true

USER node
EXPOSE 8080

CMD ["./node_modules/.bin/tsx", "src/server.ts"]
