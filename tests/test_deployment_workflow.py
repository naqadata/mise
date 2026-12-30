import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def test_all_workflows_have_only_unprivileged_hosted_pull_request_jobs() -> None:
    paths = sorted((ROOT / '.github/workflows').glob('*'))
    assert [path.name for path in paths] == ['ci.yaml']
    for path in paths:
        workflow = yaml.load(path.read_text(encoding='utf-8'), Loader=yaml.BaseLoader)
        assert set(workflow['on']) == {'pull_request'}
        assert workflow['permissions'] == {'contents': 'read'}
        assert set(workflow['jobs']) == {'quality', 'guest-listener-regression'}
        for job in workflow['jobs'].values():
            assert job['runs-on'] in {'ubuntu-latest', 'windows-latest'}
            assert 'permissions' not in job and 'environment' not in job
            assert 'uses' not in job
            for step in job['steps']:
                assert 'secrets.' not in str(step)
                if 'uses' in step:
                    assert re.fullmatch(r'[^@]+@[0-9a-f]{40}', step['uses'])
                if str(step.get('uses', '')).startswith('actions/checkout@'):
                    assert step['with']['persist-credentials'] == 'false'
