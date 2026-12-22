from fastapi.testclient import TestClient

from mise_api.main import app


def client() -> TestClient:
    return TestClient(app, base_url="http://localhost:8000")


def test_health_reports_service_status() -> None:
    response = client().get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "mise-api"}


def test_rejects_unlisted_host() -> None:
    response = client().get("/api/health", headers={"host": "outside.example"})

    assert response.status_code == 400


def test_mutations_require_exact_same_origin() -> None:
    missing = client().post("/api/future-mutation")
    foreign = client().post(
        "/api/future-mutation",
        headers={"origin": "https://outside.example", "host": "localhost:8000"},
    )
    mismatched_port = client().post(
        "/api/future-mutation",
        headers={"origin": "http://localhost:9000", "host": "localhost:8000"},
    )
    same_origin = client().post(
        "/api/future-mutation",
        headers={"origin": "http://localhost:8000", "host": "localhost:8000"},
    )

    assert missing.status_code == 403
    assert foreign.status_code == 403
    assert mismatched_port.status_code == 403
    assert same_origin.status_code == 404


def test_wildcard_host_allowlist_is_rejected() -> None:
    from mise_api.main import _host_values

    try:
        _host_values("*")
    except RuntimeError as error:
        assert "exact host allowlist" in str(error)
    else:
        raise AssertionError("wildcard Host allowlist was accepted")


def test_serves_compiled_index_and_assets(tmp_path) -> None:
    from mise_api.main import create_app

    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<main>Mise diagnostic</main>")
    (tmp_path / "assets" / "app.js").write_text("console.log('ready')")
    isolated = TestClient(create_app(tmp_path), base_url="http://localhost:8000")

    page = isolated.get("/")
    asset = isolated.get("/assets/app.js")

    assert page.status_code == 200
    assert "Mise diagnostic" in page.text
    assert asset.status_code == 200
    assert "console.log" in asset.text
