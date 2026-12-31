from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from config import APP_DIR, ensure_app_dir, resolve_mtk


def _mtk_workdir() -> str:
    """Use a writable user directory so mtkclient can write hwparam.json without root issues."""
    ensure_app_dir()
    workdir = APP_DIR / "mtk_workdir"
    workdir.mkdir(parents=True, exist_ok=True)
    return str(workdir)


_NO_BASE_FLAGS_CMDS = {"fs", "devices", "script", "multi"}


def build_mtk_cmd(
    cfg: dict[str, Any],
    args: list[str],
    use_configured_files: bool = True,
) -> tuple[list[str], str]:
    py, mtk_py = resolve_mtk(cfg)
    if not py or not mtk_py:
        raise FileNotFoundError(
            "mtkclient не найден. Укажи папку с mtk.py в Diagnostics / Settings."
        )
    cmd = [py, mtk_py]
    cmd.extend(args)

    # IMPORTANT: mtkclient V2.1.4 attaches `parents=[base]` to every subcommand parser.
    # Passing --preloader/--loader/--auth/--cert/--debugmode BEFORE the subcommand causes
    # argparse subparser defaults (None/False) to silently overwrite them!
    skip_flags = bool(args) and args[0] in _NO_BASE_FLAGS_CMDS
    if use_configured_files and not skip_flags:
        if cfg.get("loader_path") and Path(cfg["loader_path"]).is_file() and "--loader" not in args:
            cmd.extend(["--loader", cfg["loader_path"]])
        if cfg.get("preloader_path") and Path(cfg["preloader_path"]).is_file() and "--preloader" not in args:
            cmd.extend(["--preloader", cfg["preloader_path"]])
        if cfg.get("auth_path") and Path(cfg["auth_path"]).is_file() and "--auth" not in args:
            cmd.extend(["--auth", cfg["auth_path"]])
        if cfg.get("cert_path") and Path(cfg["cert_path"]).is_file() and "--cert" not in args:
            cmd.extend(["--cert", cfg["cert_path"]])
        if cfg.get("mtk_debug") and "--debugmode" not in args:
            cmd.append("--debugmode")
    return cmd, _mtk_workdir()


# Real mtkclient V2.1.4 printgpt line:
# protect1:       Offset 0x0000000008800000, Length 0x0000000000a00000, Flags 0x0000000000000000, UUID ..., Type EFI_BASIC_DATA
GPT_RE_V2 = re.compile(
    r"^([a-zA-Z0-9_.\-]+):\s+Offset\s+(0x[0-9a-fA-F]+),?\s*Length\s+(0x[0-9a-fA-F]+)(?:.*?Type\s+(\S+))?",
    re.IGNORECASE,
)
# Older mtkclient printgpt line:
# Name: boot_a         Offset: 0x0000000012345000, Length: 0x0000000004000000, Flags: 0x0000000000000000
GPT_RE_PRIMARY = re.compile(
    r"Name:\s*(\S+)\s+Offset:\s*(0x[0-9a-fA-F]+),?\s*Length:\s*(0x[0-9a-fA-F]+)",
    re.IGNORECASE,
)
# Alternate table format: | 01 | boot_a | 0x... | 0x... |
GPT_RE_ALT = re.compile(
    r"^\s*\|\s*\d+\s*\|\s*([a-zA-Z0-9_.\-]+)\s*\|\s*(0x[0-9a-fA-F]+)\s*\|\s*(0x[0-9a-fA-F]+)",
)


# Disk geometry line in mtkclient printgpt:
# Total disk size:0x0000001dcb019000, sectors:0x0000000001dcb019
DISK_SIZE_RE = re.compile(r"Total disk size:\s*(0x[0-9a-fA-F]+),?\s*sectors:\s*(0x[0-9a-fA-F]+)", re.IGNORECASE)
CPU_RE = re.compile(r"CPU:\s*([A-Za-z0-9_.\-/]+)", re.IGNORECASE)


def parse_mtk_cpu_name(output: str) -> str:
    m = CPU_RE.search(output)
    if not m:
        return ""
    raw = m.group(1).strip().split("/")[0].strip()
    raw = re.sub(r"[^A-Za-z0-9_.\-]+", "_", raw).strip("._-")
    return raw[:32]


def parse_mtk_storage_info(output: str) -> dict[str, Any]:
    m = DISK_SIZE_RE.search(output)
    if not m:
        return {"storage_type": "unknown", "sector_size": 0, "disk_size": 0}
    try:
        disk_size = int(m.group(1), 16)
        sectors = int(m.group(2), 16)
        sector_size = disk_size // sectors if sectors > 0 else 0
    except Exception:
        return {"storage_type": "unknown", "sector_size": 0, "disk_size": 0}
    if sector_size == 4096:
        stype = "ufs"
    elif sector_size == 512:
        stype = "emmc"
    else:
        stype = "unknown"
    return {"storage_type": stype, "sector_size": sector_size, "disk_size": disk_size}


def parse_mtk_gpt_output(output: str) -> list[dict[str, Any]]:
    partitions: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in output.splitlines():
        line = raw.strip()
        part_type = ""
        m = GPT_RE_V2.search(line)
        if m:
            name, offset_hex, length_hex = m.group(1), m.group(2), m.group(3)
            part_type = m.group(4) or ""
        else:
            m = GPT_RE_PRIMARY.search(line) or GPT_RE_ALT.search(line)
            if not m:
                continue
            name, offset_hex, length_hex = m.group(1), m.group(2), m.group(3)
        if name in seen:
            continue
        seen.add(name)
        try:
            size_bytes = int(length_hex, 16)
        except ValueError:
            size_bytes = 0
        partitions.append(
            {
                "name": name,
                "start_addr": offset_hex,
                "size_hex": length_hex,
                "size_bytes": size_bytes,
                "type": part_type,
                "source": "mtk_gpt",
            }
        )
    return partitions
