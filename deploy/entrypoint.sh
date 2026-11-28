#!/bin/sh
# Container start: restore the database from Cloud Storage, then run the app under Litestream,
# which streams every change back to the bucket (about once per second).
set -eu
: "${LITESTREAM_BUCKET:?LITESTREAM_BUCKET must be set, or edits would be lost on restart}"

# Restore only if there is no local DB (always true on a fresh container) and a backup exists.
# A failed restore stops the container instead of starting with an empty database.
litestream restore -config /etc/litestream.yml -if-db-not-exists -if-replica-exists /data/songbook.db

exec litestream replicate -config /etc/litestream.yml -exec "node /app/server.js"
