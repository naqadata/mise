from __future__ import annotations

import hashlib
import json
import sqlite3
import urllib.error
from pathlib import Path
from uuid import uuid4

import pytest
import rfc8785
from mise_api import importer
from mise_api.contract import canonical_digest
from mise_api.storage import ConflictError, RecipeStore

ROOT = Path(__file__).resolve().parents[2]


def item(policy='review'):
    payload = json.loads((ROOT / 'contracts/fixture-synthetic-a.json').read_text())
    identity = str(uuid4())
    envelope = {'submissionId': identity, 'duplicatePolicy': policy, 'payload': payload}
    return {'id': identity, 'digest': canonical_digest(payload), 'duplicatePolicy': policy,
            'envelope': envelope, 'created': 1}


@pytest.fixture
def store(tmp_path):
    result = RecipeStore(tmp_path / 'db.sqlite3')
    result.initialize()
    return result


class FakeRelay:
    def __init__(self, items):
        self.items = list(items)
        self.fail_ack = False
        self.acks = []

    def poll(self, offset=0):
        return self.items[offset:offset + 10]

    def ack(self, identity, digest, outcome):
        self.acks.append((identity, digest, outcome))
        if self.fail_ack:
            raise importer.TransientError('synthetic failure')
        self.items = [value for value in self.items if value.get('id') != identity]


def test_lost_ack_after_commit_replays_without_duplicate(store):
    entry = item()
    relay = FakeRelay([entry]); relay.fail_ack = True
    with pytest.raises(importer.TransientError):
        importer.sync_once(store, relay)
    assert len(store.list(10, 0)) == 1
    relay.fail_ack = False
    assert importer.sync_once(store, relay) == 1
    assert len(store.list(10, 0)) == 1
    assert relay.acks[-1] == (entry['id'], entry['digest'], 'imported')
    assert importer.status(store)['state']['state'] == 'ok'


def test_duplicate_review_is_durable_and_explicit(store):
    first, duplicate = item(), item()
    relay = FakeRelay([first, duplicate])
    assert importer.sync_once(store, relay) == 2
    assert [v[2] for v in relay.acks] == ['imported', 'review']
    assert len(store.list(10, 0)) == 1
    assert importer.status(store)['state']['state'] == 'attention'
    assert importer.status(store)['reviews'][0]['submission_id'] == duplicate['id']
    assert importer.process(store, duplicate)[2] == 'review'
    importer.review(store, duplicate['id'], 'save-copy')
    assert len(store.list(10, 0)) == 2
    assert importer.status(store)['reviews'] == []
    with pytest.raises(ValueError):
        importer.review(store, duplicate['id'], 'save-copy')


def test_metadata_mismatches_remain_pending_without_ack(store):
    cases = []
    wrong_id = item()
    wrong_id['id'] = str(uuid4())
    cases.append(wrong_id)
    wrong_digest = item()
    wrong_digest['digest'] = 'a' * 64 if wrong_digest['digest'] != 'a' * 64 else 'b' * 64
    cases.append(wrong_digest)
    wrong_policy = item()
    wrong_policy['duplicatePolicy'] = 'allow_identical'
    cases.append(wrong_policy)

    for entry in cases:
        relay = FakeRelay([entry])
        assert importer.sync_once(store, relay) == 0
        assert relay.acks == []
        assert not store.list(10, 0)
    assert importer.status(store)['state']['state'] == 'attention'
    with store.write() as db:
        assert db.execute('SELECT count(*) FROM relay_receipts').fetchone()[0] == 0


def test_invalid_recipe_with_matching_identity_and_digest_is_rejected(store):
    entry = item()
    entry['envelope']['payload']['schemaVersion'] = 999
    entry['digest'] = hashlib.sha256(rfc8785.dumps(entry['envelope']['payload'])).hexdigest()
    relay = FakeRelay([entry])
    assert importer.sync_once(store, relay) == 1
    assert relay.acks == [(entry['id'], entry['digest'], 'rejected')]
    assert not store.list(10, 0)
    with store.write() as db:
        row = db.execute('SELECT outcome,review_envelope,failure_code FROM relay_receipts').fetchone()
        assert tuple(row) == ('rejected', None, 'invalid_submission')


