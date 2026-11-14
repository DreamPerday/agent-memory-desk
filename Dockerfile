FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json server.mjs store.mjs backend.mjs official-core.mjs official-panel-proxy.mjs auto-wiki.mjs auto-wiki-transport.mjs auto-wiki-runtime.mjs auto-wiki-scheduler.mjs ./
COPY --chown=node:node lib ./lib
COPY --chown=node:node official-panel/dist ./official-panel/dist
COPY --chown=node:node official-panel/THIRD-PARTY-LICENSE ./official-panel/THIRD-PARTY-LICENSE
# Run with Linux --network host; the app continues to bind loopback only.
# Mount /data writable by UID1000. Credentials never belong in the image.
USER node
ENV MEMORY_DESK_DATA_DIR=/data
CMD ["node","server.mjs"]
