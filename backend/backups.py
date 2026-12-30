from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from config import APP_DIR, ensure_app_dir

LAST_GPT_FILE = APP_DIR / "last_gpt.json"


def save_last_gpt(
    partitions: list[dict[str, Any]],
    storage_type: str = "unknown",
    sector_size: int = 0,
    disk_size: int = 0,
    source: str = "mtk",
) -> dict[str, Any]:
    ensure_app_dir()
    import time

    payload = {
        "saved_at": time.time(),
        "source": source,
        "storage_type": storage_type,
        "sector_size": sector_size,
        "disk_size": disk_size,
        "partitions": partitions,
    }
    LAST_GPT_FILE.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return payload


def load_last_gpt() -> dict[str, Any] | None:
    if not LAST_GPT_FILE.is_file():
        return None
    try:
        data = json.loads(LAST_GPT_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("partitions"), list):
            return data
    except Exception:
        pass
    return None


def _safe_backup_path(backup_root: Path, folder: str, filename: str | None = None) -> Path:
    root = backup_root.resolve()
    target = (root / folder).resolve()
    if target != root and root not in target.parents:
        raise ValueError("Недопустимый путь папки бэкапа.")
    if filename is not None:
        fpath = (target / filename).resolve()
        if target not in fpath.parents:
            raise ValueError("Недопустимое имя файла.")
        return fpath
    return target


def list_backups(backup_dir: str, critical_partitions: list[str] | None = None) -> dict[str, Any]:
    root = Path(backup_dir) if backup_dir else (Path.home() / "FlashDeckBackups")
    last_gpt = load_last_gpt()
    expected_map: dict[str, int] = {}
    if last_gpt:
        for p in last_gpt.get("partitions", []):
            name = str(p.get("name", "")).strip()
            sz = int(p.get("size_bytes") or 0)
            if name and sz > 0:
                expected_map[name] = sz

    if not root.exists():
        return {
            "backup_dir": str(root),
            "folders": [],
            "missing_critical": list(critical_partitions or []),
            "missing_from_gpt": [],
            "has_gpt": bool(last_gpt),
        }

    folders: list[dict[str, Any]] = []
    good_part_names: set[str] = set()

    for entry in sorted(root.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if not entry.is_dir():
            continue
        files: list[dict[str, Any]] = []
        total_bytes = 0
        empty_count = 0
        partial_count = 0

        for f in sorted(entry.iterdir(), key=lambda p: p.name.lower()):
            if not f.is_file():
                continue
            try:
                st = f.stat()
            except Exception:
                continue
            size = st.st_size
            total_bytes += size
            stem = f.stem
            expected = expected_map.get(stem, 0)
            if size == 0:
                status = "empty"
                empty_count += 1
            elif expected > 0 and size < expected:
                status = "partial"
                partial_count += 1
            else:
                status = "ok"
                good_part_names.add(stem)

            files.append(
                {
                    "name": f.name,
                    "partition": stem,
                    "size_bytes": size,
                    "expected_bytes": expected,
                    "status": status,
                    "mtime": st.st_mtime,
                }
            )

        folders.append(
            {
                "name": entry.name,
                "path": str(entry),
                "mtime": entry.stat().st_mtime,
                "total_bytes": total_bytes,
                "file_count": len(files),
                "empty_count": empty_count,
                "partial_count": partial_count,
                "files": files,
            }
        )

    crit_list = [p for p in (critical_partitions or [])]
    missing_critical = [p for p in crit_list if p not in good_part_names]

    missing_from_gpt: list[str] = []
    if last_gpt:
        for p in last_gpt.get("partitions", []):
            name = str(p.get("name", "")).strip()
            if name and name not in {"userdata", "super", "cache", "flashinfo"} and name not in good_part_names:
                missing_from_gpt.append(name)

    return {
        "backup_dir": str(root),
        "folders": folders,
        "missing_critical": missing_critical,
        "missing_from_gpt": missing_from_gpt,
        "has_gpt": bool(last_gpt),
    }


def hash_backup_file(backup_dir: str, folder: str, filename: str) -> dict[str, Any]:
    root = Path(backup_dir) if backup_dir else (Path.home() / "FlashDeckBackups")
    fpath = _safe_backup_path(root, folder, filename)
    if not fpath.is_file():
        raise FileNotFoundError(f"Файл не найден: {filename}")
    h = hashlib.sha256()
    with fpath.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return {
        "folder": folder,
        "filename": filename,
        "size_bytes": fpath.stat().st_size,
        "sha256": h.hexdigest(),
    }


def delete_backup_file(backup_dir: str, folder: str, filename: str) -> dict[str, Any]:
    root = Path(backup_dir) if backup_dir else (Path.home() / "FlashDeckBackups")
    fpath = _safe_backup_path(root, folder, filename)
    if not fpath.is_file():
        raise FileNotFoundError(f"Файл не найден: {filename}")
    fpath.unlink()
    return {"ok": True, "deleted": str(fpath)}
