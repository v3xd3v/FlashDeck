from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any


def parse_scatter_file(path_str: str) -> dict[str, Any]:
    path = Path(path_str)
    if not path.is_file():
        raise FileNotFoundError(f"Файл не найден: {path_str}")
    text = path.read_text(encoding="utf-8", errors="replace")
    stripped = text.lstrip()
    if stripped.startswith("<?xml") or "<root" in stripped[:200].lower():
        return _parse_xml_scatter(path, text)
    return _parse_txt_scatter(path, text)


def _parse_txt_scatter(path: Path, text: str) -> dict[str, Any]:
    platform = ""
    storage = ""
    partitions: list[dict[str, Any]] = []
    cur: dict[str, Any] = {}

    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("- partition_index:"):
            if cur and cur.get("name"):
                partitions.append(cur)
            cur = {}
            continue
        m = re.match(r"([a-zA-Z0-9_]+)\s*:\s*(.*)$", line)
        if not m:
            continue
        key, val = m.group(1), m.group(2).strip()
        if not cur and key == "platform":
            platform = val
        elif not cur and key == "storage":
            storage = val
        elif key == "partition_name":
            cur["name"] = val
        elif key == "file_name":
            cur["file_name"] = "" if val.upper() == "NONE" else val
        elif key == "linear_start_addr":
            cur["start_addr"] = val
        elif key == "partition_size":
            cur["size_hex"] = val
            try:
                cur["size_bytes"] = int(val, 16)
            except ValueError:
                cur["size_bytes"] = 0
        elif key == "is_download":
            cur["is_download"] = val.lower() == "true"
        elif key == "type":
            cur["type"] = val

    if cur and cur.get("name"):
        partitions.append(cur)

    return {
        "source": str(path),
        "format": "txt",
        "platform": platform,
        "storage": storage,
        "partitions": partitions,
    }


def _parse_xml_scatter(path: Path, text: str) -> dict[str, Any]:
    root = ET.fromstring(text)
    platform = ""
    storage = ""
    partitions: list[dict[str, Any]] = []

    gen = root.find(".//general")
    if gen is not None:
        p = gen.findtext("platform")
        if p:
            platform = p.strip()
        st = gen.findtext("storage")
        if st:
            storage = st.strip()

    for elem in root.iter():
        if elem.tag.lower() in {"pt", "partition_index"}:
            name = (elem.findtext("partition_name") or "").strip()
            if not name:
                continue
            fname = (elem.findtext("file_name") or "").strip()
            size_hex = (elem.findtext("partition_size") or "0x0").strip()
            start_addr = (elem.findtext("linear_start_addr") or "0x0").strip()
            is_dl = (elem.findtext("is_download") or "false").strip().lower() == "true"
            try:
                size_bytes = int(size_hex, 16)
            except ValueError:
                size_bytes = 0
            partitions.append(
                {
                    "name": name,
                    "file_name": "" if fname.upper() == "NONE" else fname,
                    "start_addr": start_addr,
                    "size_hex": size_hex,
                    "size_bytes": size_bytes,
                    "is_download": is_dl,
                }
            )

    return {
        "source": str(path),
        "format": "xml",
        "platform": platform,
        "storage": storage,
        "partitions": partitions,
    }
