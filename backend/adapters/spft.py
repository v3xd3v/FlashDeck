from __future__ import annotations

import os
import re
import shutil
import subprocess
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from config import APP_DIR, ensure_app_dir, resolve_spft
from scatter import parse_scatter_file

CHIP_RE = re.compile(r"(MT[0-9]{4}[A-Z]?|ELBRUS)", re.IGNORECASE)

# Workaround for SP Flash Tool v5 on newer Linux kernels (cdc_acm returns EOPNOTSUPP/95 on TIOCCBRK)
_TIOCCBRK_SHIM_C = r"""
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <stdarg.h>
#include <sys/ioctl.h>

int ioctl(int fd, unsigned long request, ...) {
    static int (*real_ioctl)(int, unsigned long, ...) = 0;
    if (!real_ioctl) {
        real_ioctl = dlsym(RTLD_NEXT, "ioctl");
    }
    va_list ap;
    va_start(ap, request);
    void *arg = va_arg(ap, void *);
    va_end(ap);

    int rc = real_ioctl(fd, request, arg);
    if (rc == -1 && errno == EOPNOTSUPP && (request == TIOCCBRK || request == TIOCSBRK)) {
        errno = 0;
        return 0;
    }
    return rc;
}
"""


def _ensure_linux_tioccbrk_shim() -> Path | None:
    if os.name == "nt":
        return None
    workdir = _spft_workdir()
    so_path = workdir / "libspft_tioccbrk.so"
    if so_path.is_file():
        return so_path
    gcc = shutil.which("gcc")
    if not gcc:
        return None
    src_path = workdir / "libspft_tioccbrk.c"
    try:
        src_path.write_text(_TIOCCBRK_SHIM_C, encoding="utf-8")
        proc = subprocess.run(
            [gcc, "-shared", "-fPIC", "-O2", str(src_path), "-o", str(so_path), "-ldl"],
            capture_output=True,
            timeout=15,
        )
        if proc.returncode == 0 and so_path.is_file():
            return so_path
    except Exception:
        pass
    return None


def _spft_workdir() -> Path:
    ensure_app_dir()
    workdir = APP_DIR / "spft_workdir"
    workdir.mkdir(parents=True, exist_ok=True)
    return workdir


def _normalize_chip_name(raw: str | None) -> str:
    if raw:
        m = CHIP_RE.search(raw)
        if m:
            return m.group(1).upper()
    return "MT6580"


def _normalize_storage_type(raw: str | None) -> str:
    s = (raw or "").strip().upper()
    if "UFS" in s:
        return "UFS"
    if "NAND" in s:
        return "NAND"
    if "NOR" in s:
        return "NOR"
    return "EMMC"


def build_spft_env(spft_dir: str) -> dict[str, str]:
    env = dict(os.environ)
    if os.name != "nt":
        lib_paths = [spft_dir, str(Path(spft_dir) / "lib")]
        existing = env.get("LD_LIBRARY_PATH", "")
        if existing:
            lib_paths.append(existing)
        env["LD_LIBRARY_PATH"] = ":".join(lib_paths)
        shim = _ensure_linux_tioccbrk_shim()
        if shim:
            prev_preload = env.get("LD_PRELOAD", "")
            env["LD_PRELOAD"] = f"{shim}:{prev_preload}" if prev_preload else str(shim)
    return env


def _write_config_xml(root: ET.Element) -> Path:
    workdir = _spft_workdir()
    out = workdir / f"spft_job_{uuid.uuid4().hex[:8]}.xml"
    tree = ET.ElementTree(root)
    ET.indent(tree, space="  ")
    tree.write(out, encoding="utf-8", xml_declaration=True)
    return out


def _base_config_root(
    chip_name: str,
    storage_type: str,
    da_path: str,
    scatter_path: str = "",
    auth_path: str = "",
    cert_path: str = "",
) -> tuple[ET.Element, ET.Element]:
    root = ET.Element("flashtool-config", {"version": "2.0"})
    general = ET.SubElement(root, "general")
    ET.SubElement(general, "chip-name").text = _normalize_chip_name(chip_name)
    ET.SubElement(general, "storage-type").text = _normalize_storage_type(storage_type)
    ET.SubElement(general, "download-agent").text = da_path
    ET.SubElement(general, "scatter").text = scatter_path
    if auth_path and Path(auth_path).is_file():
        ET.SubElement(general, "authentication").text = auth_path
    if cert_path and Path(cert_path).is_file():
        ET.SubElement(general, "certification").text = cert_path
    ET.SubElement(general, "rom-list")
    ET.SubElement(
        general,
        "connection",
        {
            "type": "BromUSB",
            "high-speed": "true",
            "power": "AutoDetect",
            "timeout-count": "3600000",
            "com-port": "",
        },
    )
    ET.SubElement(
        general,
        "log-info",
        {
            "log_on": "false",
            "log_path": str(_spft_workdir() / "logs"),
            "clean_hours": "2",
        },
    )
    commands = ET.SubElement(root, "commands")
    return root, commands


