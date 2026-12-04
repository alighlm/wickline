FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.mjs ./
COPY lib ./lib
COPY public ./public
COPY community ./community
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 5173
CMD ["node", "server.mjs"]
