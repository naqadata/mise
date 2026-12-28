from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from mise_api.imports import resolve_submission
from mise_api.main import create_app
from mise_api.storage import ConflictError

ROOT = Path(__file__).resolve().parents[2]
HEADERS = {"origin": "http://localhost:8000"}


def fixture():
    return json.loads((ROOT / 'contracts/fixture-synthetic-a.json').read_text())


@pytest.fixture
def api(tmp_path):
    with TestClient(create_app(database_path=tmp_path / 'db.sqlite3'), base_url='http://localhost:8000') as client:
        yield client


def confirm(api, submission_id, data, policy='review', confirmed=True):
    return api.post('/api/imports/confirm', headers=HEADERS, json={'confirmed': confirmed, 'submission': {'submissionId': submission_id, 'duplicatePolicy': policy, 'payload': data}})


def test_preview_consent_duplicate_cancel_and_export(api):
    data = fixture()
    invalid = api.post('/api/imports/preview', headers=HEADERS, json={})
    assert invalid.status_code == 422
    result = api.post('/api/imports/preview', headers=HEADERS, json=data)
    assert result.status_code == 200 and result.headers['cache-control'] == 'no-store'
    preview = result.json()
    assert preview['payload'] == data and preview['duplicate'] is None
    assert api.get('/api/recipes').json()['items'] == []
    assert confirm(api, preview['submissionId'], data, confirmed=False).status_code == 422
    assert api.get('/api/recipes').json()['items'] == []
    imported = confirm(api, preview['submissionId'], data).json()
    assert imported['status'] == 'imported'
    assert confirm(api, preview['submissionId'], data).json()['status'] == 'replayed'
    export = api.get('/api/recipes/' + imported['recipeId'] + '/export').json()
    assert export == data
    duplicate = api.post('/api/imports/preview', headers=HEADERS, json=export).json()
    assert duplicate['duplicate']['id'] == imported['recipeId']
    assert confirm(api, duplicate['submissionId'], export).json()['status'] == 'duplicate'
    assert len(api.get('/api/recipes').json()['items']) == 1
    assert confirm(api, duplicate['submissionId'], export, 'allow_identical').json()['status'] == 'imported'
    assert len(api.get('/api/recipes').json()['items']) == 2
    changed = fixture()
    changed['recipe']['notes'] = [{'kind': 'tip', 'text': 'Synthetic variant'}]
    assert confirm(api, str(uuid4()), changed).json()['status'] == 'imported'
    assert confirm(api, preview['submissionId'], changed).status_code == 409


def test_preview_import_and_api_preserve_structured_count_yield_and_culinary_units(api):
    data = fixture()
    data['recipe']['yield'] = {
        'display': '2 sandwiches',
        'measurement': {'quantity': {'kind': 'exact', 'value': {'n': 2, 'd': 1}}, 'unit': 'count', 'approximate': False},
    }
    item = data['recipe']['ingredientGroups'][0]['items'][0]
    item['display'] = '1 tbsp olive oil'
    item['measurement'] = {'quantity': {'kind': 'exact', 'value': {'n': 1, 'd': 1}}, 'unit': 'tbsp_us', 'approximate': False}

    preview = api.post('/api/imports/preview', headers=HEADERS, json=data)
    assert preview.status_code == 200
    assert preview.json()['payload']['recipe']['yield'] == data['recipe']['yield']
    imported = confirm(api, preview.json()['submissionId'], data).json()
    recipe = api.get('/api/recipes/' + imported['recipeId']).json()['payload']['recipe']
    assert recipe['yield'] == data['recipe']['yield']
    assert recipe['ingredientGroups'][0]['items'][0]['measurement'] == item['measurement']
    assert api.get('/api/recipes/' + imported['recipeId'] + '/export').json() == data


def test_concurrent_submissions_recheck_inside_transaction(api):
    store = api.app.state.recipe_store
    data = fixture()
    submissions = [{'submissionId': str(uuid4()), 'duplicatePolicy': 'review', 'payload': data} for _ in range(2)]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda submission: resolve_submission(store, submission), submissions))
    assert sorted(result['status'] for result in results) == ['duplicate', 'imported']
    with store.write() as db:
        assert db.execute('SELECT COUNT(*) FROM recipes').fetchone()[0] == 1
        assert db.execute('SELECT COUNT(*) FROM import_receipts').fetchone()[0] == 1
    changed = fixture()
    changed['recipe']['title'] = 'Synthetic different title'
    accepted = next(s for s in submissions if resolve_submission(store, s)['status'] == 'replayed')
    with pytest.raises(ConflictError):
        resolve_submission(store, {**accepted, 'payload': changed})


def test_validation_and_origin(api):
    headers = {**HEADERS, 'content-type': 'application/json'}
    assert api.post('/api/imports/preview', json=fixture()).status_code == 403
    assert api.post('/api/imports/preview', headers=headers, content='{"a":1,"a":2}').status_code == 422
    assert api.post('/api/imports/preview', headers=headers, content=' ' * 102401).status_code == 413
    assert confirm(api, str(uuid4()), fixture(), confirmed=False).status_code == 422


def test_concurrent_replay_and_receipt_survives_delete(api):
    store = api.app.state.recipe_store
    envelope = {'submissionId': str(uuid4()), 'duplicatePolicy': 'review', 'payload': fixture()}
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: resolve_submission(store, envelope), range(2)))
    assert sorted(item['status'] for item in results) == ['imported', 'replayed']
    recipe_id = results[0]['recipeId']
    assert results[1]['recipeId'] == recipe_id
    store.delete(recipe_id, 1)
    assert resolve_submission(store, envelope) == {'status': 'replayed', 'recipeId': None}
    assert store.list(10, 0) == []


def test_preview_race_forces_duplicate_review(api):
    data = fixture()
    first = api.post('/api/imports/preview', headers=HEADERS, json=data).json()
    second = api.post('/api/imports/preview', headers=HEADERS, json=data).json()
    assert first['duplicate'] is None and second['duplicate'] is None
    assert confirm(api, first['submissionId'], data).json()['status'] == 'imported'
    assert confirm(api, second['submissionId'], data).json()['status'] == 'duplicate'