def _resolve_spft_or_raise(cfg: dict[str, Any]) -> tuple[str, str, str]:
    exe, spft_dir, da_path = resolve_spft(cfg)
    if not exe or not spft_dir:
        raise FileNotFoundError(
            "SP Flash Tool не найден. Укажи папку SP_Flash_Tool в Настройках."
        )
    if not da_path:
        raise FileNotFoundError(
            "Не найден Download Agent (MTK_AllInOne_DA.bin). Укажи путь к DA в Настройках."
        )
    return exe, spft_dir, da_path


def build_spft_write_cmd(
    cfg: dict[str, Any],
    partition: str,
    file_path: str,
    chip_name: str | None = None,
    storage_type: str | None = None,
    auto_reset: bool = False,
) -> tuple[list[str], str, dict[str, str], Path]:
    exe, spft_dir, da_path = _resolve_spft_or_raise(cfg)
    root, commands = _base_config_root(
        chip_name=chip_name or "MT6580",
        storage_type=storage_type or "EMMC",
        da_path=da_path,
        auth_path=cfg.get("auth_path", ""),
        cert_path=cfg.get("cert_path", ""),
    )
    dl_ws = ET.SubElement(commands, "download-withoutScatter")
    dl_list = ET.SubElement(dl_ws, "download-list")
    ET.SubElement(dl_list, "download-rom-item", {"partition": partition}).text = str(
        Path(file_path).resolve()
    )
    xml_path = _write_config_xml(root)

    cmd = [exe, "-r"]
    if auto_reset:
        cmd.append("-b")
    cmd.extend(["-i", str(xml_path)])
    return cmd, str(_spft_workdir()), build_spft_env(spft_dir), xml_path


def build_spft_scatter_cmd(
    cfg: dict[str, Any],
    scatter_path: str,
    partitions: list[str] | None = None,
    auto_reset: bool = False,
    file_overrides: dict[str, str] | None = None,
) -> tuple[list[str], str, dict[str, str], Path | None]:
    """Build a strict Download Only SP Flash Tool command from a scatter file."""
    exe, spft_dir, da_path = _resolve_spft_or_raise(cfg)
    scatter_p = Path(scatter_path).resolve()
    if not scatter_p.is_file():
        raise FileNotFoundError(f"Scatter-файл не найден: {scatter_path}")

    parsed = parse_scatter_file(str(scatter_p))
    selected_set = {p.strip().lower() for p in (partitions or []) if p.strip()}
    overrides_map = {k.strip().lower(): str(Path(v).resolve()) for k, v in (file_overrides or {}).items() if v}

    # If no subset or overrides requested, use SPFT's direct Download Only CLI invocation
    if not selected_set and not overrides_map:
        cmd = [exe, "-r", "-d", da_path, "-s", str(scatter_p), "-c", "download"]
        if cfg.get("cert_path") and Path(cfg["cert_path"]).is_file():
            cmd.extend(["-e", cfg["cert_path"]])
        if auto_reset:
            cmd.append("-b")
        return cmd, str(_spft_workdir()), build_spft_env(spft_dir), None

    root, commands = _base_config_root(
        chip_name=parsed.get("platform") or "MT6580",
        storage_type=parsed.get("storage") or "EMMC",
        da_path=da_path,
        scatter_path=str(scatter_p),
        auth_path=cfg.get("auth_path", ""),
        cert_path=cfg.get("cert_path", ""),
    )
    rom_list_el = root.find("./general/rom-list")
    assert rom_list_el is not None

    enabled_count = 0
    for idx, part in enumerate(parsed.get("partitions", [])):
        name = str(part.get("name", ""))
        key = name.lower()
        override_path = overrides_map.get(key)
        file_name = str(part.get("file_name") or "").strip()
        if override_path:
            img_path = Path(override_path)
        elif file_name and file_name.upper() != "NONE":
            img_path = (scatter_p.parent / file_name).resolve()
        else:
            continue
        should_enable = (key in selected_set or key in overrides_map) and img_path.is_file()
        if should_enable:
            enabled_count += 1
        ET.SubElement(
            rom_list_el,
            "rom",
            {
                "enable": "true" if should_enable else "false",
                "index": str(idx),
                "partition": name,
            },
        ).text = str(img_path)

    if enabled_count == 0:
        raise ValueError(
            "Ни для одного выбранного раздела не найден файл образа рядом со scatter-файлом."
        )

    dl_only = ET.SubElement(commands, "download-only")
    ET.SubElement(dl_only, "da-download-all")
    xml_path = _write_config_xml(root)

    cmd = [exe, "-r"]
    if auto_reset:
        cmd.append("-b")
    cmd.extend(["-i", str(xml_path)])
    return cmd, str(_spft_workdir()), build_spft_env(spft_dir), xml_path
