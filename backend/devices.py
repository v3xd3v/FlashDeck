from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

from config import resolve_adb, resolve_fastboot
from runner import run_quick

MTK_USB_IDS: dict[tuple[str, str], dict[str, str]] = {
    ("0e8d", "0003"): {"label": "MediaTek BROM (BootROM)", "mode": "mtk_brom"},
    ("0e8d", "2000"): {"label": "MediaTek Preloader", "mode": "mtk_preloader"},
    ("0e8d", "2001"): {"label": "MediaTek Preloader", "mode": "mtk_preloader"},
    ("0e8d", "201d"): {"label": "MediaTek Preloader", "mode": "mtk_preloader"},
    ("0e8d", "20ff"): {"label": "MediaTek Preloader", "mode": "mtk_preloader"},
    ("0e8d", "3000"): {"label": "MediaTek Preloader", "mode": "mtk_preloader"},
    ("0e8d", "6000"): {"label": "MediaTek Preloader (VCOM)", "mode": "mtk_preloader"},
    ("22d9", "0006"): {"label": "OPPO/Realme MTK Preloader", "mode": "mtk_preloader"},
    ("1004", "6000"): {"label": "LG MTK Preloader", "mode": "mtk_preloader"},
    ("0fce", "f200"): {"label": "Sony MTK BROM", "mode": "mtk_brom"},
}


async def scan_adb_devices(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    adb = resolve_adb(cfg)
    if not adb:
        return []
    code, out, _ = await run_quick([adb, "devices", "-l"], timeout=3.5)
    if code != 0:
        return []
    devices: list[dict[str, Any]] = []
    for line in out.splitlines():
        line = line.strip()
        if not line or line.startswith("List of devices") or line.startswith("*"):
            continue
        parts = line.split()
        if len(parts) < 2:
            continue
        serial, state = parts[0], parts[1]
        meta = " ".join(parts[2:])
        model_m = re.search(r"model:(\S+)", meta)
        device_m = re.search(r"device:(\S+)", meta)
        prod_m = re.search(r"product:(\S+)", meta)
        mode = "adb"
        if state == "recovery":
            mode = "recovery"
        elif state == "sideload":
            mode = "sideload"
        elif state == "unauthorized":
            mode = "adb_unauthorized"
        devices.append(
            {
                "id": f"adb:{serial}",
                "serial": serial,
                "protocol": "adb",
                "mode": mode,
                "state": state,
                "label": model_m.group(1) if model_m else (device_m.group(1) if device_m else serial),
                "product": prod_m.group(1) if prod_m else "",
                "device_code": device_m.group(1) if device_m else "",
            }
        )
    return devices


async def scan_fastboot_devices(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    fb = resolve_fastboot(cfg)
    if not fb:
        return []
    code, out, _ = await run_quick([fb, "devices"], timeout=3.5)
    if code != 0:
        return []
    devices: list[dict[str, Any]] = []
    for line in out.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) < 2:
            continue
        serial, state = parts[0], parts[1]
        devices.append(
            {
                "id": f"fastboot:{serial}",
                "serial": serial,
                "protocol": "fastboot",
                "mode": "fastboot",
                "state": state,
                "label": f"Fastboot ({serial})",
                "product": "",
                "device_code": "",
            }
        )
    return devices


def _scan_mtk_linux_sysfs() -> list[dict[str, Any]]:
    base = Path("/sys/bus/usb/devices")
    if not base.exists():
        return []
    found: list[dict[str, Any]] = []
    for dev in base.iterdir():
        vid_f = dev / "idVendor"
        pid_f = dev / "idProduct"
        if not (vid_f.is_file() and pid_f.is_file()):
            continue
        try:
            vid = vid_f.read_text(encoding="utf-8").strip().lower()
            pid = pid_f.read_text(encoding="utf-8").strip().lower()
        except Exception:
            continue
        info = MTK_USB_IDS.get((vid, pid))
        if not info:
            continue
        serial = ""
        try:
            sf = dev / "serial"
            if sf.is_file():
                serial = sf.read_text(encoding="utf-8").strip()
        except Exception:
            pass
        found.append(
            {
                "id": f"mtk:{vid}:{pid}:{dev.name}",
                "serial": serial or f"{vid}:{pid}",
                "protocol": "mtk",
                "mode": info["mode"],
                "state": "connected",
                "label": info["label"],
                "vid": vid,
                "pid": pid,
                "usb_path": dev.name,
            }
        )
    return found


async def _scan_mtk_windows() -> list[dict[str, Any]]:
    ps = (
        "Get-PnpDevice -PresentOnly | "
        "Where-Object { $_.InstanceId -match 'VID_0E8D|VID_22D9&PID_0006|VID_1004&PID_6000|VID_0FCE&PID_F200' } | "
        "Select-Object -Property FriendlyName,InstanceId | ConvertTo-Json -Compress"
    )
    code, out, _ = await run_quick(
        ["powershell", "-NoProfile", "-Command", ps],
        timeout=4.0,
    )
    if code != 0 or not out.strip():
        return []
    import json

    try:
        raw = json.loads(out)
    except Exception:
        return []
    items = raw if isinstance(raw, list) else [raw]
    found: list[dict[str, Any]] = []
    for item in items:
        inst = str(item.get("InstanceId", ""))
        m = re.search(r"VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})", inst)
        if not m:
            continue
        vid, pid = m.group(1).lower(), m.group(2).lower()
        info = MTK_USB_IDS.get((vid, pid))
        if not info:
            continue
        found.append(
            {
                "id": f"mtk:{vid}:{pid}:{inst[-8:]}",
                "serial": f"{vid}:{pid}",
                "protocol": "mtk",
                "mode": info["mode"],
                "state": "connected",
                "label": item.get("FriendlyName") or info["label"],
                "vid": vid,
                "pid": pid,
            }
        )
    return found


async def scan_all_devices(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    adb_devs = await scan_adb_devices(cfg)
    fb_devs = await scan_fastboot_devices(cfg)
    if os.name == "nt":
        mtk_devs = await _scan_mtk_windows()
    else:
        mtk_devs = _scan_mtk_linux_sysfs()
    return mtk_devs + fb_devs + adb_devs
