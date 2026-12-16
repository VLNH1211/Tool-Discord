FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --chown=1000:1000 package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY --chown=1000:1000 . .
RUN mkdir -p /app/data && chown -R 1000:1000 /app

USER 1000

ENV NODE_ENV=production \
    PORT=7860

EXPOSE 7860

CMD ["node", "server.js"]
