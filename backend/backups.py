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


def _folder_matches_gpt(part_names: set[str], gpt_names: set[str]) -> bool:
    if not part_names or not gpt_names:
        return False
    folder_ab = any(n.endswith(("_a", "_b")) for n in part_names)
    gpt_ab = any(n.endswith(("_a", "_b")) for n in gpt_names)
    if folder_ab != gpt_ab:
        return False
    overlap = len(part_names & gpt_names)
    return (overlap / len(part_names)) >= 0.5


def _load_folder_gpt(folder: Path) -> dict[str, Any] | None:
    snap = folder / "gpt.json"
    if not snap.is_file():
        return None
    try:
        data = json.loads(snap.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("partitions"), list):
            return data
    except Exception:
        pass
    return None


def _gpt_size_map(gpt: dict[str, Any] | None) -> dict[str, int]:
    out: dict[str, int] = {}
    if not gpt:
        return out
    for p in gpt.get("partitions", []):
        name = str(p.get("name", "")).strip()
        sz = int(p.get("size_bytes") or 0)
        if name and sz > 0:
            out[name] = sz
    return out


def list_backups(
    backup_dir: str,
    critical_partitions: list[str] | None = None,
    compare_gpt: bool = True,
) -> dict[str, Any]:
    root = Path(backup_dir) if backup_dir else (Path.home() / "FlashDeckBackups")
    last_gpt = load_last_gpt() if compare_gpt else None
    last_gpt_map = _gpt_size_map(last_gpt)
    last_gpt_names = set(last_gpt_map.keys())

    if not root.exists():
        return {
            "backup_dir": str(root),
            "folders": [],
            "missing_critical": [],
            "missing_from_gpt": [],
            "has_gpt": bool(last_gpt),
            "compare_gpt": compare_gpt,
            "gpt_matched_any": False,
        }

    folders: list[dict[str, Any]] = []
    good_part_names: set[str] = set()
    matched_last_gpt_parts: set[str] = set()
    gpt_matched_any = False

    for entry in sorted(root.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if not entry.is_dir():
            continue
        raw_files = [
            f
            for f in sorted(entry.iterdir(), key=lambda p: p.name.lower())
            if f.is_file() and f.suffix.lower() not in {".json", ".txt", ".log"}
        ]
        part_names = {f.stem for f in raw_files}

        folder_gpt = _load_folder_gpt(entry) if compare_gpt else None
        if folder_gpt is not None:
            expected_map = _gpt_size_map(folder_gpt)
            gpt_source = "folder"
            gpt_matched = True
        elif compare_gpt and last_gpt and _folder_matches_gpt(part_names, last_gpt_names):
            expected_map = last_gpt_map
            gpt_source = "last"
            gpt_matched = True
            gpt_matched_any = True
        else:
            expected_map = {}
            gpt_source = "none"
            gpt_matched = False

        files: list[dict[str, Any]] = []
        total_bytes = 0
        empty_count = 0
        partial_count = 0

        for f in raw_files:
            try:
                st = f.stat()
            except Exception:
                continue
            size = st.st_size
            total_bytes += size
            stem = f.stem
            expected = expected_map.get(stem, 0) if gpt_matched else 0
            if size == 0:
                status = "empty"
                empty_count += 1
            elif expected > 0 and size < expected:
                status = "partial"
                partial_count += 1
            else:
                status = "ok"
                good_part_names.add(stem)
                if gpt_source == "last":
                    matched_last_gpt_parts.add(stem)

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
                "gpt_matched": gpt_matched,
                "gpt_source": gpt_source,
                "files": files,
            }
        )

    crit_list = [p for p in (critical_partitions or [])]
    if compare_gpt and gpt_matched_any and last_gpt_names:
        # Only complain about critical partitions that actually exist on the matched GPT
        missing_critical = [
            p for p in crit_list if p in last_gpt_names and p not in matched_last_gpt_parts
        ]
    else:
        missing_critical = [p for p in crit_list if p not in good_part_names] if crit_list and good_part_names else []

    missing_from_gpt: list[str] = []
    if compare_gpt and last_gpt and gpt_matched_any:
        for p in last_gpt.get("partitions", []):
            name = str(p.get("name", "")).strip()
            if (
                name
                and name not in {"userdata", "super", "cache", "flashinfo"}
                and name not in matched_last_gpt_parts
            ):
                missing_from_gpt.append(name)

    return {
        "backup_dir": str(root),
        "folders": folders,
        "missing_critical": missing_critical,
        "missing_from_gpt": missing_from_gpt,
        "has_gpt": bool(last_gpt),
        "compare_gpt": compare_gpt,
        "gpt_matched_any": gpt_matched_any,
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
