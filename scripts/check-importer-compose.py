"""Validate the optional importer service without starting containers."""
import json
import subprocess

config = json.loads(subprocess.run(
    ['docker', 'compose', '-f', 'compose.yaml', '-f', 'compose.importer.yaml',
     '--profile', 'importer', 'config', '--format', 'json'],
    check=True, capture_output=True, text=True,
).stdout)
service = config['services']['importer']
assert int(str(service['user']).split(':')[0]) != 0
assert service['read_only'] and 'ALL' in service['cap_drop']
assert 'no-new-privileges:true' in service['security_opt']
assert not service.get('privileged') and not service.get('ports')
mounts = {mount['target']: mount for mount in service['volumes']}
assert set(mounts) == {'/var/lib/mise/db', '/run/mise-secrets/siwc', '/run/mise-secrets/importer-token'}
assert all(mounts[path].get('read_only') for path in ('/run/mise-secrets/siwc', '/run/mise-secrets/importer-token'))
assert all('docker.sock' not in mount.get('source', '') for mount in mounts.values())
print('optional importer Compose configuration passed isolation checks')
