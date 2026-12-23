from __future__ import annotations

import io
import sys
import tarfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import deploy_archive
from scripts.deploy_archive import ArchiveError, unpack


def make_archive(path: Path, members: list[tuple[str, bytes, bytes]]) -> None:
    with tarfile.open(path, "w") as tar:
        for name, kind, contents in members:
            info = tarfile.TarInfo(name)
            info.type = kind
            info.size = len(contents) if kind == tarfile.REGTYPE else 0
            if kind in {tarfile.SYMTYPE, tarfile.LNKTYPE}:
                info.linkname = "../../outside"
            tar.addfile(info, io.BytesIO(contents) if info.size else None)


def test_stages_only_source_as_unprivileged_data(tmp_path: Path) -> None:
    archive = tmp_path / "source.tar"
    stage = tmp_path / "stage"
    stage.mkdir()
    make_archive(archive, [("services/api/mise_api/main.py", tarfile.REGTYPE, b"synthetic")])
    unpack(archive, stage)
    result = stage / "services/api/mise_api/main.py"
    assert result.read_bytes() == b"synthetic"
    assert result.stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize(
    ("name", "kind"),
    [
        ("../outside", tarfile.REGTYPE),
        ("apps/web/../../outside", tarfile.REGTYPE),
        ("/apps/web/index.html", tarfile.REGTYPE),
        ("apps/web/link", tarfile.SYMTYPE),
        ("apps/web/link", tarfile.LNKTYPE),
        ("apps/web/device", tarfile.CHRTYPE),
        ("deploy/Dockerfile", tarfile.REGTYPE),
        ("compose.private.yaml", tarfile.REGTYPE),
        ("scripts/private-release-remote.sh", tarfile.REGTYPE),
    ],
)
def test_rejects_unsafe_or_privileged_inputs(tmp_path: Path, name: str, kind: bytes) -> None:
    archive = tmp_path / "source.tar"
    stage = tmp_path / "stage"
    stage.mkdir()
    make_archive(archive, [(name, kind, b"synthetic")])
    with pytest.raises(ArchiveError):
        unpack(archive, stage)
    assert not (tmp_path / "outside").exists()


def test_rejects_duplicate_paths(tmp_path: Path) -> None:
    archive = tmp_path / "source.tar"
    stage = tmp_path / "stage"
    stage.mkdir()
    make_archive(archive, [("package.json", tarfile.REGTYPE, b"a"), ("package.json", tarfile.REGTYPE, b"b")])
    with pytest.raises(ArchiveError, match="duplicate"):
        unpack(archive, stage)


def test_rejects_oversized_input_and_existing_stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    archive = tmp_path / "source.tar"
    stage = tmp_path / "stage"
    stage.mkdir()
    make_archive(archive, [("package.json", tarfile.REGTYPE, b"abcd")])
    monkeypatch.setattr(deploy_archive, "MAX_FILE_BYTES", 3)
    with pytest.raises(ArchiveError, match="size limit"):
        unpack(archive, stage)
    (stage / "existing").touch()
    with pytest.raises(ArchiveError, match="empty"):
        unpack(archive, stage)