def test_failed_transaction_never_acknowledges(store, monkeypatch):
    relay = FakeRelay([item()])
    def fail(*args):
        raise sqlite3.OperationalError('simulated disk failure')
    monkeypatch.setattr(importer, '_save_metadata', fail)
    with pytest.raises(sqlite3.OperationalError):
        importer.sync_once(store, relay)
    assert relay.acks == [] and store.list(10, 0) == []
    with store.write() as db:
        assert db.execute('SELECT count(*) FROM relay_receipts').fetchone()[0] == 0


def test_bad_identity_does_not_block_later_page(store):
    invalid = [{'id': f'bad-{index}', 'digest': 'a'*64} for index in range(10)]
    valid = item()
    relay = FakeRelay(invalid + [valid])
    assert importer.sync_once(store, relay) == 1
    assert relay.acks == [(valid['id'], valid['digest'], 'imported')]
    assert importer.status(store)['state']['state'] == 'attention'


def test_replay_rejects_policy_and_content_conflicts(store):
    original = item(); importer.process(store, original)
    changed = json.loads(json.dumps(original))
    changed['duplicatePolicy'] = 'allow_identical'; changed['envelope']['duplicatePolicy'] = 'allow_identical'
    with pytest.raises(ConflictError):
        importer.process(store, changed)
    corrupt = json.loads(json.dumps(original)); corrupt['envelope']['payload']['recipe']['title'] = 'Synthetic change'
    with pytest.raises(importer.PermanentError):
        importer.process(store, corrupt)


def test_credentials_origin_and_redirect_controls(tmp_path):
    secret = tmp_path / 'secret'; secret.write_text('synthetic-secret'); secret.chmod(0o444)
    assert importer.read_secret(secret) == 'synthetic-secret'
    link = tmp_path / 'link'; link.symlink_to(secret)
    with pytest.raises(OSError):
        importer.read_secret(link)
    secret.chmod(0o666)
    with pytest.raises(ValueError):
        importer.read_secret(secret)
    for origin in ('http://example.test', 'https://user:pass@example.test', 'https://example.test/path',
                   'https://example.test/?token=secret'):
        with pytest.raises(ValueError):
            importer.RelayClient(origin, 'siwc', 'a'*64)
    assert importer.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://elsewhere.test') is None


def test_http_failure_classes_and_response_bounds(monkeypatch):
    client = importer.RelayClient('https://example.test', 'synthetic', 'a'*64)
    def failed(code):
        def open_request(*args, **kwargs):
            raise urllib.error.HTTPError('https://example.test', code, 'error', {}, None)
        return open_request
    monkeypatch.setattr(client.opener, 'open', failed(401))
    with pytest.raises(importer.AuthError): client.poll()
    monkeypatch.setattr(client.opener, 'open', failed(429))
    with pytest.raises(importer.TransientError): client.poll()
    monkeypatch.setattr(client.opener, 'open', failed(302))
    with pytest.raises(importer.TransientError): client.poll()


