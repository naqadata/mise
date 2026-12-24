from __future__ import annotations

import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from mise_api.main import create_app
from mise_api.storage import RecipeStore

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = {"origin": "http://localhost:8000"}


def payload() -> dict:
    result = json.loads((ROOT / "contracts/fixture-synthetic-a.json").read_text())
    result["recipe"]["tags"] = ["  DINNER ", "Dinner", "Ｃａｆé"]
    result["recipe"]["category"] = " Main  Dish "
    result["recipe"]["notes"] = [{"kind": "tip", "text": "Synthetic note"}]
    return result


@pytest.fixture
def api(tmp_path: Path):
    with TestClient(create_app(database_path=tmp_path / "db.sqlite3"), base_url="http://localhost:8000") as client:
        yield client


def test_crud_roundtrip_conflicts_and_receipts(api: TestClient) -> None:
    original = payload()
    created = api.post('/api/recipes', json=original, headers=ORIGIN)
    assert created.status_code == 201
    assert created.headers['etag'] == '"1"' and created.headers['cache-control'] == 'no-store'
    url = created.headers['location']
    record = api.get(url).json()
    assert created.json() == {"id": record["id"], "revision": 1}
    assert record['payload'] == original
    assert api.get('/api/recipes').json()['items'] == [record]
    exported = api.get(url + '/export')
    assert exported.json() == original
    assert json.loads(exported.content.decode('utf-8')) == original
    assert exported.headers['cache-control'] == 'no-store'
    copy = api.post('/api/recipes', content=exported.content, headers={**ORIGIN, 'content-type': 'application/json'})
    assert api.get(copy.headers['location'] + '/export').content == exported.content
    assert api.put(url, json=original, headers=ORIGIN).status_code == 428
    updated = api.put(url, json=original, headers={**ORIGIN, 'if-match': '"1"'})
    assert updated.status_code == 204 and updated.headers['etag'] == '"2"'
    assert api.put(url, json=original, headers={**ORIGIN, 'if-match': '"1"'}).status_code == 409
    store = api.app.state.recipe_store
    with store.write() as db:
        db.execute("INSERT INTO import_receipts VALUES ('synthetic', 'fingerprint', ?, 'now')", (record['id'],))
        metadata = db.execute('SELECT title, category, tags FROM recipe_metadata WHERE recipe_id = ?', (record['id'],)).fetchone()
        assert metadata['category'] == 'main dish'
        assert json.loads(metadata['tags']) == ['café', 'dinner']
    assert api.delete(url, headers={**ORIGIN, 'if-match': '"1"'}).status_code == 409
    assert api.delete(url, headers={**ORIGIN, 'if-match': '"2"'}).status_code == 204
    assert api.get(url).status_code == 404
    with store.write() as db:
        assert db.execute('SELECT recipe_id FROM import_receipts').fetchone()[0] is None
        assert db.execute('SELECT COUNT(*) FROM recipe_metadata WHERE recipe_id = ?', (record['id'],)).fetchone()[0] == 0


def test_invalid_bounded_and_origin_requests(api: TestClient) -> None:
    assert api.post('/api/recipes', json=payload()).status_code == 403
    assert api.post('/api/recipes', content='{}', headers=ORIGIN).status_code == 415
    assert api.post('/api/recipes', content='{"a":1,"a":2}', headers={**ORIGIN, 'content-type':'application/json'}).status_code == 422
    assert api.post('/api/recipes', content=' ' * 102401, headers={**ORIGIN, 'content-type':'application/json'}).status_code == 413
    assert api.post('/api/recipes', content='[' * 2000 + ']' * 2000, headers={**ORIGIN, 'content-type':'application/json'}).status_code == 422
    assert api.get('/api/recipes?limit=101').status_code == 422
    assert api.get('/api/recipes?offset=10001').status_code == 422
    assert api.get('/api/recipes/not-a-uuid').status_code == 422
    missing = '/api/recipes/3a9e339c-b39d-40ef-93b0-107971ba2222'
    assert api.delete(missing, headers={**ORIGIN, 'if-match': '"1"'}).status_code == 404
    assert api.delete(missing, headers={**ORIGIN, 'if-match': '1'}).status_code == 400


def test_taxonomy_suggestions_are_normalized_currently_used_and_bounded(api: TestClient) -> None:
    original = payload()
    created = api.post('/api/recipes', json=original, headers=ORIGIN)
    assert created.status_code == 201
    taxonomy = api.get('/api/taxonomy')
    assert taxonomy.status_code == 200
    assert taxonomy.headers['cache-control'] == 'no-store'
    assert taxonomy.json() == {'categories': ['main dish'], 'tags': ['café', 'dinner']}
    assert api.get('/api/taxonomy?query=%20CAFE%CC%81%20').json()['tags'] == ['café']
    assert api.get('/api/taxonomy?query=DIN').json()['tags'] == ['dinner']
    assert api.get('/api/taxonomy?limit=101').status_code == 422
    deleted = api.delete(created.headers['location'], headers={**ORIGIN, 'if-match': '"1"'})
    assert deleted.status_code == 204
    assert api.get('/api/taxonomy').json() == {'categories': [], 'tags': []}


def test_recipe_list_exposes_backend_normalized_category_identity_without_changing_payload(api: TestClient) -> None:
    identities = []
    originals = ["  ＣＡＦＥ\u0301  ", "café", "Straße", "STRASSE"]
    for category in originals:
        document = payload()
        document['recipe']['category'] = category
        created = api.post('/api/recipes', json=document, headers=ORIGIN)
        assert created.status_code == 201
        identities.append((created.headers['location'].rsplit('/', 1)[-1], category))

    result = api.get('/api/recipes?limit=100').json()
    records = {item['id']: item for item in result['items']}
    for recipe_id, original in identities:
        assert records[recipe_id]['payload']['recipe']['category'] == original
    assert [result['categoryIdentities'][recipe_id] for recipe_id, _ in identities] == [
        'café', 'café', 'strasse', 'strasse'
    ]


def test_concurrent_updates_only_one_succeeds(api: TestClient) -> None:
    url = api.post('/api/recipes', json=payload(), headers=ORIGIN).headers['location']
    def update(_):
        return api.put(url, json=payload(), headers={**ORIGIN, 'if-match': '"1"'}).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(update, range(2))) == [204, 409]


def test_upgrade_backfills_metadata(tmp_path: Path) -> None:
    path = tmp_path / 'old.sqlite3'
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE recipes (id TEXT PRIMARY KEY, revision INTEGER, created_at TEXT, updated_at TEXT, payload TEXT, fingerprint TEXT)')
        db.execute('INSERT INTO recipes VALUES (?, 1, ?, ?, ?, ?)', ('old', 'now', 'now', json.dumps(payload()), 'x'))
        db.execute('PRAGMA user_version=1')
    RecipeStore(path).initialize()
    with sqlite3.connect(path) as db:
        assert db.execute('SELECT category FROM recipe_metadata WHERE recipe_id = ?', ('old',)).fetchone() == ('main dish',)
