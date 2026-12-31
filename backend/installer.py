from __future__ import annotations

import asyncio
import os
import shutil
import stat
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Awaitable, Callable

from config import (
    APP_DIR,
    ensure_app_dir,
    load_config,
    resolve_adb,
    resolve_fastboot,
    resolve_mtk,
    resolve_spft,
    save_config,
)
from udev_check import check_udev_permissions

EmitFn = Callable[[dict[str, Any]], Awaitable[None]]

PLATFORM_TOOLS_URLS = {
    "linux": "https://dl.google.com/android/repository/platform-tools-latest-linux.zip",
    "win": "https://dl.google.com/android/repository/platform-tools-latest-windows.zip",
}
MTKCLIENT_ZIP_URL = "https://github.com/bkerler/mtkclient/archive/refs/heads/main.zip"
USBDK_RELEASES_URL = "https://github.com/daynix/UsbDk/releases/latest"
SPFT_DOWNLOAD_URL = "https://spflashtool.com/download/"


def _safe_extract_zip(zip_path: Path, dest_dir: Path) -> None:
    dest_root = dest_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            target = (dest_root / info.filename).resolve()
            if target != dest_root and dest_root not in target.parents:
                raise ValueError(f"Небезопасный путь в архиве: {info.filename}")
        zf.extractall(dest_root)


def _download_with_progress(
    url: str,
    dest: Path,
    loop: asyncio.AbstractEventLoop,
    emit: EmitFn,
    component: str,
) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "FlashDeck/0.1"})
    last_emit = 0.0
    with urllib.request.urlopen(req, timeout=60) as resp:
        total = int(resp.headers.get("Content-Length") or 0)
        done = 0
        with dest.open("wb") as out:
            while True:
                chunk = resp.read(1024 * 64)
                if not chunk:
                    break
                out.write(chunk)
                done += len(chunk)
                now = time.monotonic()
                if now - last_emit >= 0.2 or (total and done >= total):
                    last_emit = now
                    pct = round((done / total) * 100, 1) if total else None
                    msg = (
                        f"Скачивание: {done / 1048576:.1f} / {total / 1048576:.1f} MB"
                        if total
                        else f"Скачивание: {done / 1048576:.1f} MB"
                    )
                    asyncio.run_coroutine_threadsafe(
                        emit(
                            {
                                "type": "setup_progress",
                                "component": component,
                                "percent": pct,
                                "stage": msg,
                                "running": True,
                            }
                        ),
                        loop,
                    )


