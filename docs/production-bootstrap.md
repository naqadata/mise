# Production guest bootstrap

Create a dedicated administrator SSH key on the management station. Keep the
private key there and place only its public half, named `mise-prod-admin.pub`,
beside `scripts/bootstrap-prod-ssh.sh` on a read-only virtual DVD. Attach the
DVD to the existing production VM. Hyper-V `Copy-VMFile` is another option when
Guest Service Interface and the Linux file-copy daemon are both operational.
Verify the public key fingerprint on the management station before use.

At the guest console, log in as the administrator and run:

```sh
sudo mount /dev/sr0 /mnt && bash /mnt/bootstrap.sh
```

The bootstrap installs OpenSSH, adds the public key to that account and sets
key-only SSH policy. It requires working Ubuntu package DNS and HTTPS. Verify
the SSH host key via the console before trusting it on the management station,
then verify key login and the effective SSH policy. Confirm guest DNS and HTTPS
before installing services. Keep the guest console available for recovery.
Detach the bootstrap DVD when finished; retain the private key securely.

## Guest address refresh on reboot

Install the reviewed `refresh-prod-address.py` and
`mise-address-refresh.service` into the operator-owned `/opt/mise` paths. The
service runs after network-online and Docker. The script reads the current
IPv4 route on `eth0`, atomically updates only the guest bind address and
Default Switch gateway `/32` in the private configuration, then reapplies the
scoped Docker firewall and Compose listener through the release directory
reported by the running API container. It refuses unknown routes, malformed
settings and containers that do not identify a release beneath
`/opt/mise/releases`.

```sh
sudo install -m 0644 deploy/mise-address-refresh.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable mise-address-refresh.service
sudo systemctl start mise-address-refresh.service
sudo systemctl status mise-address-refresh.service --no-pager
```

Refresh the Cortana LAN listener after Windows startup using
`refresh-mise-prod-portproxy.ps1` with the current LAN interface/address,
trusted LAN CIDR, Default Switch network and ports. A Scheduled Task can call
the reviewed script at boot and repeat every five minutes. The task must run
elevated; the script checks the guest is running, uses Hyper-V KVP to find its
current address, refuses to overwrite a portproxy target outside the expected
guest network, and scopes its Windows Firewall rule to the named LAN interface
and trusted LAN CIDR. Verify `http://cortana:8080/api/health` after guest or
host reboot and confirm the firewall rule and portproxy destination. Do not
bind the listener to `0.0.0.0` or add VPN interfaces to the trusted LAN.

Address refresh files are prepared in the MISE-50 worktree. They have not been
installed or verified across a reboot. Desktop and Android LAN access passed;
VPN-interface rejection remains unverified.
