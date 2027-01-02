# Mise repository guard

This repository contains the personal Mise project only.

- Use the Personal account on `naqadata.atlassian.net` for Jira work and GitHub login `naqadata` with the `naqadata/mise` repository for all GitHub operations. Verify the selected identity and destination before writes.
- Use Jira `In Progress` for implementation and `In Review` for PR handoff, subject to the issue's available transitions. Report failed or unavailable transitions without blocking the handoff.
- Keep issue implementation on its own `MISE-NN` branch and PR. Do not merge PRs; Paul reviews and merges them.
- Use the generic `jira-implementation` workflow for issue execution and evidence.
- Do not access, copy, configure, or connect Heartstrings source, services, credentials, or Jira/GitHub accounts.
- Do not add live recipe content, secrets, ChatGPT personal data, or database files. Checked-in research examples must remain synthetic or sanitized and labeled as research references.
- Keep home deployment LAN-only. This repository scaffold does not authorize a public service or production deployment.
