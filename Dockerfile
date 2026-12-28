# ChatLens with its server library, as one container: the Bun server serves the built app
# and the library's API, keeps its data in /data, and reads exports from /sources.
#
# The Bun version is the one CI and bun.lock use. Raise them together.

# --- Build: the app (dist/) and the server as a single file -------------------------------
FROM oven/bun:1.4.4 AS build
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Only what the build is made from, each by name. There is no `COPY . .`: this folder may
# hold exports or a library's data, and nothing that isn't named here can reach a layer.
# (.dockerignore keeps the same things from being sent to the builder at all.)
COPY index.html vite.config.ts postcss.config.cjs tsconfig.json tsconfig.*.json ./
COPY public ./public
COPY src ./src
COPY server ./server

# The app; then the server with everything it imports in one file, so the final image
# needs no node_modules. (Type-checking and the tests are CI's business, not the image's.)
RUN bunx --bun vite build && bun run build:server

# --- Run -----------------------------------------------------------------------------------
FROM oven/bun:1.4.4-slim
WORKDIR /app

ENV NODE_ENV=production \
    PORT=4180 \
    CHATLENS_HOST=0.0.0.0 \
    CHATLENS_STATIC=/app/dist \
    CHATLENS_DATA=/data \
    CHATLENS_SOURCE_SKYPE=/sources/skype \
    CHATLENS_SOURCE_VIBER=/sources/viber \
    CHATLENS_SOURCE_GMAIL=/sources/gmail \
    CHATLENS_FINDINGS=/findings

COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server/main.js ./server.js

# The library belongs to the unprivileged user the server runs as. The source folders and
# the findings folder are mount points: what is mounted there is only ever read.
RUN mkdir -p /data /sources/skype /sources/viber /sources/gmail /findings && chown bun:bun /data
USER bun

VOLUME ["/data"]
EXPOSE 4180

# The server's own word that it is up and is ChatLens
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4180) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["bun", "server.js"]
