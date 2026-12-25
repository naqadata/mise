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


def test_v2_crud_update_and_canonical_export_roundtrip(api: TestClient) -> None:
    document = json.loads((ROOT / 'contracts/fixture-v2-synthetic.json').read_text())
    created = api.post('/api/recipes', json=document, headers=ORIGIN)
    assert created.status_code == 201
    url = created.headers['location']
    assert api.get(url).json()['payload'] == document
    edited = json.loads(json.dumps(document))
    edited['recipe']['title'] = 'Corrected synthetic v2 title'
    response = api.put(url, json=edited, headers={**ORIGIN, 'if-match': '"1"'})
    assert response.status_code == 204 and response.headers['etag'] == '"2"'
    exported = api.get(url + '/export')
    assert exported.json() == edited
    assert api.post('/api/recipes', content=exported.content, headers={**ORIGIN, 'content-type': 'application/json'}).status_code == 201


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


@pytest.mark.parametrize('version', [[], {}])
def test_malformed_schema_version_returns_client_error(api: TestClient, version: object) -> None:
    document = json.loads((ROOT / 'contracts/fixture-v2-synthetic.json').read_text())
    document['schemaVersion'] = version
    response = api.post('/api/recipes', json=document, headers=ORIGIN)
    assert response.status_code == 422


def test_integer_valued_float_rational_is_accepted_consistently(api: TestClient) -> None:
    document = json.loads((ROOT / 'contracts/fixture-v2-synthetic.json').read_text())
    document['recipe']['ingredientGroups'][0]['items'][0]['measurement']['quantity']['value']['n'] = 1.0
    assert api.post('/api/recipes', json=document, headers=ORIGIN).status_code == 201


@pytest.mark.parametrize(('fixture_name', 'version'), [
    ('fixture-synthetic-a.json', 1),
    ('fixture-v2-synthetic.json', 2),
])
def test_integral_decimal_schema_versions_are_accepted_from_actual_json(
    api: TestClient, fixture_name: str, version: int
) -> None:
    document = json.loads((ROOT / 'contracts' / fixture_name).read_text())
    document['schemaVersion'] = float(version)
    response = api.post(
        '/api/recipes',
        content=json.dumps(document),
        headers={**ORIGIN, 'content-type': 'application/json'},
    )
    assert response.status_code == 201
    record = api.get(response.headers['location']).json()
    assert record['payload']['schemaVersion'] == float(version)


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


def searchable_payload(title: str, category: str, tag: str, ingredient: str, step: str, total_seconds: int | None) -> dict:
    document = payload()
    recipe = document['recipe']
    recipe.update(title=title, category=category, tags=[tag], description='Synthetic test recipe')
    recipe['ingredientGroups'][0]['items'][0]['name'] = ingredient
    recipe['instructionGroups'][0]['steps'][0]['text'] = step
    if total_seconds is None:
        recipe.pop('times', None)
    else:
        recipe['times'] = {'total': {'display': f'{total_seconds // 60} minutes', 'minSeconds': total_seconds, 'maxSeconds': total_seconds}}
    return document


