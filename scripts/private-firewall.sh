#!/bin/sh
# Apply narrowly scoped Docker forwarding restrictions before publishing the TLS port.
set -eu
: "${MISE_CONFIG_FILE:?Set an absolute host-local MISE_CONFIG_FILE}"
case "$MISE_CONFIG_FILE" in /*) ;; *) echo 'MISE_CONFIG_FILE must be absolute' >&2; exit 1;; esac
set -a
. "$MISE_CONFIG_FILE"
set +a
: "${MISE_BIND_ADDRESS:?}" "${MISE_HTTPS_PORT:?}" "${MISE_TRUSTED_CIDR:?}" "${MISE_LAN_INTERFACE:?}"
python3 -c 'import ipaddress,os; a=ipaddress.ip_address(os.environ["MISE_BIND_ADDRESS"]); n=ipaddress.ip_network(os.environ["MISE_TRUSTED_CIDR"],strict=True); p=int(os.environ["MISE_HTTPS_PORT"]); assert a.version == 4 and n.version == 4 and a in n and a.is_private and 1 <= p <= 65535' || { echo 'Invalid private IPv4 firewall configuration' >&2; exit 1; }
case "$MISE_LAN_INTERFACE" in *[!a-zA-Z0-9_.-]*|'') echo 'Invalid LAN interface' >&2; exit 1;; esac
iptables -nL DOCKER-USER >/dev/null
rule() {
  if ! iptables -C DOCKER-USER "$@" 2>/dev/null; then
    iptables -I DOCKER-USER 1 "$@"
  fi
}
rule -p tcp -m conntrack --ctdir ORIGINAL --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTPS_PORT" '!' -s "$MISE_TRUSTED_CIDR" -j DROP
rule -p tcp -m conntrack --ctdir ORIGINAL --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTPS_PORT" '!' -i "$MISE_LAN_INTERFACE" -j DROP
# Remove the earlier overbroad form after the directional restrictions are active.
while iptables -C DOCKER-USER -p tcp -m conntrack --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTPS_PORT" '!' -s "$MISE_TRUSTED_CIDR" -j DROP 2>/dev/null; do
  iptables -D DOCKER-USER -p tcp -m conntrack --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTPS_PORT" '!' -s "$MISE_TRUSTED_CIDR" -j DROP
done
while iptables -C DOCKER-USER -p tcp -m conntrack --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTPS_PORT" '!' -i "$MISE_LAN_INTERFACE" -j DROP 2>/dev/null; do
  iptables -D DOCKER-USER -p tcp -m conntrack --ctorigdst "$MISE_BIND_ADDRESS" --ctorigdstport "$MISE_HTTPS_PORT" '!' -i "$MISE_LAN_INTERFACE" -j DROP
done
echo 'Scoped Docker forwarding restrictions installed'
