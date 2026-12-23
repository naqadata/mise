# Production VM operations

MISE-51 moves the private Mise deployment to a dedicated Ubuntu 24.04 Gen 2
Hyper-V guest. Keep the Windows host, existing VMs, virtual switches, host
folders, production secrets and actual storage/network values outside the
repository. Do not connect the guest to a shared project network or mount host
directories. The guest owns its Docker daemon, Mise data, credentials and
backup staging paths.

## Hyper-V preflight and provisioning

From the existing WSL SSH endpoint, use Windows PowerShell interop to inspect
and manage Hyper-V. The repository's `scripts/provision-mise-prod.ps1` uses
standard Hyper-V cmdlets and is safe to run first without `-Provision`:

```sh
script_win=$(wslpath -w "$PWD/scripts/provision-mise-prod.ps1")
powershell.exe -NoLogo -NoProfile -File "$script_win" \
  -StorageRoot 'host-local-existing-directory' \
  -SwitchName 'mise-prod-lan' \
  -StaticMacAddress '12HEXCHARS'
```

Choose an existing host directory and switch only after reviewing the
read-only preflight. The script requires an External switch bound to an Up
physical adapter with management OS connectivity enabled, at least two logical
processors, 6 GiB free memory and 70 GiB free on the selected volume. It
refuses internal switches, including an internal Default Switch, because
those do not directly provide LAN client reachability.

If a dedicated External switch does not already exist, the host-side
configuration is a separate, owner-approved operation. Before applying it,
capture the current physical adapter and IP configuration, default routes,
DNS, VPN adapter states, all switch definitions, every VM network adapter's
switch assignment, and existing portproxy rules in a private operations
record. Do not commit those host-specific values. Record the rollback command
before proceeding:

```powershell
# Create only the new switch; use the verified physical Ethernet adapter name.
New-VMSwitch -Name 'mise-prod-lan' -NetAdapterName '<physical Ethernet adapter>' -AllowManagementOS $true

# Physical-console rollback, if needed before provisioning mise-prod.
Remove-VMSwitch -Name 'mise-prod-lan'
```

Do not bind it to a VPN, WSL, Default Switch or another virtual adapter, and
do not change an existing switch or VM assignment. Hyper-V will rebind the
selected physical NIC and replace its host IP binding with a management vNIC.
Expect a temporary interruption to Ethernet, SSH, VPN routes and dependent
host connections; a remote SSH session may not recover automatically. Use the
physical console during the change. If connectivity is lost, stop remote
changes and use the console to remove only `mise-prod-lan`; compare the
restored physical adapter, IP, DNS and routes with the pre-change record and
restore those captured settings only if Windows did not restore them. Never
remove either pre-existing switch or alter another VM assignment. Keep WAN
forwarding disabled.

After the owner approves and the dedicated External switch is in place, reserve
a stable private LAN address for the VM's virtual NIC in the LAN DHCP service.
Keep the reservation and actual address in the private network record. The
guest must use this address directly; do not create Windows portproxy rules or
WAN forwarding. Confirm from a separate allowed LAN client that the guest is
reachable only on the configured Mise HTTP port and that its guest firewall,
Host/Origin checks and Docker forwarding rules reject disallowed traffic.

After capacity and networking are verified, explicitly provision the VM:

```sh
powershell.exe -NoLogo -NoProfile -File "$script_win" \
  -StorageRoot 'host-local-existing-directory' \
  -SwitchName 'mise-prod-lan' -StaticMacAddress '12HEXCHARS' -Provision
```