def test_sqlite_search_multi_term_ranking_filters_sorting_pagination_and_favorites(api: TestClient) -> None:
    documents = [
        searchable_payload('Tomato basil soup', 'Dinner', 'weeknight', 'tomato', 'finish with basil', 1800),
        searchable_payload('Basil beans', '  ＤＩＮＮＥＲ   ', 'quick', 'white beans', 'add tomato before serving', 3600),
        searchable_payload('Tomato toast', 'Lunch', 'quick', 'bread', 'toast until crisp', None),
    ]
    ids = [api.post('/api/recipes', json=document, headers=ORIGIN).headers['location'].rsplit('/', 1)[-1] for document in documents]

    response = api.post('/api/recipes/search', json={'query': 'TOMATO BASIL', 'sort': 'relevance'}, headers=ORIGIN)
    assert response.status_code == 200
    assert [item['id'] for item in response.json()['items']] == ids[:2]
    assert response.json()['total'] == 2
    assert response.json()['allTotal'] == 3
    assert response.json()['categoryIdentities'][ids[0]] == 'dinner'
    assert response.json()['categories'][0] == {'identity': 'dinner', 'label': 'Dinner', 'count': 2}
    assert response.json()['items'][1]['payload']['recipe']['category'] == '  ＤＩＮＮＥＲ   '

    combined = api.post('/api/recipes/search', json={
        'category': ' dinner ', 'tag': 'WEEKNIGHT', 'max_total_seconds': 2400, 'sort': 'name',
    }, headers=ORIGIN).json()
    assert [item['id'] for item in combined['items']] == [ids[0]]
    assert combined['total'] == 1 and combined['allTotal'] == 3
    searched_and_filtered = api.post('/api/recipes/search', json={'query': 'TOMATO', 'category': 'dinner'}, headers=ORIGIN).json()
    assert searched_and_filtered['total'] == 2 and searched_and_filtered['allTotal'] == 3

    favorite = api.post('/api/recipes/search', json={'favorites_only': True, 'favorite_ids': [ids[1]]}, headers=ORIGIN).json()
    assert [item['id'] for item in favorite['items']] == [ids[1]]

    by_time = api.post('/api/recipes/search', json={'sort': 'time'}, headers=ORIGIN).json()['items']
    assert [item['id'] for item in by_time] == [ids[0], ids[1], ids[2]]
    by_added = api.post('/api/recipes/search', json={'sort': 'added'}, headers=ORIGIN).json()['items']
    assert [item['id'] for item in by_added] == [ids[2], ids[1], ids[0]]
    limited = api.post('/api/recipes/search', json={'limit': 1, 'offset': 1}, headers=ORIGIN).json()
    assert limited['total'] == 3 and len(limited['items']) == 1 and limited['items'][0]['id'] == ids[0]
    assert api.post('/api/recipes/search', json={'query': 'tomato basil absent'}, headers=ORIGIN).json()['total'] == 0
    assert api.post('/api/recipes/search', json={'sort': 'unsupported'}, headers=ORIGIN).status_code == 422


def test_sqlite_search_paginates_beyond_the_old_library_limit(api: TestClient) -> None:
    for index in range(101):
        response = api.post('/api/recipes', json=searchable_payload(f'Synthetic result {index:03}', 'Dinner', 'test', 'beans', 'stir gently', 600), headers=ORIGIN)
        assert response.status_code == 201

    first = api.post('/api/recipes/search', json={'limit': 100}, headers=ORIGIN).json()
    second = api.post('/api/recipes/search', json={'limit': 100, 'offset': 100}, headers=ORIGIN).json()
    assert first['total'] == 101 and len(first['items']) == 100
    assert len(second['items']) == 1
    assert first['items'][0]['payload']['recipe']['title'] == 'Synthetic result 000'
    assert second['items'][0]['payload']['recipe']['title'] == 'Synthetic result 100'


def test_search_index_stays_current_after_recipe_update_and_delete(api: TestClient) -> None:
    document = searchable_payload('Searchable Original', 'Dinner', 'test', 'originalingredient', 'originalinstruction', 600)
    created = api.post('/api/recipes', json=document, headers=ORIGIN)
    assert created.status_code == 201
    recipe_url = created.headers['location']
    assert api.post('/api/recipes/search', json={'query': 'originalingredient'}, headers=ORIGIN).json()['total'] == 1

    updated = searchable_payload('Searchable Revised', 'Dinner', 'test', 'revisedingredient', 'revisedinstruction', 900)
    response = api.put(recipe_url, json=updated, headers={**ORIGIN, 'if-match': '"1"'})
    assert response.status_code == 204
    assert api.post('/api/recipes/search', json={'query': 'originalingredient'}, headers=ORIGIN).json()['total'] == 0
    assert api.post('/api/recipes/search', json={'query': 'revisedingredient'}, headers=ORIGIN).json()['total'] == 1

    deleted = api.delete(recipe_url, headers={**ORIGIN, 'if-match': '"2"'})
    assert deleted.status_code == 204
    assert api.post('/api/recipes/search', json={'query': 'revisedingredient'}, headers=ORIGIN).json()['total'] == 0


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