async def get_setup_status() -> dict[str, Any]:
    cfg = load_config()
    adb = resolve_adb(cfg)
    fb = resolve_fastboot(cfg)
    mtk_py, mtk_script = resolve_mtk(cfg)
    spft_exe, spft_dir, spft_da = resolve_spft(cfg)
    spft_saved = bool((cfg.get("spft_path") or "").strip())

    spft_item: dict[str, Any]
    if spft_exe and spft_dir:
        spft_item = {
            "id": "spft",
            "title": "SP Flash Tool (Download Only / sparse)",
            "ok": True,
            "detail": (
                f"{spft_exe} (DA: {Path(spft_da).name if spft_da else 'не найден'})"
                + ("" if spft_saved else " — найден автоматически, можно сохранить в настройки")
            ),
            "auto_install": False,
            "config_key": "spft_path",
            "detected_path": spft_dir if not spft_saved else "",
            "action_label": "Сохранить путь" if not spft_saved else "",
        }
    else:
        spft_item = {
            "id": "spft",
            "title": "SP Flash Tool (Download Only / sparse)",
            "ok": False,
            "detail": "Не найден. Укажи папку SP_Flash_Tool или скачай архив с официального сайта.",
            "auto_install": False,
            "config_key": "spft_path",
            "pick_dir": True,
            "external_url": SPFT_DOWNLOAD_URL,
            "action_label": "Указать папку",
            "download_label": "Скачать SPFT",
        }

    items: list[dict[str, Any]] = [
        {
            "id": "platform_tools",
            "title": "ADB и Fastboot (platform-tools)",
            "ok": bool(adb and fb),
            "detail": (
                f"adb: {adb} · fastboot: {fb}"
                if adb and fb
                else "Не найден adb или fastboot."
            ),
            "auto_install": True,
            "action_label": "Скачать и установить",
        },
        {
            "id": "mtkclient",
            "title": "mtkclient (MediaTek BROM / V6)",
            "ok": bool(mtk_py and mtk_script),
            "detail": (
                f"{mtk_script}"
                if mtk_script
                else "Не найден mtk.py. Установится в ~/.flashdeck/mtkclient."
            ),
            "auto_install": True,
            "action_label": "Скачать и установить",
        },
        spft_item,
    ]

    if os.name == "nt":
        from runner import run_quick

        code, out, _ = await run_quick(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "Get-Service UsbDk -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Status",
            ],
            timeout=3.0,
        )
        usbdk_ok = code == 0 and "running" in out.lower()
        items.append(
            {
                "id": "usbdk",
                "title": "Драйвер UsbDk (Windows)",
                "ok": usbdk_ok,
                "detail": (
                    "Служба UsbDk запущена."
                    if usbdk_ok
                    else "Нужен для работы mtkclient на Windows (установка требует прав администратора)."
                ),
                "auto_install": False,
                "external_url": USBDK_RELEASES_URL,
                "action_label": "Открыть загрузку UsbDk",
            }
        )
    else:
        udev = check_udev_permissions()
        items.append(
            {
                "id": "udev",
                "title": "Права Linux udev (USB)",
                "ok": not udev.get("needs_fix", False),
                "detail": udev.get("summary", ""),
                "auto_install": False,
                "install_cmd": udev.get("install_cmd", ""),
                "action_label": "Скопировать команду",
            }
        )

    missing_count = sum(1 for i in items if not i["ok"])
    return {
        "ok": missing_count == 0,
        "missing_count": missing_count,
        "items": items,
    }


