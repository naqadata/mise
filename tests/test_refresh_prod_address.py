import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    "refresh_prod_address", Path(__file__).resolve().parents[1] / "scripts/refresh-prod-address.py"
)
assert spec and spec.loader
refresh_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(refresh_module)


def test_refresh_changes_only_addresses_and_is_idempotent(tmp_path: Path) -> None:
    config = tmp_path / "private.env"
    config.write_text("MISE_BIND_ADDRESS=172.25.1.2\nMISE_TRUSTED_CIDR=172.25.0.1/32\nKEEP=unchanged\n")
    config.chmod(0o600)
    route = [{"dev": "eth0", "prefsrc": "172.25.2.3", "gateway": "172.25.0.1"}]
    assert refresh_module.refresh(config, route)
    assert config.read_text() == "MISE_BIND_ADDRESS=172.25.2.3\nMISE_TRUSTED_CIDR=172.25.0.1/32\nKEEP=unchanged\n"
    assert config.stat().st_mode & 0o777 == 0o600
    assert not refresh_module.refresh(config, route)


@pytest.mark.parametrize("route", [[], [{"dev": "eth1", "prefsrc": "172.25.2.3", "gateway": "172.25.0.1"}],
                                    [{"dev": "eth0", "prefsrc": "8.8.8.8", "gateway": "172.25.0.1"}],
                                    [{"dev": "eth0", "prefsrc": "127.0.0.1", "gateway": "172.25.0.1"}],
                                    [{"dev": "eth0", "prefsrc": "172.25.0.1", "gateway": "172.25.0.1"}]])
def test_invalid_route_leaves_configuration_untouched(tmp_path: Path, route: list[dict[str, str]]) -> None:
    config = tmp_path / "private.env"
    original = "MISE_BIND_ADDRESS=172.25.1.2\nMISE_TRUSTED_CIDR=172.25.0.1/32\n"
    config.write_text(original)
    with pytest.raises(ValueError):
        refresh_module.refresh(config, route)
    assert config.read_text() == original


def test_duplicate_setting_is_rejected_before_write(tmp_path: Path) -> None:
    config = tmp_path / "private.env"
    original = "MISE_BIND_ADDRESS=172.25.1.2\nMISE_BIND_ADDRESS=172.25.1.3\nMISE_TRUSTED_CIDR=172.25.0.1/32\n"
    config.write_text(original)
    with pytest.raises(ValueError, match="exactly one"):
        refresh_module.refresh(config, [{"dev": "eth0", "prefsrc": "172.25.2.3", "gateway": "172.25.0.1"}])
    assert config.read_text() == original