def test_local_https_round_trip_and_untrusted_responses(store, tmp_path, monkeypatch):
    import http.server
    import ssl
    import subprocess
    import threading

    cert = tmp_path / 'cert.pem'; key = tmp_path / 'key.pem'
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-keyout', str(key), '-out', str(cert), '-subj', '/CN=localhost',
                    '-addext', 'subjectAltName=DNS:localhost'], check=True, capture_output=True)
    entry = item()
    events = []
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            return
        def do_GET(self):
            assert self.headers['OAI-Sites-Authorization'] == 'Bearer synthetic-siwc'
            assert self.headers['X-Mise-Importer-Token'] == 'a'*64
            events.append(self.path)
            encoded = json.dumps({'items': [entry] if len(events) == 1 else []}).encode()
            self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
            self.wfile.write(encoded)
        def do_POST(self):
            events.append(json.loads(self.rfile.read(int(self.headers['Content-Length'])))['outcome'])
            encoded = b'{"state":"imported"}'
            self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
            self.wfile.write(encoded)
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    monkeypatch.setenv('SSL_CERT_FILE', str(cert))
    try:
        client = importer.RelayClient(f'https://localhost:{server.server_port}', 'synthetic-siwc', 'a'*64)
        assert importer.sync_once(store, client) == 1
        assert len(store.list(10, 0)) == 1
        assert events == ['/api/importer/pending?offset=0', 'imported']
    finally:
        server.shutdown(); thread.join(); server.server_close()


def test_response_parser_rejects_oversized_or_duplicate_json(monkeypatch):
    import email.message
    import io

    client = importer.RelayClient('https://example.test', 'synthetic', 'a'*64)
    class Response:
        def __init__(self, body):
            self.body = io.BytesIO(body); self.headers = email.message.Message()
            self.headers['Content-Type'] = 'application/json'
        def __enter__(self): return self
        def __exit__(self, *args): return None
        def read(self, count): return self.body.read(count)
    for data in (b'{"items":[],"items":[]}', b' ' * (importer.MAX_RESPONSE_BYTES + 1)):
        monkeypatch.setattr(client.opener, 'open', lambda *args, body=data, **kwargs: Response(body))
        with pytest.raises(importer.TransientError): client.poll()


def test_importer_schema_upgrade_preserves_existing_recipe(tmp_path):
    from mise_api.storage import MIGRATIONS
    path = tmp_path / 'old.sqlite3'
    with sqlite3.connect(path) as db:
        for version in (1, 2):
            for statement in MIGRATIONS[version]:
                db.execute(statement)
        db.execute('PRAGMA user_version=2')
        db.execute("INSERT INTO import_receipts VALUES ('old', 'digest', NULL, 'before')")
    upgraded = RecipeStore(path); upgraded.initialize()
    with upgraded.write() as db:
        assert db.execute("SELECT fingerprint FROM import_receipts WHERE submission_id='old'").fetchone()[0] == 'digest'
        assert db.execute("SELECT name FROM sqlite_master WHERE name='relay_receipts'").fetchone()


def test_failed_ack_does_not_block_other_items_on_permanent_conflict(store):
    first, second = item(), item()
    class ConflictingRelay(FakeRelay):
        def ack(self, identity, digest, outcome):
            if identity == first['id']:
                raise importer.PermanentError('synthetic conflict')
            return super().ack(identity, digest, outcome)
    relay = ConflictingRelay([first, second])
    assert importer.sync_once(store, relay) == 1
    assert relay.acks == [(second['id'], second['digest'], 'review')]
    assert importer.status(store)['state']['state'] == 'attention'


def test_manual_and_relay_ids_cannot_alias(store):
    from mise_api.imports import resolve_submission
    relay_item = item()
    importer.process(store, relay_item)
    with pytest.raises(ConflictError):
        resolve_submission(store, relay_item['envelope'])
    manual_item = item("allow_identical")
    resolve_submission(store, manual_item['envelope'])
    with pytest.raises(ConflictError):
        importer.process(store, manual_item)


def test_ack_error_distinguishes_permanent_and_auth(monkeypatch):
    client = importer.RelayClient('https://example.test', 'synthetic', 'a'*64)
    for code, expected in [(409, importer.PermanentError), (401, importer.AuthError), (503, importer.TransientError)]:
        def fail(*args, code=code, **kwargs):
            raise urllib.error.HTTPError('https://example.test', code, 'error', {}, None)
        monkeypatch.setattr(client.opener, 'open', fail)
        with pytest.raises(expected): client.ack(str(uuid4()), 'a'*64, 'imported')


