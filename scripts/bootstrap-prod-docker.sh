#!/usr/bin/env bash
set -Eeuo pipefail
[[ $(id -u) -eq 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
. /etc/os-release
[[ ${ID:-} == ubuntu && ${VERSION_ID:-} == 24.04 ]] || { echo 'Ubuntu 24.04 required.' >&2; exit 1; }
getent ahostsv4 archive.ubuntu.com >/dev/null
curl -fsSI --max-time 20 https://archive.ubuntu.com/ubuntu/dists/noble/InRelease >/dev/null
apt-get update
apt-get install -y docker.io docker-compose-v2
systemctl enable --now docker
docker version --format '{{.Server.Version}}'
docker compose version
echo 'Docker bootstrap complete.'
