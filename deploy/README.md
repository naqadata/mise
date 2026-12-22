# Local deployment boundary

`compose.yaml` defines the shared local runtime. `compose.dev.yaml` adds the pinned multi-stage image build. `compose.prod.yaml` selects an already-built image without building or publishing it. This is configuration for an isolated local project, not authorization to change Malcolm or deploy a service.

Run `just compose-init` to create `.env` and private `.local/{db,data,backups,secrets}` directories. The project name is `mise`; the service process uses the invoking non-root UID/GID and the database, data, and backup paths are bind-mounted from those configurable directories. The API container does not receive a secret mount. `MISE_SECRET_HOST_DIR` reserves the local path for a future separately scoped worker.

The host binding defaults to `127.0.0.1:8000`. Set `MISE_BIND_ADDRESS` only to a specific loopback or private LAN address after reviewing the host firewall and trusted LAN. Never use `0.0.0.0`, `::`, a public address, or a public reverse-proxy route. The container listens on its private bridge interface so the explicitly bound host mapping can reach it; no database service or database port is published.

Set exact `MISE_ALLOWED_HOSTS` hostnames/IP literals and exact `MISE_ALLOWED_ORIGINS` origins for clients that will use the service. Unsafe HTTP methods require a matching Origin whose authority equals Host. No wildcard CORS policy is enabled. Behind a reverse proxy, terminate TLS there, preserve the original Host and Origin, and do not expose a route that bypasses the LAN firewall or the service's exact allowlists.

Before any real Malcolm change, confirm its data, database, backup, and secret paths plus the chosen IPv4/IPv6 listener and proxy/TLS arrangement with Paul. Verify listeners and reachability on both address families from the trusted LAN and confirm no public route. Those host-specific checks and production deployment are outside this local Compose smoke.
