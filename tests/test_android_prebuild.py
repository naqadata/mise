import os
import shutil
import subprocess
from pathlib import Path

import pytest


@pytest.fixture
def project(tmp_path):
    root = tmp_path / 'repo'
    mobile = root / 'apps/mobile'
    for directory in (mobile / 'scripts', mobile / 'assets', mobile / 'plugins', tmp_path / 'bin'):
        directory.mkdir(parents=True)
    source = Path(__file__).resolve().parents[1] / 'apps/mobile/scripts/android-prebuild.py'
    shutil.copy(source, mobile / 'scripts/android-prebuild.py')
    for path in (root / 'package.json', root / 'pnpm-lock.yaml', mobile / 'package.json', mobile / 'app.json', mobile / 'app.config.js', mobile / 'assets/icon.png', mobile / 'plugins/plugin.js'):
        path.write_text('initial')
    pnpm = tmp_path / 'bin/pnpm'
    pnpm.write_text('#!/bin/sh\necho "$*" >> "$CALLS"\nmkdir -p apps/mobile/android\n[ "${FAIL_PREBUILD:-0}" = 0 ]\n')
    pnpm.chmod(0o755)
    env = dict(os.environ, PATH=f'{tmp_path / "bin"}:{os.environ["PATH"]}', EXPO_PUBLIC_MISE_API_ORIGIN='http://localhost:8000', CALLS=str(tmp_path / 'calls'))
    return root, mobile, env, tmp_path / 'calls'


def run(project, **extra):
    root, mobile, env, _ = project
    return subprocess.run(['python3', str(mobile / 'scripts/android-prebuild.py')], cwd=root, env={**env, **extra}, capture_output=True, check=False)


def test_fingerprint_regeneration_and_failure(project):
    _, mobile, _, calls = project
    assert run(project).returncode == 0
    assert '--clean --no-install' in calls.read_text()
    assert run(project).returncode == 0
    assert len(calls.read_text().splitlines()) == 1
    (mobile / 'assets/icon.png').write_text('changed bytes')
    assert run(project).returncode == 0
    assert len(calls.read_text().splitlines()) == 2
    (mobile / 'app.json').write_text('changed config')
    assert run(project, FAIL_PREBUILD='1').returncode != 0
    assert not (mobile / 'android/.mise-prebuild-fingerprint').exists()
    assert run(project).returncode == 0
    assert len(calls.read_text().splitlines()) == 4
