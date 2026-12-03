# Songbook on Cloud Run: Node (built-in SQLite) + Litestream backup to Cloud Storage.
FROM node:24-slim

ARG LITESTREAM_VERSION=0.5.18
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && mkdir /tmp/ls \
 && curl -fsSL "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-x86_64.tar.gz" \
    | tar -xz -C /tmp/ls \
 && find /tmp/ls -type f -name litestream -exec install -m 0755 {} /usr/local/bin/litestream \; \
 && rm -rf /tmp/ls \
 && litestream version \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json server.js auth.js bands.js band-app.js seed.js planner-routes.js planner-import.js ./
COPY public ./public
COPY deploy/litestream.yml /etc/litestream.yml
COPY deploy/entrypoint.sh /entrypoint.sh
# Guard against Windows line endings breaking the shell script.
RUN sed -i 's/\r$//' /entrypoint.sh /etc/litestream.yml && chmod +x /entrypoint.sh \
 && mkdir -p /data && chown node:node /data

# /data: admin.db (the bands), bands/<slug>.db (one per band); songbook.db is the old single-band file.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 SONGBOOK_DATA=/data SONGBOOK_DB=/data/songbook.db
USER node
EXPOSE 8080
CMD ["/entrypoint.sh"]
