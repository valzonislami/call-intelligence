# One image, two roles. STARTUP_ROLE selects api or worker at runtime, so the
# same artefact is built once and deployed twice with different scaling.
FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg python3 python3-pip python3-venv openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Python deps first: they are large and change rarely, so this layer caches well.
COPY python/requirements.txt ./python/requirements.txt
RUN python3 -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir -r python/requirements.txt
ENV PYTHON_BIN=/opt/venv/bin/python

COPY package*.json ./
RUN npm ci

# The Prisma client is generated code, not a published package, so it has to be
# built inside the image. Copying the schema before `generate` keeps this layer
# cached until the schema itself changes.
COPY prisma ./prisma
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src
COPY python ./python
COPY public ./public
# Type-check at build time so a type error fails the image, not the container.
RUN npm run typecheck

ENV NODE_ENV=production
EXPOSE 3100

# entrypoint.sh reads STARTUP_ROLE and starts the right process.
COPY entrypoint.sh ./
RUN chmod +x entrypoint.sh
ENTRYPOINT ["./entrypoint.sh"]
