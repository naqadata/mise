# Mise CI runner

## Default Switch recovery checkpoint

After the targeted rollback of the experimental `mise-prod-lan` switch, the
original `mise-runner` was started and GitHub run `51424273711` completed
successfully on that runner. The rollback restored the management host's recorded LAN
address and route, retained the pre-existing Default Switch and FSE Switch,
and left both runner VM assignments on Default Switch. The original runner is
the selected runner; the replacement is outside the current implementation.
Keep both runner VMs and disks until the selected runner passes reboot
verification and the owner approves retirement. Preserve current host state
privately; do not record addresses or network inventory in this repository.

`CI / quality` can run on the dedicated `mise-runner` Hyper-V guest on the management host. The owner accepts ordinary LAN connectivity from this private, single-user runner. A compromised job could reach LAN services, subject to their existing authentication and network controls. Do not place production data, secrets, or other projects' credentials in this guest.

The Ubuntu 24.04 Gen 2 guest has two vCPUs, 4–6 GiB dynamic memory and an 80 GiB dynamic disk. It uses the existing Hyper-V Default Switch, with no shared host folders. The repository-scoped GitHub runner is installed under `/home/mise-ci/actions-runner`, with its work directory under `/home/mise-ci/actions-work`. It has a separate Linux service identity and a Docker daemon inside the guest. Membership of the guest's Docker group gives `mise-ci` root-equivalent control within the VM. Restrict the guest to trusted repository-controlled jobs.

Set the repository Actions variable `MISE_SELF_HOSTED_ENABLED` to `true` to route main pushes and owner-authored pull requests from this repository to the `mise-ci` label. Other pull requests use GitHub-hosted runners. The private repository currently disables workflows from forks; confirm repository Actions settings and repository write access when changing this trust model. Workflow conditions are not a security boundary against a user who can modify and execute arbitrary repository workflows. Keep external contributions off the persistent runner and review access before enabling it.

Set `MISE_SELF_HOSTED_ENABLED` to `false` or remove it to use GitHub-hosted runners. This is a manual fallback, not automatic failover: cancel any already queued run, change the variable, and rerun the workflow. The `quality` job retains the same commands and check name. No production deployment runs in CI.

## Operations

On the Windows host, manage `mise-runner` independently with Hyper-V Manager or `Start-VM`, `Stop-VM`, and `Get-VM`. The guest's `actions.runner.naqadata-mise.mise-runner.service` starts automatically; inspect it with `systemctl status` or `journalctl -u` on the guest. Install security updates and maintain Docker, browser dependencies and the Actions runner inside the guest. The runner updates itself; review release notes and restart its service if needed. Use the repository Actions settings to remove its registration before retiring the guest. Stop the guest and remove only its dedicated Hyper-V VM and storage after confirming the hosted fallback.

Only one job runs on this runner at a time. Monitor available guest and host memory, load and free disk while running CI. If contention or disk pressure threatens other workloads, disable self-hosted routing, cancel queued jobs and use hosted CI. Compose uses the dedicated guest daemon and is stopped in the workflow; the self-hosted workspace is cleaned after each job. Interrupted jobs can leave containers or files: inspect and remove only Mise-owned test resources before restarting the service. The Actions variable does not cancel jobs already assigned to the runner.
