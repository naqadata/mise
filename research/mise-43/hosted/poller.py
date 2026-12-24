"""Synthetic outbound-only proof poller. Reads credentials from private files."""
import argparse
import json
import os
import re
import stat
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime
from pathlib import Path


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def secret(path):
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
            raise ValueError('secret file must be owner-only and regular')
        with os.fdopen(fd, 'r', encoding='utf-8', closefd=False) as stream:
            value = stream.read(4097).strip()
    finally:
        os.close(fd)
    if not value or len(value) > 4096 or '\n' in value or '\r' in value:
        raise ValueError('invalid secret')
    return value


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--origin', required=True, help='isolated proof HTTPS origin')
    p.add_argument('--siwc-file', type=Path, required=True)
    p.add_argument('--token-file', type=Path, required=True)
    p.add_argument('--interval', type=int, choices=(5, 30), default=30)
    p.add_argument('--minutes', type=int, choices=range(1, 121), default=30)
    args = p.parse_args()
    origin = urllib.parse.urlsplit(args.origin)
    if origin.scheme != 'https' or not origin.hostname or origin.username or origin.password or origin.path not in ('', '/') or origin.query or origin.fragment:
        raise ValueError('origin must be an HTTPS origin')
    siwc, token = secret(args.siwc_file), secret(args.token_file)
    if not re.fullmatch(r'[a-f0-9]{64}', token):
        raise ValueError('invalid token')
    headers = {'OAI-Sites-Authorization': f'Bearer {siwc}', 'X-Mise-Proof-Token': token,
               'Content-Type': 'application/json', 'Accept': 'application/json'}
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    base = args.origin.rstrip('/')

    def call(path, data=None):
        raw = None if data is None else json.dumps(data).encode()
        request = urllib.request.Request(base + path, data=raw, headers=headers)
        with opener.open(request, timeout=10) as response:
            content = response.read(4097)
            if len(content) > 4096 or response.headers.get_content_type() != 'application/json':
                raise ValueError('invalid response')
            return json.loads(content)

    end = time.monotonic() + args.minutes * 60
    while time.monotonic() < end:
        start = time.monotonic()
        try:
            result = call('/proof/poll')
            items = result.get('items')
            if not isinstance(items, list) or len(items) > 5:
                raise ValueError('invalid poll')
            for item in items:
                if set(item) != {'id', 'value', 'deadline'} or not isinstance(item['value'], int) or not 0 <= item['value'] <= 999:
                    raise ValueError('invalid item')
                call('/proof/complete', {'id': item['id'], 'result': item['value']})
            print(f'{datetime.now(UTC).isoformat()} poll completed; items={len(items)}; elapsed_ms={(time.monotonic()-start)*1000:.1f}', flush=True)
        except (urllib.error.URLError, TimeoutError, OSError, ValueError, TypeError, KeyError) as exc:
            print(f'{datetime.now(UTC).isoformat()} poll failed: {type(exc).__name__}', flush=True)
        time.sleep(min(args.interval, max(0, end-time.monotonic())))


if __name__ == '__main__':
    main()
