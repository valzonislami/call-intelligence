#!/bin/sh
set -e

# The same image runs as the HTTP API or as a queue worker. Which one is decided
# by STARTUP_ROLE, so scaling transcription capacity is a replica count change
# rather than a separate build and deployment pipeline.
case "${STARTUP_ROLE:-api}" in
  api)
    # Migrations run here, not in the compose `command`: this image sets an
    # ENTRYPOINT, and a compose `command` is handed to it as arguments — it
    # never executes. The api role owns migrations so a fresh stack boots with
    # a schema; `migrate deploy` is idempotent, so restarts are free.
    npx prisma migrate deploy
    exec npx tsx src/server.ts
    ;;
  worker)
    exec npx tsx src/worker.ts
    ;;
  *)
    echo "Unknown STARTUP_ROLE: ${STARTUP_ROLE}. Expected 'api' or 'worker'." >&2
    exit 1
    ;;
esac
