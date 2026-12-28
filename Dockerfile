FROM gcr.io/go-containerregistry/crane:latest AS crane

FROM node:22-alpine AS frontend
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/data \
    NB_BIND=0.0.0.0 \
    NB_PORT=8770 \
    NB_DATA_DIR=/data

RUN apt-get update && apt-get install -y --no-install-recommends \
      openssh-client \
      ca-certificates \
      curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=crane /ko-app/crane /usr/local/bin/crane

RUN groupadd -g 1000 nbtool \
    && useradd -u 1000 -g 1000 -d /data -s /bin/sh nbtool

WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY app /app/app
COPY --from=frontend /build/app/static /app/app/static

RUN mkdir -p /data/keys /data/jobs /data/cache/deb /data/cache/images \
    && chown -R 1000:1000 /data /app

USER 1000:1000

EXPOSE 8770

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${NB_PORT:-8770}/api/health" || exit 1

CMD ["python", "-m", "app.main"]
