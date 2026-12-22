from fastapi.testclient import TestClient

from mise_api.main import app


def test_health_reports_service_status() -> None:
    response = TestClient(app).get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "mise-api"}
