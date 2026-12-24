"""Synthetic research reference: local in-memory relay, not production code."""
import concurrent.futures
import json
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4

LOCK = threading.Lock()
JOBS = {}
TOKEN = 'synthetic-machine-token'
TTL = 2.0

class RelayServer(ThreadingHTTPServer):
    request_queue_size = 128

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send_json(self, status, value):
        raw = json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == '/poll':
            if self.headers.get('X-Machine') != TOKEN:
                return self.send_json(403, {})
            with LOCK:
                t = time.monotonic()
                jobs = [{'id': k, 'value': v['value']} for k, v in JOBS.items()
                        if t < v['deadline'] and v['result'] is None]
            return self.send_json(200, jobs)
        identity = self.path.removeprefix('/result/')
        with LOCK:
            job = JOBS.get(identity)
            if not job or time.monotonic() >= job['deadline']:
                return self.send_json(404, {})
            return self.send_json(200, {'id': identity, 'result': job['result']})

    def do_POST(self):
        length = int(self.headers.get('Content-Length', '0'))
        if length > 1024:
            return self.send_json(413, {})
        data = json.loads(self.rfile.read(length))
        if self.path == '/request':
            identity = str(uuid4())
            with LOCK:
                JOBS[identity] = {'value': data['value'], 'result': None,
                                  'deadline': time.monotonic() + TTL}
            return self.send_json(202, {'id': identity})
        if self.path == '/complete':
            if self.headers.get('X-Machine') != TOKEN:
                return self.send_json(403, {})
            with LOCK:
                job = JOBS.get(data['id'])
                if not job or time.monotonic() >= job['deadline']:
                    return self.send_json(409, {})
                if job['result'] is not None and job['result'] != data['result']:
                    return self.send_json(409, {})
                job['result'] = data['result']
            return self.send_json(200, {})
        return self.send_json(404, {})

def call(base, path, data=None, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['X-Machine'] = token
    req = urllib.request.Request(base + path, headers=headers,
        data=None if data is None else json.dumps(data).encode())
    try:
        with urllib.request.urlopen(req, timeout=1) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)

def main():
    server = RelayServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}'
    stop = threading.Event()
    def worker():
        while not stop.wait(0.01):
            _, jobs = call(base, '/poll', token=TOKEN)
            for job in jobs:
                call(base, '/complete', {'id': job['id'], 'result': job['value'] * 2}, TOKEN)
    thread = threading.Thread(target=worker)
    thread.start()
    def client(value):
        start = time.monotonic()
        _, reply = call(base, '/request', {'value': value})
        while time.monotonic() - start < TTL:
            _, result = call(base, '/result/' + reply['id'])
            if result.get('result') is not None:
                assert result == {'id': reply['id'], 'result': value * 2}
                return (time.monotonic() - start) * 1000
            time.sleep(0.01)
        raise AssertionError('timed out')
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            timings = list(pool.map(client, range(20)))
        stop.set(); thread.join()
        assert call(base, '/poll')[0] == 403
        _, replay = call(base, '/request', {'value': 3})
        completion = {'id': replay['id'], 'result': 6}
        assert call(base, '/complete', completion)[0] == 403
        assert call(base, '/complete', completion, TOKEN)[0] == 200
        assert call(base, '/complete', completion, TOKEN)[0] == 200
        assert call(base, '/complete', {'id': replay['id'], 'result': 7}, TOKEN)[0] == 409
        _, offline = call(base, '/request', {'value': 99})
        assert call(base, '/result/' + offline['id'])[1]['result'] is None
        time.sleep(TTL + 0.02)
        assert call(base, '/result/' + offline['id'])[0] == 404
        assert call(base, '/complete', {'id': offline['id'], 'result': 198}, TOKEN)[0] == 409
        print(f'20 correlated requests: min={min(timings):.1f} ms max={max(timings):.1f} ms; '
              'unauthorized=403; matching replay=200; conflict=409; '
              'offline expiry=404; late completion=409')
    finally:
        stop.set(); thread.join(); server.shutdown(); server.server_close()

if __name__ == '__main__':
    main()
