#!/usr/bin/env python3
"""Regenerate Android native files when Expo generation inputs change."""
import hashlib
import os
import subprocess
from pathlib import Path

mobile = Path(__file__).resolve().parent.parent
root = mobile.parent.parent
marker = mobile / 'android' / '.mise-prebuild-fingerprint'
digest = hashlib.sha256()
digest.update(os.environ['EXPO_PUBLIC_MISE_API_ORIGIN'].encode() + b'\0')
inputs = [root / p for p in ('package.json', 'pnpm-lock.yaml', 'apps/mobile/package.json', 'apps/mobile/app.json', 'apps/mobile/app.config.js')]
for directory in (mobile / 'plugins', mobile / 'assets'):
    inputs.extend(p for p in directory.rglob('*') if p.is_file())
for path in sorted(inputs):
    data = path.read_bytes()
    name = str(path.relative_to(root)).encode()
    digest.update(len(name).to_bytes(8, 'big') + name + len(data).to_bytes(8, 'big') + data)
fingerprint = digest.hexdigest()
if not marker.is_file() or marker.read_text().strip() != fingerprint:
    marker.unlink(missing_ok=True)
    subprocess.run(['pnpm', '--filter', '@mise/mobile', 'exec', 'expo', 'prebuild', '--platform', 'android', '--clean', '--no-install'], cwd=root, check=True)
    marker.write_text(fingerprint + '\n')
