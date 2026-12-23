from __future__ import annotations

import io
import sys
import tarfile
from pathlib import Path
from typing import Self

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


def test_copy_counts_real_bytes_and_rejects_untruthful_member(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(deploy_archive, "MAX_FILE_BYTES", 4)
    monkeypatch.setattr(deploy_archive, "MAX_TOTAL_BYTES", 6)
    with pytest.raises(ArchiveError, match="declared"):
        deploy_archive.copy_member(io.BytesIO(b"abc"), io.BytesIO(), 2, 0)
    with pytest.raises(ArchiveError, match="does not match"):
        deploy_archive.copy_member(io.BytesIO(b"a"), io.BytesIO(), 2, 0)
    with pytest.raises(ArchiveError, match="size limit"):
        deploy_archive.copy_member(io.BytesIO(b"abcde"), io.BytesIO(), 5, 0)
    with pytest.raises(ArchiveError, match="size limit"):
        deploy_archive.copy_member(io.BytesIO(b"abcd"), io.BytesIO(), 4, 3)
    output = io.BytesIO()
    assert deploy_archive.copy_member(io.BytesIO(b"abc"), output, 3, 3) == 6
    assert output.getvalue() == b"abc"


def test_unpack_checks_returned_bytes_even_if_archive_header_understates_size(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class FakeArchive:
        def __enter__(self) -> Self:
            return self

        def __exit__(self, *_args: object) -> None:
            pass

        def __iter__(self):  # type: ignore[no-untyped-def]
            entry = tarfile.TarInfo("package.json")
            entry.size = 2
            return iter([entry])

        def extractfile(self, _entry: tarfile.TarInfo) -> io.BytesIO:
            return io.BytesIO(b"too long")

    stage = tmp_path / "stage"
    stage.mkdir()
    monkeypatch.setattr(deploy_archive.tarfile, "open", lambda *_args, **_kwargs: FakeArchive())
    with pytest.raises(ArchiveError, match="declared"):
        unpack(tmp_path / "input.tar", stage)
