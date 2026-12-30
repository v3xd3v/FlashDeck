from __future__ import annotations

from typing import Any

from config import resolve_adb
from runner import run_quick


def build_adb_cmd(cfg: dict[str, Any], args: list[str], serial: str | None = None) -> list[str]:
    adb = resolve_adb(cfg)
    if not adb:
        raise FileNotFoundError("adb не найден. Укажи путь в Diagnostics / Settings или установи platform-tools.")
    cmd = [adb]
    if serial:
        cmd.extend(["-s", serial])
    cmd.extend(args)
    return cmd


async def get_adb_info(cfg: dict[str, Any], serial: str | None = None) -> dict[str, str]:
    props = {
        "brand": "ro.product.brand",
        "manufacturer": "ro.product.manufacturer",
        "model": "ro.product.model",
        "device": "ro.product.device",
        "android_version": "ro.build.version.release",
        "security_patch": "ro.build.version.security_patch",
        "sdk": "ro.build.version.sdk",
        "platform": "ro.board.platform",
        "hardware": "ro.hardware",
        "chipname": "ro.boot.hardware",
        "slot_suffix": "ro.boot.slot_suffix",
        "bootloader_locked": "ro.boot.flash.locked",
        "verified_boot": "ro.boot.verifiedbootstate",
        "build_id": "ro.build.display.id",
        "abi": "ro.product.cpu.abi",
    }
    adb = resolve_adb(cfg)
    if not adb:
        return {}
    shell_parts = [f"echo {k}=$(getprop {prop})" for k, prop in props.items()]
    cmd = [adb]
    if serial:
        cmd.extend(["-s", serial])
    cmd.extend(["shell", "; ".join(shell_parts)])
    code, out, _ = await run_quick(cmd, timeout=5.0)
    if code != 0:
        return {}
    info: dict[str, str] = {}
    for line in out.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            v = v.strip()
            if v:
                info[k.strip()] = v
    return info


async def list_adb_packages(
    cfg: dict[str, Any],
    serial: str | None = None,
    scope: str = "3p",
) -> list[dict[str, Any]]:
    adb = resolve_adb(cfg)
    if not adb:
        raise FileNotFoundError("adb не найден.")

    base = [adb] + (["-s", serial] if serial else [])
    flag = "-3" if scope == "3p" else ("-s" if scope == "system" else "")
    list_cmd = base + ["shell", "pm", "list", "packages"] + ([flag] if flag else [])
    dis_cmd = base + ["shell", "pm", "list", "packages", "-d"]

    code, out, err = await run_quick(list_cmd, timeout=8.0)
    if code != 0:
        raise RuntimeError(err.strip() or out.strip() or "Не удалось получить список пакетов.")
    _, dis_out, _ = await run_quick(dis_cmd, timeout=6.0)

    disabled_set = {
        line.split("package:", 1)[1].strip()
        for line in dis_out.splitlines()
        if line.startswith("package:")
    }
    packages: list[dict[str, Any]] = []
    for line in out.splitlines():
        if not line.startswith("package:"):
            continue
        name = line.split("package:", 1)[1].strip()
        if not name:
            continue
        packages.append({"name": name, "disabled": name in disabled_set})
    packages.sort(key=lambda x: x["name"])
    return packages
