#!/bin/sh
# Apply narrowly scoped Docker forwarding restrictions before publishing the HTTP port.
set -eu
: "${MISE_CONFIG_FILE:?Set an absolute host-local MISE_CONFIG_FILE}"
case "$MISE_CONFIG_FILE" in /*) ;; *) echo 'MISE_CONFIG_FILE must be absolute' >&2; exit 1;; esac
set -a
. "$MISE_CONFIG_FILE"
set +a
: "${MISE_BIND_ADDRESS:?}" "${MISE_HTTP_PORT:?}" "${MISE_TRUSTED_CIDR:?}" "${MISE_LAN_INTERFACE:?}"
python3 -c 'import ipaddress,os; a=ipaddress.ip_address(os.environ["MISE_BIND_ADDRESS"]); n=ipaddress.ip_network(os.environ["MISE_TRUSTED_CIDR"],strict=True); p=int(os.environ["MISE_HTTP_PORT"]); assert a.version == 4 and n.version == 4 and a.is_private and not a.is_unspecified and n.is_private and 1 <= p <= 65535' || { echo 'Invalid private IPv4 firewall configuration' >&2; exit 1; }
case "$MISE_LAN_INTERFACE" in *[!a-zA-Z0-9_.-]*|'') echo 'Invalid LAN interface' >&2; exit 1;; esac
python3 -c 'import os,sys; active=int(os.environ["MISE_HTTP_PORT"]); raw=os.environ.get("MISE_RETIRED_LISTENER_PORTS",""); ports=[p.strip() for p in raw.split(",") if p.strip()]; ok=all(p.isdecimal() and 1 <= int(p) <= 65535 and int(p) != active for p in ports); sys.exit(0 if ok else 1)' || { echo 'Invalid or active retired listener port' >&2; exit 1; }
iptables -nL DOCKER-USER >/dev/null
rule() {
  if ! iptables -C DOCKER-USER "$@" 2>/dev/null; then
    iptables -I DOCKER-USER 1 "$@"
  fi
}
verify_rule() {
  iptables -C DOCKER-USER "$@" 2>/dev/null || { echo 'Required Docker forwarding restriction is missing' >&2; exit 1; }
}
rule -p tcp -m conntrack --ctdir ORIGINAL --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTP_PORT" '!' -s "$MISE_TRUSTED_CIDR" -j DROP
rule -p tcp -m conntrack --ctdir ORIGINAL --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTP_PORT" '!' -i "$MISE_LAN_INTERFACE" -j DROP
verify_rule -p tcp -m conntrack --ctdir ORIGINAL --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTP_PORT" '!' -s "$MISE_TRUSTED_CIDR" -j DROP
verify_rule -p tcp -m conntrack --ctdir ORIGINAL --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTP_PORT" '!' -i "$MISE_LAN_INTERFACE" -j DROP
for port in $(printf '%s' "${MISE_RETIRED_LISTENER_PORTS:-}" | tr ',' ' '); do
  python3 -c 'import sys; active=int(sys.argv[1]); p=int(sys.argv[2]); assert 1 <= p <= 65535 and p != active' "$MISE_HTTP_PORT" "$port" 2>/dev/null || { echo 'Invalid or active retired listener port' >&2; exit 1; }
  for form in current legacy; do
    for direction in source interface; do
      if [ "$direction" = source ]; then
        if [ "$form" = current ]; then set -- -p tcp -m conntrack --ctdir ORIGINAL --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$port" '!' -s "$MISE_TRUSTED_CIDR" -j DROP
        else set -- -p tcp -m conntrack --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$port" '!' -s "$MISE_TRUSTED_CIDR" -j DROP; fi
      else
        if [ "$form" = current ]; then set -- -p tcp -m conntrack --ctdir ORIGINAL --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$port" '!' -i "$MISE_LAN_INTERFACE" -j DROP
        else set -- -p tcp -m conntrack --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$port" '!' -i "$MISE_LAN_INTERFACE" -j DROP; fi
      fi
      while iptables -C DOCKER-USER "$@" 2>/dev/null; do
        iptables -D DOCKER-USER "$@"
      done
    done
  done
done
echo 'Scoped Docker forwarding restrictions installed'
