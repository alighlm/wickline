FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.mjs ./
COPY scripts/recovery.mjs scripts/import-profile.mjs ./scripts/
COPY lib ./lib
COPY public ./public
COPY community ./community
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 5173
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5173/api/health').then(r => process.exit(r.status === 401 || r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server.mjs"]