The script creates only `mise-prod`, powered off, with two vCPUs, 2–4 GiB
dynamic memory and one 60 GiB dynamic VHDX under the selected root. It sets
Generation 2 and Ubuntu-compatible Secure Boot, disables automatic startup and
checkpoints, assigns a collision-checked static virtual MAC and adds a Mise
ownership note. It never removes a VM or disk. Add a router-side DHCP
reservation for that MAC before starting the guest; record the stable private
address outside Git. Do not enable WAN forwarding or create Windows portproxy
rules. If the router cannot reserve an address, obtain an owner-approved
address outside the DHCP pool before configuring the guest.
Repeated runs verify the owned VM and leave it unchanged; a partial or
conflicting VM requires inspection and is not repaired or deleted
automatically. Attach Ubuntu 24.04 LTS media and install the guest OS using the
owner's normal secure account and SSH key process. Do not put credentials in
the repository or VM provisioning arguments. If Windows execution policy
rejects the unsigned checkout script, do not weaken or bypass policy; use the
approved host PowerShell signing/management process for the same reviewed
cmdlets.

## Guest setup and manual deployment

Install supported Ubuntu updates and Docker Compose inside the guest. Create
dedicated guest-local directories for SQLite, recipe assets, snapshots and
secrets. Use a distinct non-root service identity. Store the trusted
`MISE_CONFIG_FILE` and both importer secrets only on the guest with restrictive
permissions. Configure exact guest Host and Origin values and a private IPv4
listener; do not publish a database port or add public routing. Run
`just private-check`, then the existing `just private-update` workflow, which
checks the guest's scoped Docker forwarding rules before publishing the API.

Use the MISE-49 manual deployment workflow with an explicit immutable commit
and target:

```sh
just deploy mise-prod REVIEWED_COMMIT_SHA
just deploy-status mise-prod
```

Keep the current and previous immutable revisions available. Verify API health,
importer state, Host/Origin rejection, LAN access from allowed and disallowed
clients, absence of an IPv6/database listener, desktop and mobile access, and
an owner-approved synthetic import. Do not enable automatic deployment in this
issue. Keep the old runtime stopped and recoverable after cutover.

## Data migration and rollback

Coordinate the cutover with Paul after the reviewed implementation is
available. Preserve one active production importer at all times.

1. Record source recipe count, asset count and receipt state. Make an online
   consistent SQLite snapshot on the source and verify its manifest, checksums,
   SQLite integrity and foreign-key checks. Copy asset bytes separately; the
   SQLite snapshot contains only an asset inventory.
2. Stop the source importer and API before the final copy, preventing new
   imports and browser writes. Create and verify the final snapshot while both
   services are stopped. Copy the snapshot and complete asset tree to
   guest-local staging, checking the source and destination SHA-256 manifests.
3. Restore through the existing guarded snapshot command with the target API
   and importer stopped. Place assets in the configured guest-local data root
   before starting either service. Verify recipe counts, all asset checksums,
   SQLite integrity, receipt state and API health. Perform one approved
   synthetic import and confirm its receipt and assets.
4. Keep the old source runtime stopped. If rollback is needed after new writes,
   stop the guest API and importer, take and verify a fresh snapshot, and copy
   the current database snapshot and changed assets back before starting the
   old runtime. Verify the restored counts and receipts. Never simply restart
   the stale source database after production writes have occurred.

MISE-49 image rollback is for revisions on one compatible database; it does
not perform cross-host data rollback. Do not delete the old runtime or source
data in this issue. Retirement waits for MISE-47 and MISE-50 acceptance and
Paul's explicit approval.

## Malcolm backup destination

The production guest needs a narrowly scoped transfer identity for the
dedicated Malcolm destination. Restrict it to an incoming path and a command
that cannot delete or rewrite published generations; do not grant shell,
administrator or broad filesystem access. Publish each checked generation
through the destination's owner-controlled process so prior generations remain
read-only. Transfer the initial verified snapshot and asset bytes, then verify
checksums and a restore into isolated staging before claiming MISE-51 backup
acceptance. Scheduled backups, retention and clean-host recovery are MISE-47.

Do not configure the destination or claim a successful transfer until the
owner-provided restricted account and destination are available. Keep actual
destination paths, host names and credentials out of Git.