def test_exponential_backoff_and_jitter_remain_bounded(monkeypatch):
    delays = []
    delay = 30
    for _ in range(8):
        delay = importer.next_backoff(delay)
        delays.append(delay)
    assert delays == [60, 120, 240, 480, 900, 900, 900, 900]
    monkeypatch.setattr(importer.random, 'uniform', lambda low, high: low)
    assert importer.jittered_delay(60) == 48
    monkeypatch.setattr(importer.random, 'uniform', lambda low, high: high)
    assert importer.jittered_delay(60) == 72
    assert importer.jittered_delay(900) == 900


def test_pagination_handles_mutation_with_blocked_items_across_pages(store):
    blocked_a, blocked_b, valid_c = [item() for _ in range(3)]
    blocked_a['digest'] = 'a' * 64 if blocked_a['digest'] != 'a' * 64 else 'b' * 64
    blocked_b['duplicatePolicy'] = 'allow_identical'
    class MutatingRelay(FakeRelay):
        def __init__(self, values):
            super().__init__(values)
            self.offsets = []
        def poll(self, offset=0):
            self.offsets.append(offset)
            return super().poll(offset)
    relay = MutatingRelay([blocked_a, *[item() for _ in range(8)], blocked_b, valid_c])
    # Make the second item a repeated valid payload under a distinct ID; each successful ack
    # removes it from the live queue while blocked rows remain at the head.
    assert importer.sync_once(store, relay) == 9
    assert relay.offsets == [0, 2]
    assert len(relay.items) == 2
    assert importer.status(store)['state']['state'] == 'attention'


def test_pagination_progresses_when_ack_mutation_shrinks_page(store):
    blocked = item(); blocked['digest'] = 'f' * 64
    values = [blocked] + [item() for _ in range(20)]
    class MutatingRelay(FakeRelay):
        def __init__(self, items):
            super().__init__(items); self.offsets = []
        def poll(self, offset=0):
            self.offsets.append(offset)
            return super().poll(offset)
    relay = MutatingRelay(values)
    assert importer.sync_once(store, relay) == 20
    assert relay.items == [blocked]
    assert relay.offsets == [0, 1, 1]
    assert importer.status(store)['state']['state'] == 'attention'


def worker_request(operation='relay.health', arguments=None, identity=None):
    arguments = {'component': 'worker'} if arguments is None else arguments
    identity = str(uuid4()) if identity is None else identity
    fingerprint = hashlib.sha256(rfc8785.dumps({'operation': operation, 'arguments': arguments})).hexdigest()
    created = int(importer.time.time())
    return {'id': identity, 'operation': operation, 'arguments': arguments, 'fingerprint': fingerprint,
            'created': created, 'expiresAt': created + 180}


def test_worker_request_dispatch_is_allowlisted_and_uses_correlated_id():
    request = worker_request()

    class WorkerRelay:
        def __init__(self):
            self.items = [request]
            self.acks = []

        def poll_requests(self):
            return self.items

        def complete_request(self, identity, fingerprint, result):
            self.acks.append((identity, fingerprint, result))

    relay = WorkerRelay()
    assert importer.sync_requests_once(relay) == (1, False, False)
    assert relay.acks == [(request['id'], request['fingerprint'],
                           {'ok': True, 'result': {'component': 'worker', 'status': 'available'}})]
    unsupported = worker_request('recipe.get', {'recipeId': 'synthetic-only'})
    relay.items = [unsupported]
    assert importer.sync_requests_once(relay) == (1, False, False)
    assert relay.acks[-1] == (unsupported['id'], unsupported['fingerprint'],
                               {'ok': False, 'error': 'operation_disabled'})


def test_worker_request_rejects_digest_mismatch_and_expiry():
    request = worker_request()
    request['arguments'] = {'component': 'relay'}
    with pytest.raises(importer.PermanentError):
        importer.process_worker_request(request)
    expired = worker_request()
    expired['created'] = 1
    expired['expiresAt'] = 2
    with pytest.raises(importer.PermanentError, match='expired'):
        importer.process_worker_request(expired)


