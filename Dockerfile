FROM node:22-slim AS frontend-builder

WORKDIR /repo/frontend/prototype
COPY frontend/prototype/package.json frontend/prototype/package-lock.json ./
RUN npm ci
COPY fixtures/reonic/checklist/checklist.example.en.json /repo/fixtures/reonic/checklist/checklist.example.en.json
COPY fixtures/reonic/transcripts/transcript-1.json /repo/fixtures/reonic/transcripts/transcript-1.json
COPY fixtures/reonic/transcripts/transcript-2.json /repo/fixtures/reonic/transcripts/transcript-2.json
COPY fixtures/synthetic_visits/visit_02_asbestos_roof_tank_conflict/transcript.json /repo/fixtures/synthetic_visits/visit_02_asbestos_roof_tank_conflict/transcript.json
COPY fixtures/reonic/images /repo/fixtures/reonic/images
COPY frontend/prototype/build.mjs ./
COPY frontend/prototype/src ./src
COPY frontend/prototype/assets ./assets
RUN npm run build

WORKDIR /repo/frontend/dashboard
COPY frontend/dashboard/package.json frontend/dashboard/package-lock.json ./
RUN npm ci
COPY frontend/dashboard/build.mjs ./
COPY frontend/dashboard/src ./src
RUN npm run build

WORKDIR /repo/frontend/onsite
COPY frontend/onsite/package.json frontend/onsite/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install --no-audit --no-fund; fi
COPY frontend/onsite/build.mjs ./
COPY frontend/onsite/src ./src
RUN npm run build

WORKDIR /repo/frontend/remote
COPY frontend/remote/package.json frontend/remote/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install --no-audit --no-fund; fi
COPY frontend/remote/build.mjs ./
COPY frontend/remote/src ./src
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
COPY --from=frontend-builder /repo/frontend/dashboard/dist ./frontend/dashboard/dist
COPY --from=frontend-builder /repo/frontend/onsite/dist ./frontend/onsite/dist
COPY --from=frontend-builder /repo/frontend/remote/dist ./frontend/remote/dist

RUN mkdir -p /app/uploads && chown -R node:node /app

ENV NODE_ENV=production \
    PORT=8080 \
    UPLOAD_DIR=/app/uploads \
    RUN_INLINE_WORKER=true

USER node
EXPOSE 8080

CMD ["./node_modules/.bin/tsx", "src/server.ts"]
