from __future__ import annotations

import json
import os
import platform
import shutil
from pathlib import Path
from typing import Any

APP_DIR = Path.home() / ".flashdeck"
CONFIG_FILE = APP_DIR / "config.json"
CUSTOM_COMMANDS_FILE = APP_DIR / "custom_commands.json"
DATA_DIR = Path(__file__).parent / "data"
ROOT_DIR = Path(__file__).parent.parent

DEFAULT_MTK_CANDIDATES = [
    Path.home() / "mtkclient",
    APP_DIR / "mtkclient",
    ROOT_DIR / "vendor" / "mtkclient",
    Path("C:/mtkclient"),
]


def _default_mtkclient_path() -> str:
    for p in DEFAULT_MTK_CANDIDATES:
        if (p / "mtk.py").exists():
            return str(p)
    return ""


def _default_backup_dir() -> str:
    return str(Path.home() / "FlashDeckBackups")


def _default_spft_path() -> str:
    exe_name = "flash_tool.exe" if os.name == "nt" else "flash_tool"
    candidates: list[Path] = []
    for base in (Path.home(), Path.home() / "Downloads", Path.home() / "Documents", Path("/opt")):
        if base.is_dir():
            for child in sorted(base.iterdir()):
                if child.is_dir() and "sp_flash_tool" in child.name.lower():
                    candidates.append(child)
    if os.name == "nt":
        for drive in ("C:/", "D:/"):
            dp = Path(drive)
            if dp.is_dir():
                for child in sorted(dp.iterdir()):
                    if child.is_dir() and "sp_flash_tool" in child.name.lower():
                        candidates.append(child)
    for p in candidates:
        if (p / exe_name).is_file():
            return str(p)
    return ""


def default_config() -> dict[str, Any]:
    return {
        "mtkclient_path": _default_mtkclient_path(),
        "spft_path": _default_spft_path(),
        "spft_da_path": "",
        "mtk_engine": "mtkclient",
        "adb_path": "",
        "fastboot_path": "",
        "backup_dir": _default_backup_dir(),
        "loader_path": "",
        "preloader_path": "",
        "auth_path": "",
        "cert_path": "",
        "mtk_debug": False,
        "auto_backup_critical": True,
        "auto_reset_after_mtk": False,
        "selected_brand": "generic",
    }


def ensure_app_dir() -> None:
    APP_DIR.mkdir(parents=True, exist_ok=True)


def load_config() -> dict[str, Any]:
    ensure_app_dir()
    cfg = default_config()
    if CONFIG_FILE.exists():
        try:
            saved = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                cfg.update(saved)
        except Exception:
            pass
    return cfg


def save_config(updates: dict[str, Any]) -> dict[str, Any]:
    ensure_app_dir()
    cfg = load_config()
    allowed = set(default_config().keys())
    for k, v in updates.items():
        if k in allowed:
            cfg[k] = v
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
    return cfg


def _resolve_binary(name: str, override: str = "") -> str | None:
    if override and Path(override).is_file():
        return str(Path(override))
    os_folder = "win" if os.name == "nt" else "linux"
    exe = f"{name}.exe" if os.name == "nt" else name
    bundled = ROOT_DIR / "bin" / os_folder / exe
    if bundled.is_file():
        return str(bundled)
    managed = APP_DIR / "platform-tools" / exe
    if managed.is_file():
        return str(managed)
    found = shutil.which(name)
    return found


def resolve_adb(cfg: dict[str, Any] | None = None) -> str | None:
    c = cfg or load_config()
    return _resolve_binary("adb", c.get("adb_path", ""))


def resolve_fastboot(cfg: dict[str, Any] | None = None) -> str | None:
    c = cfg or load_config()
    return _resolve_binary("fastboot", c.get("fastboot_path", ""))


def resolve_mtk(cfg: dict[str, Any] | None = None) -> tuple[str | None, str | None]:
    """Return (python_executable, mtk_py_path) if available."""
    c = cfg or load_config()
    mtk_dir_raw = c.get("mtkclient_path", "") or _default_mtkclient_path()
    if not mtk_dir_raw:
        return None, None
    mtk_dir = Path(mtk_dir_raw)
    mtk_py = mtk_dir / "mtk.py"
    if not mtk_py.is_file():
        return None, None

    # Prefer mtkclient's own venv so we reuse pyusb/pycryptodome without polluting FlashDeck's env
    candidates = [
        mtk_dir / "venv" / "bin" / "python",
        mtk_dir / ".venv" / "bin" / "python",
        mtk_dir / "venv" / "Scripts" / "python.exe",
        mtk_dir / ".venv" / "Scripts" / "python.exe",
    ]
    for py in candidates:
        if py.is_file():
            return str(py), str(mtk_py)

    sys_py = shutil.which("python3") or shutil.which("python")
    return sys_py, str(mtk_py)


def resolve_spft(cfg: dict[str, Any] | None = None) -> tuple[str | None, str | None, str | None]:
    """Return (flash_tool_exe, spft_dir, da_path) if available."""
    c = cfg or load_config()
    exe_name = "flash_tool.exe" if os.name == "nt" else "flash_tool"
    raw = (c.get("spft_path") or "").strip() or _default_spft_path()
    if not raw:
        return None, None, None
    p = Path(raw)
    if p.is_file() and p.name.lower().startswith("flash_tool"):
        spft_dir = p.parent
        exe = p
    elif p.is_dir():
        spft_dir = p
        exe = p / exe_name
    else:
        return None, None, None
    if not exe.is_file():
        return None, None, None

    da_override = (c.get("spft_da_path") or "").strip()
    da_path: str | None = None
    if da_override and Path(da_override).is_file():
        da_path = str(Path(da_override))
    elif (spft_dir / "MTK_AllInOne_DA.bin").is_file():
        da_path = str(spft_dir / "MTK_AllInOne_DA.bin")
    return str(exe), str(spft_dir), da_path


def load_brands() -> list[dict[str, Any]]:
    path = DATA_DIR / "brands.json"
    return json.loads(path.read_text(encoding="utf-8"))


def get_brand(brand_id: str) -> dict[str, Any]:
    brands = load_brands()
    for b in brands:
        if b["id"] == brand_id:
            return b
    return brands[0]


def load_commands() -> list[dict[str, Any]]:
    base = json.loads((DATA_DIR / "commands.json").read_text(encoding="utf-8"))
    custom = load_custom_commands()
    return base + custom


def load_custom_commands() -> list[dict[str, Any]]:
    ensure_app_dir()
    if not CUSTOM_COMMANDS_FILE.exists():
        return []
    try:
        data = json.loads(CUSTOM_COMMANDS_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_custom_commands(items: list[dict[str, Any]]) -> None:
    ensure_app_dir()
    CUSTOM_COMMANDS_FILE.write_text(json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8")


def get_platform_info() -> dict[str, str]:
    return {
        "os": os.name,
        "system": platform.system(),
        "release": platform.release(),
        "arch": platform.machine(),
    }
