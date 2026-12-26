FROM node:22.24.0-bookworm-slim AS web-build
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY packages/core/package.json packages/core/package.json
RUN pnpm install --filter @mise/web... --frozen-lockfile
COPY apps/web apps/web
COPY packages/core packages/core
RUN pnpm --filter @mise/web build

FROM python:3.13.11-slim-bookworm AS sqlite-build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential curl ca-certificates \
    && curl -fsSLo /tmp/sqlite.tar.gz https://www.sqlite.org/2025/sqlite-autoconf-3500400.tar.gz \
    && echo 'a3db587a1b92ee5ddac2f66b3edb41b26f9c867275782d46c3a088977d6a5b18  /tmp/sqlite.tar.gz' | sha256sum -c - \
    && mkdir /tmp/sqlite && tar -xzf /tmp/sqlite.tar.gz -C /tmp/sqlite --strip-components=1 \
    && cd /tmp/sqlite && ./configure --prefix=/usr/local --disable-static \
    && make -j2 && make install

FROM python:3.13.11-slim-bookworm AS runtime
COPY --from=sqlite-build /usr/local/lib/libsqlite3.so* /usr/local/lib/
ENV LD_LIBRARY_PATH=/usr/local/lib
RUN ldconfig && python -c 'import sqlite3; assert sqlite3.sqlite_version_info >= (3, 50, 4)'
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MISE_STATIC_DIR=/app/static
RUN groupadd --gid 10001 mise \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin mise \
    && install -d -o 10001 -g 10001 -m 0755 /app \
    && install -d -o 10001 -g 10001 -m 0750 /var/lib/mise/db /var/lib/mise/data /var/lib/mise/backups
WORKDIR /app
COPY requirements.lock /app/requirements.lock
RUN pip install --no-cache-dir --requirement /app/requirements.lock
COPY services/api/mise_api /app/mise_api
COPY contracts /app/contracts
COPY --from=web-build --chown=10001:10001 /workspace/apps/web/dist /app/static
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn", "mise_api.main:app", "--host", "0.0.0.0", "--port", "8000"]
