FROM node:22.24.0-bookworm-slim AS web-build
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --filter @mise/web... --frozen-lockfile
COPY apps/web apps/web
RUN pnpm --filter @mise/web build

FROM python:3.13.11-slim-bookworm AS runtime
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
COPY --from=web-build --chown=10001:10001 /workspace/apps/web/dist /app/static
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn", "mise_api.main:app", "--host", "0.0.0.0", "--port", "8000"]