def test_worker_completion_retry_leaves_request_pending_until_ack():
    request = worker_request()

    class WorkerRelay:
        def __init__(self):
            self.failed = True
            self.acks = []

        def poll_requests(self):
            return [request]

        def complete_request(self, identity, fingerprint, result):
            if self.failed:
                raise importer.TransientError('synthetic failure')
            self.acks.append((identity, fingerprint, result))

    relay = WorkerRelay()
    assert importer.sync_requests_once(relay) == (0, False, True)
    relay.failed = False
    assert importer.sync_requests_once(relay) == (1, False, False)
    assert len(relay.acks) == 1


def test_worker_batch_skips_malformed_head_and_processes_burst():
    requests = [worker_request() for _ in range(importer.MAX_WORKER_ITEMS)]
    malformed = dict(requests[0]); malformed['fingerprint'] = 'bad'
    requests[0] = malformed

    class WorkerRelay:
        def __init__(self):
            self.acks = []

        def poll_requests(self):
            return requests

        def complete_request(self, identity, fingerprint, result):
            self.acks.append(identity)

    relay = WorkerRelay()
    assert importer.sync_requests_once(relay) == (importer.MAX_WORKER_ITEMS - 1, True, False)
    assert relay.acks == [request['id'] for request in requests[1:]]


def test_worker_requests_run_even_when_recipe_sync_has_recoverable_failure(store):
    request = worker_request()

    class WorkerRelay:
        def __init__(self):
            self.completed = []

        def poll_requests(self):
            return [request]

        def complete_request(self, identity, fingerprint, result):
            self.completed.append(identity)

        def poll(self, offset=0):
            raise importer.TransientError('synthetic submission outage')

    relay = WorkerRelay()
    assert importer.sync_channels_once(store, relay) == (1, False, True)
    assert relay.completed == [request['id']]


def test_worker_completion_authorization_failure_is_fail_closed():
    request = worker_request()

    class WorkerRelay:
        def poll_requests(self):
            return [request]

        def complete_request(self, identity, fingerprint, result):
            raise importer.AuthError('synthetic authorization failure')

    with pytest.raises(importer.AuthError):
        importer.sync_requests_once(WorkerRelay())


def test_channel_authentication_failures_stop_remaining_channel_work(store):
    class WorkerPollAuthFailure:
        def __init__(self):
            self.recipe_poll_called = False

        def poll_requests(self):
            raise importer.AuthError('synthetic worker authorization failure')

        def poll(self, offset=0):
            self.recipe_poll_called = True
            return []

    relay = WorkerPollAuthFailure()
    with pytest.raises(importer.AuthError):
        importer.sync_channels_once(store, relay)
    assert not relay.recipe_poll_called

    request = worker_request()

    class RecipePollAuthFailure:
        def __init__(self):
            self.worker_completed = []

        def poll_requests(self):
            return [request]

        def complete_request(self, identity, fingerprint, result):
            self.worker_completed.append(identity)

        def poll(self, offset=0):
            raise importer.AuthError('synthetic recipe authorization failure')

    relay = RecipePollAuthFailure()
    with pytest.raises(importer.AuthError):
        importer.sync_channels_once(store, relay)
    assert relay.worker_completed == [request['id']]


