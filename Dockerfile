FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.mjs ./
COPY scripts/recovery.mjs scripts/import-profile.mjs ./scripts/
COPY lib ./lib
COPY public ./public
COPY community ./community
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 5173
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5173/api/health').then(r => process.exit(r.status === 401 || r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server.mjs"]