async def install_platform_tools(emit: EmitFn) -> dict[str, Any]:
    ensure_app_dir()
    os_key = "win" if os.name == "nt" else "linux"
    url = PLATFORM_TOOLS_URLS[os_key]
    target_dir = APP_DIR / "platform-tools"
    loop = asyncio.get_running_loop()

    await emit({"type": "log", "level": "info", "text": f"Скачиваю platform-tools ({url})...", "ts": time.time()})
    await emit(
        {
            "type": "setup_progress",
            "component": "platform_tools",
            "percent": 0,
            "stage": "Подключение…",
            "running": True,
        }
    )

    try:
        with tempfile.TemporaryDirectory() as tmp:
            zip_path = Path(tmp) / "platform-tools.zip"
            await asyncio.to_thread(_download_with_progress, url, zip_path, loop, emit, "platform_tools")

            await emit(
                {
                    "type": "setup_progress",
                    "component": "platform_tools",
                    "percent": 100,
                    "stage": "Распаковка…",
                    "running": True,
                }
            )
            extract_tmp = Path(tmp) / "extracted"
            extract_tmp.mkdir(parents=True, exist_ok=True)
            await asyncio.to_thread(_safe_extract_zip, zip_path, extract_tmp)

            src_dir = extract_tmp / "platform-tools"
            if not src_dir.is_dir():
                raise RuntimeError("В архиве не найдена папка platform-tools.")

            if target_dir.exists():
                shutil.rmtree(target_dir)
            shutil.move(str(src_dir), str(target_dir))

            if os.name != "nt":
                for name in ("adb", "fastboot", "etc1tool", "hprof-conv", "mke2fs", "make_f2fs"):
                    fp = target_dir / name
                    if fp.is_file():
                        fp.chmod(fp.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

        exe = ".exe" if os.name == "nt" else ""
        save_config(
            {
                "adb_path": str(target_dir / f"adb{exe}"),
                "fastboot_path": str(target_dir / f"fastboot{exe}"),
            }
        )
        await emit(
            {"type": "log", "level": "success", "text": f"platform-tools установлены в {target_dir}", "ts": time.time()}
        )
        await emit(
            {
                "type": "setup_progress",
                "component": "platform_tools",
                "percent": 100,
                "stage": "Готово",
                "running": False,
                "ok": True,
            }
        )
        return {"ok": True, "path": str(target_dir)}
    except Exception as exc:
        await emit({"type": "log", "level": "error", "text": f"Ошибка установки platform-tools: {exc}", "ts": time.time()})
        await emit(
            {
                "type": "setup_progress",
                "component": "platform_tools",
                "percent": None,
                "stage": f"Ошибка: {exc}",
                "running": False,
                "ok": False,
            }
        )
        return {"ok": False, "error": str(exc)}


async def install_mtkclient(emit: EmitFn) -> dict[str, Any]:
    ensure_app_dir()
    target_dir = APP_DIR / "mtkclient"
    loop = asyncio.get_running_loop()

    await emit({"type": "log", "level": "info", "text": "Устанавливаю mtkclient...", "ts": time.time()})
    await emit(
        {
            "type": "setup_progress",
            "component": "mtkclient",
            "percent": 0,
            "stage": "Загрузка mtkclient…",
            "running": True,
        }
    )

    try:
        if not (target_dir / "mtk.py").is_file():
            with tempfile.TemporaryDirectory() as tmp:
                zip_path = Path(tmp) / "mtkclient.zip"
                await asyncio.to_thread(
                    _download_with_progress, MTKCLIENT_ZIP_URL, zip_path, loop, emit, "mtkclient"
                )
                await emit(
                    {
                        "type": "setup_progress",
                        "component": "mtkclient",
                        "percent": None,
                        "stage": "Распаковка mtkclient…",
                        "running": True,
                    }
                )
                extract_tmp = Path(tmp) / "extracted"
                extract_tmp.mkdir(parents=True, exist_ok=True)
                await asyncio.to_thread(_safe_extract_zip, zip_path, extract_tmp)
                extracted_root = extract_tmp / "mtkclient-main"
                if not extracted_root.is_dir():
                    raise RuntimeError("Неожиданная структура архива mtkclient.")
                if target_dir.exists():
                    shutil.rmtree(target_dir)
                shutil.move(str(extracted_root), str(target_dir))

        venv_dir = target_dir / "venv"
        venv_py = venv_dir / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        venv_pip = venv_dir / ("Scripts/pip.exe" if os.name == "nt" else "bin/pip")

        if not venv_py.is_file():
            await emit(
                {
                    "type": "setup_progress",
                    "component": "mtkclient",
                    "percent": None,
                    "stage": "Создание Python venv…",
                    "running": True,
                }
            )
            proc = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "venv", str(venv_dir),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            await proc.wait()
            if proc.returncode != 0:
                raise RuntimeError("Не удалось создать venv для mtkclient.")

        req_file = target_dir / "requirements.txt"
        if req_file.is_file():
            await emit(
                {
                    "type": "setup_progress",
                    "component": "mtkclient",
                    "percent": None,
                    "stage": "Установка зависимостей pip…",
                    "running": True,
                }
            )
            proc = await asyncio.create_subprocess_exec(
                str(venv_pip), "install", "-q", "-r", str(req_file),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            await proc.wait()
            if proc.returncode != 0:
                raise RuntimeError("Ошибка при установке requirements.txt для mtkclient.")

        save_config({"mtkclient_path": str(target_dir)})
        await emit(
            {"type": "log", "level": "success", "text": f"mtkclient установлен в {target_dir}", "ts": time.time()}
        )
        await emit(
            {
                "type": "setup_progress",
                "component": "mtkclient",
                "percent": 100,
                "stage": "Готово",
                "running": False,
                "ok": True,
            }
        )
        return {"ok": True, "path": str(target_dir)}
    except Exception as exc:
        await emit({"type": "log", "level": "error", "text": f"Ошибка установки mtkclient: {exc}", "ts": time.time()})
        await emit(
            {
                "type": "setup_progress",
                "component": "mtkclient",
                "percent": None,
                "stage": f"Ошибка: {exc}",
                "running": False,
                "ok": False,
            }
        )
        return {"ok": False, "error": str(exc)}
