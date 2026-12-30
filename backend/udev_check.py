from __future__ import annotations

import os
from pathlib import Path
from typing import Any

# Common MTK / Android USB vendor IDs for real device-node permission checks
WATCH_VIDS: dict[str, str] = {
    "0e8d": "MediaTek",
    "22d9": "OPPO / Realme",
    "1004": "LG",
    "0fce": "Sony",
    "18d1": "Google / Fastboot",
    "2717": "Xiaomi / Redmi",
    "04e8": "Samsung",
    "2d95": "Vivo",
    "2a70": "OnePlus",
    "05c6": "Qualcomm",
    "1782": "Unisoc / Spreadtrum",
}

UDEV_RULE_FILENAME = "99-flashdeck-mtk.rules"

UDEV_RULE_TEXT = """# FlashDeck — MediaTek / Android USB access rules
SUBSYSTEM=="usb", ATTR{idVendor}=="0e8d", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="22d9", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="1004", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0fce", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="18d1", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="2717", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="04e8", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="2d95", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="2a70", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="05c6", MODE="0666", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="1782", MODE="0666", GROUP="plugdev", TAG+="uaccess"
# Prevent ModemManager from hijacking MTK BROM/Preloader ports
ATTRS{idVendor}=="0e8d", ENV{ID_MM_DEVICE_IGNORE}="1"
ATTRS{idVendor}=="22d9", ENV{ID_MM_DEVICE_IGNORE}="1"
""".strip()

UDEV_INSTALL_CMD = (
    f"sudo tee /etc/udev/rules.d/{UDEV_RULE_FILENAME} >/dev/null <<'EOF'\n"
    f"{UDEV_RULE_TEXT}\n"
    "EOF\n"
    "sudo udevadm control --reload-rules && sudo udevadm trigger"
)


def _check_linux_usb_nodes() -> list[dict[str, Any]]:
    base = Path("/sys/bus/usb/devices")
    if not base.exists():
        return []
    devices: list[dict[str, Any]] = []
    for dev in base.iterdir():
        vid_f = dev / "idVendor"
        pid_f = dev / "idProduct"
        bus_f = dev / "busnum"
        num_f = dev / "devnum"
        if not (vid_f.is_file() and pid_f.is_file() and bus_f.is_file() and num_f.is_file()):
            continue
        try:
            vid = vid_f.read_text(encoding="utf-8").strip().lower()
            if vid not in WATCH_VIDS:
                continue
            pid = pid_f.read_text(encoding="utf-8").strip().lower()
            busnum = int(bus_f.read_text(encoding="utf-8").strip())
            devnum = int(num_f.read_text(encoding="utf-8").strip())
        except Exception:
            continue

        node = Path(f"/dev/bus/usb/{busnum:03d}/{devnum:03d}")
        exists = node.exists()
        rw_ok = os.access(node, os.R_OK | os.W_OK) if exists else True
        devices.append(
            {
                "vid": vid,
                "pid": pid,
                "vendor": WATCH_VIDS[vid],
                "node": str(node),
                "exists": exists,
                "rw_ok": rw_ok,
            }
        )
    return devices


def check_udev_permissions() -> dict[str, Any]:
    if os.name == "nt":
        return {
            "supported": False,
            "needs_fix": False,
            "severity": "ok",
            "summary": "",
            "issues": [],
            "denied_devices": [],
            "rule_filename": UDEV_RULE_FILENAME,
            "rule_text": "",
            "install_cmd": "",
        }

    import grp
    import pwd

    rules_dir = Path("/etc/udev/rules.d")
    mtk_rules: list[Path] = []
    android_rules: list[Path] = []
    has_mtk_vid = False

    if rules_dir.exists():
        mtk_rules = list(rules_dir.glob("*mtk*")) + list(rules_dir.glob("*flashdeck*"))
        android_rules = list(rules_dir.glob("*android*"))
        for rule_file in rules_dir.glob("*.rules"):
            try:
                content = rule_file.read_text(encoding="utf-8", errors="ignore").lower()
                if "0e8d" in content:
                    has_mtk_vid = True
                    break
            except Exception:
                continue

    user = pwd.getpwuid(os.getuid()).pw_name
    groups = [g.gr_name for g in grp.getgrall() if user in g.gr_mem]
    in_usb_group = "plugdev" in groups or "dialout" in groups

    usb_nodes = _check_linux_usb_nodes()
    denied = [d for d in usb_nodes if d["exists"] and not d["rw_ok"]]

    issues: list[str] = []
    if denied:
        devs_str = ", ".join(f"{d['vid']}:{d['pid']} ({d['node']})" for d in denied)
        issues.append(f"Нет прав чтения/записи на подключённые USB-устройства: {devs_str}")
    if not mtk_rules and not has_mtk_vid:
        issues.append("Не найдены udev-правила для MediaTek (VID 0e8d) в /etc/udev/rules.d/.")
    if not in_usb_group:
        issues.append(f"Пользователь «{user}» не состоит в группе plugdev/dialout.")

    if denied:
        severity = "error"
        summary = "Linux блокирует доступ к подключённому USB-устройству — нужны udev-правила."
    elif issues:
        severity = "warn"
        summary = "Настройка прав Linux udev неполная — могут быть ошибки доступа к MTK/Fastboot."
    else:
        severity = "ok"
        summary = "Права USB / udev настроены корректно."

    return {
        "supported": True,
        "needs_fix": bool(issues),
        "severity": severity,
        "summary": summary,
        "issues": issues,
        "denied_devices": denied,
        "rule_files": [str(p) for p in sorted(set(mtk_rules + android_rules))],
        "has_mtk_vid": has_mtk_vid,
        "groups": groups,
        "rule_filename": UDEV_RULE_FILENAME,
        "rule_text": UDEV_RULE_TEXT,
        "install_cmd": UDEV_INSTALL_CMD,
    }
