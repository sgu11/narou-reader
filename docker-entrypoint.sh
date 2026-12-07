#!/bin/sh
set -e

echo "Running database migrations..."
# Transient DB/DNS failures (e.g. getaddrinfo EAI_AGAIN during compose
# bring-up) must not crash-loop the container; retry with backoff.
attempt=1
max_attempts=30
while ! node migrate.mjs; do
  if [ "$attempt" -ge "$max_attempts" ]; then
    echo "Migration failed after $max_attempts attempts; giving up." >&2
    exit 1
  fi
  echo "Migration attempt $attempt failed; retrying in 2s..." >&2
  attempt=$((attempt + 1))
  sleep 2
done

echo "Starting server..."
exec node server.js
