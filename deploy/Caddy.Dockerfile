ARG CADDY_BASE
FROM ${CADDY_BASE} AS source
FROM ${CADDY_BASE}
# Copying the executable into the image omits its low-port file capability.
# The proxy listens on an unprivileged container port and can drop all capabilities.
COPY --from=source /usr/bin/caddy /usr/local/bin/mise-caddy
CMD ["/usr/local/bin/mise-caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
