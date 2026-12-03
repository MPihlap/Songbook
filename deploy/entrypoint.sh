#!/bin/sh
# Container start: restore the databases from Cloud Storage, then run the app under Litestream,
# which streams every change back to the bucket (about once per second).
# A failed restore stops the container instead of starting with empty data.
set -eu
: "${LITESTREAM_BUCKET:?LITESTREAM_BUCKET must be set, or edits would be lost on restart}"
BUCKET="gs://${LITESTREAM_BUCKET}"
mkdir -p /data/bands

# 1. The list of bands. Restored only if there is no local copy (always true on a fresh container)
#    and a backup exists.
litestream restore -config /etc/litestream.yml -if-db-not-exists -if-replica-exists /data/admin.db

if [ -f /data/admin.db ]; then
  # 2. Each band's database. Litestream can't restore a whole folder, so go through the list.
  for slug in $(node /app/server.js --list-bands); do
    litestream restore -if-db-not-exists -if-replica-exists -o "/data/bands/${slug}.db" "${BUCKET}/bands/${slug}.db"
  done
else
  # First start after the switch to several bands: fetch the old single-band database.
  # `--init` below moves it into the first band (SONGBOOK_FIRST_BAND).
  litestream restore -if-db-not-exists -if-replica-exists -o /data/songbook.db "${BUCKET}/songbook.db"
fi

# 3. Create the band list (and move old data in) before Litestream starts, so every file is backed up.
node /app/server.js --init

exec litestream replicate -config /etc/litestream.yml -exec "node /app/server.js"
