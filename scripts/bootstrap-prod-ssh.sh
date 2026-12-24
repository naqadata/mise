#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Run from the console as the intended administrator. The adjacent public key
# is supplied by the operator and is never committed to the repository.
[[ $(id -u) -ne 0 ]] || { echo 'Run as the guest administrator, not root.' >&2; exit 1; }
key_file="$(dirname "$(readlink -f "$0")")/mise-prod-admin.pub"
[[ -f "$key_file" && ! -L "$key_file" ]] || { echo 'Missing public key.' >&2; exit 1; }
ssh-keygen -lf "$key_file"
sudo -v
sudo apt-get update
sudo apt-get install -y openssh-server
install -d -m 700 "$HOME/.ssh"
touch "$HOME/.ssh/authorized_keys"
chmod 600 "$HOME/.ssh/authorized_keys"
grep -Fxq -f "$key_file" "$HOME/.ssh/authorized_keys" || cat "$key_file" >> "$HOME/.ssh/authorized_keys"
config=/etc/ssh/sshd_config.d/00-mise-key-only.conf
expected=$'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPubkeyAuthentication yes\nPermitRootLogin no'
if sudo test -e "$config"; then
  [[ "$(sudo cat "$config")" == "$expected" ]] || { echo 'Existing SSH policy differs; inspect it.' >&2; exit 1; }
else
  printf '%s\n' "$expected" | sudo tee "$config" >/dev/null
  sudo chmod 644 "$config"
fi
sudo sshd -t
sudo sshd -T | grep -E '^(passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|permitrootlogin) '
sudo systemctl enable --now ssh
sudo systemctl reload ssh
echo 'Bootstrap complete. Verify key login from the management station.'
