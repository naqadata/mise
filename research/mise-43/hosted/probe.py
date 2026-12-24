"""Synthetic hosted security and completion probes; run only against approved proof Site."""
import argparse
import concurrent.futures
import getpass
import json
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from poller import NoRedirect, secret


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--origin', required=True)
    p.add_argument('--siwc-file', type=Path, required=True)
    p.add_argument('--token-file', type=Path, required=True)
    p.add_argument('--pending-id', help='optional synthetic pending ID for completion race')
    p.add_argument('--cleanup', action='store_true', help='clean expired records in the isolated proof')
    args = p.parse_args()
    parts = urllib.parse.urlsplit(args.origin)
    if parts.scheme != 'https' or not parts.hostname or parts.username or parts.password or parts.path not in ('', '/') or parts.query or parts.fragment:
        raise ValueError('origin must be an HTTPS origin')
    siwc, token = secret(args.siwc_file), secret(args.token_file)
    if not re.fullmatch(r'[a-f0-9]{64}', token):
        raise ValueError('invalid machine token')
    identity = getpass.getpass('Site-scoped owner ID (not recorded): ')
    email = getpass.getpass('Owner verified email (not recorded): ')
    if not identity or not email or any(c in identity + email for c in '\r\n'):
        raise ValueError('invalid identity')
    base = args.origin.rstrip('/')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    service = {'OAI-Sites-Authorization': 'Bearer ' + siwc}
    machine = {'X-Mise-Proof-Token': token}

    def request(path, headers, data=None):
        headers = {**headers, 'Content-Type': 'application/json'}
        req = urllib.request.Request(base+path, headers=headers,
            data=None if data is None else json.dumps(data).encode())
        try:
            with opener.open(req, timeout=10) as response:
                response.read(4097)
                return response.status
        except urllib.error.HTTPError as error:
            return error.code

    spoof = {'oai-authenticated-user-id': identity, 'oai-authenticated-user-email': email}
    rpc = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
           'params': {'name': 'proof_identity', 'arguments': {}}}
    cases = [
        ('no credentials', '/proof/poll', {}, None, {401, 403}),
        ('machine token only', '/proof/poll', machine, None, {401, 403}),
        ('service credential only', '/proof/poll', service, None, {401, 403}),
        ('wrong machine token', '/proof/poll', {**service, 'X-Mise-Proof-Token': ('0'*64 if token != '0'*64 else '1'*64)}, None, {401, 403}),
        ('both machine credentials', '/proof/poll', {**service, **machine}, None, {200}),
        ('machine MCP with actual owner headers', '/mcp', {**service, **machine, **spoof}, rpc, {401, 403}),
    ]
    for name, path, headers, data, expected in cases:
        status = request(path, headers, data)
        print(f'{name}: status={status} expected={status in expected}')
        if status not in expected:
            raise SystemExit('unexpected result; stop experiment')
    if args.cleanup:
        status = request('/proof/cleanup', {**service, **machine}, {})
        print(f'expired cleanup: status={status}')
        if status != 200:
            raise SystemExit('cleanup failed')
    if args.pending_id:
        identity_value = str(uuid.UUID(args.pending_id))
        def complete(value):
            return request('/proof/complete', {**service, **machine}, {'id': identity_value, 'result': value})
        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            statuses = list(pool.map(complete, range(10)))
        print(f'completion race: accepted={statuses.count(200)} conflicted={statuses.count(409)} other={len(statuses)-statuses.count(200)-statuses.count(409)}')
        if statuses.count(200) != 1 or statuses.count(409) != 9:
            raise SystemExit('unexpected race result; inspect before continuing')


if __name__ == '__main__':
    main()