@pytest.mark.parametrize('recipe_outcome', ['review', 'rejected', 'conflict'])
def test_combined_cycle_preserves_recipe_attention_and_last_success(store, recipe_outcome):
    class CombinedRelay(FakeRelay):
        def __init__(self, submissions, requests):
            super().__init__(submissions)
            self.requests = requests

        def poll_requests(self):
            return self.requests

        def complete_request(self, identity, fingerprint, result):
            return None

    baseline = CombinedRelay([item()], [worker_request()])
    _, attention, recoverable = importer.sync_channels_once(store, baseline)
    importer.persist_cycle_status(store, attention, recoverable)
    assert importer.status(store)['state']['state'] == 'ok'
    last_success = importer.status(store)['state']['last_success']
    assert last_success is not None

    if recipe_outcome == 'review':
        submissions = [item(), item()]
    elif recipe_outcome == 'rejected':
        invalid = item()
        invalid['envelope']['payload']['schemaVersion'] = 999
        invalid['digest'] = hashlib.sha256(rfc8785.dumps(invalid['envelope']['payload'])).hexdigest()
        submissions = [invalid]
    else:
        class ConflictingRelay(CombinedRelay):
            def ack(self, identity, digest, outcome):
                raise importer.PermanentError('synthetic acknowledgement conflict')
        submissions = [item()]

    relay_type = ConflictingRelay if recipe_outcome == 'conflict' else CombinedRelay
    relay = relay_type(submissions, [worker_request()])
    _, attention, recoverable = importer.sync_channels_once(store, relay)
    assert attention is True
    assert recoverable is False
    importer.persist_cycle_status(store, attention, recoverable)
    persisted = importer.status(store)['state']
    assert persisted['state'] == 'attention'
    assert persisted['last_success'] == last_success


def test_worker_request_rejects_unbounded_ttl_and_malformed_operation_arguments():
    too_long = worker_request()
    too_long['expiresAt'] += 181
    with pytest.raises(importer.PermanentError):
        importer.process_worker_request(too_long)
    malformed = worker_request(arguments={'component': ['worker']})
    assert importer.process_worker_request(malformed)[2] == {'ok': False, 'error': 'unsupported_operation'}


def test_recipe_retrieval_is_disabled_by_default_and_returns_canonical_revision(store):
    payload = json.loads((ROOT / 'contracts/fixture-synthetic-a.json').read_text())
    recipe_id = store.create(payload)
    search = worker_request('recipe.search', {'query': 'spiced tomato'})
    assert importer.process_worker_request(search, store)[2] == {'ok': False, 'error': 'operation_disabled'}

    identity, fingerprint, search_result = importer.process_worker_request(search, store, True)
    assert identity == search['id'] and fingerprint == search['fingerprint']
    assert search_result['ok'] is True
    assert search_result['result']['selectionRequired'] is False
    assert search_result['result']['total'] == 1
    match = search_result['result']['matches'][0]
    assert match == {'id': recipe_id, 'revision': 1, 'title': payload['recipe']['title'], 'category': None}
    assert 'recipe' not in match

    get = worker_request('recipe.get', {'recipeId': recipe_id})
    retrieved = importer.process_worker_request(get, store, True)[2]
    assert retrieved == {'ok': True, 'result': {'id': recipe_id, 'revision': 1,
                                                'updatedAt': store.get(recipe_id)['updated_at'],
                                                'recipe': payload}}


def test_recipe_search_requires_selection_for_ambiguous_matches_and_get_handles_missing(store):
    first = json.loads((ROOT / 'contracts/fixture-synthetic-a.json').read_text())
    second = json.loads(json.dumps(first))
    second['recipe']['title'] = 'Fixture: another spiced tomato dip'
    first_id, second_id = store.create(first), store.create(second)
    request = worker_request('recipe.search', {'query': 'tomato dip'})
    found = importer.process_worker_request(request, store, True)[2]['result']
    assert found['selectionRequired'] is True
    assert found['total'] == 2
    assert {match['id'] for match in found['matches']} == {first_id, second_id}

    missing = worker_request('recipe.get', {'recipeId': str(uuid4())})
    assert importer.process_worker_request(missing, store, True)[2] == {'ok': False, 'error': 'not_found'}


def test_recipe_search_rejects_empty_or_unbounded_queries(store):
    for query in ('!!!', 'x' * 201, ' '.join(f'term{index}' for index in range(21))):
        with pytest.raises(importer.PermanentError, match='search request'):
            importer.process_worker_request(worker_request('recipe.search', {'query': query}), store,
                                            recipe_retrieval_enabled=True)
