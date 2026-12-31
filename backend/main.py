from __future__ import annotations

import asyncio
import datetime as dt
import os
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from adapters.adb import build_adb_cmd, get_adb_info, list_adb_packages
from adapters.fastboot import build_fastboot_cmd, get_fastboot_vars, parse_fastboot_partitions
from adapters.mtk import build_mtk_cmd, parse_mtk_cpu_name, parse_mtk_gpt_output, parse_mtk_storage_info
from adapters.spft import build_spft_scatter_cmd, build_spft_write_cmd
from backups import delete_backup_file, hash_backup_file, list_backups, load_last_gpt, save_last_gpt
from installer import get_setup_status, install_mtkclient, install_platform_tools
from config import (
    APP_DIR,
    get_brand,
    get_platform_info,
    load_brands,
    load_commands,
    load_config,
    load_custom_commands,
    resolve_adb,
    resolve_fastboot,
    resolve_mtk,
    resolve_spft,
    save_config,
    save_custom_commands,
)
from devices import scan_all_devices
from runner import CommandRunner, run_quick
from scatter import parse_scatter_file
from sparse import read_sparse_header, unsparse_image
from udev_check import check_udev_permissions

AUTH_TOKEN = os.environ.get("FLASHDECK_TOKEN", "").strip()

app = FastAPI(title="FlashDeck Backend", version="0.1.1")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

runner = CommandRunner()
ws_clients: set[WebSocket] = set()
last_devices: list[dict[str, Any]] = []


def require_token(x_flashdeck_token: str | None = Header(default=None)) -> None:
    if AUTH_TOKEN and x_flashdeck_token != AUTH_TOKEN:
        raise HTTPException(status_code=401, detail="Invalid backend token")


async def broadcast(event: dict[str, Any]) -> None:
    dead: list[WebSocket] = []
    for ws in list(ws_clients):
        try:
            await ws.send_json(event)
        except Exception:
            dead.append(ws)
    for ws in dead:
        ws_clients.discard(ws)


_last_mtk_cpu: str = ""
_last_mtk_seen: bool = False


async def device_poller() -> None:
    global last_devices, _last_mtk_cpu, _last_mtk_seen
    while True:
        try:
            if not runner.active:
                cfg = load_config()
                devs = await scan_all_devices(cfg)
                has_mtk = any(d.get("protocol") == "mtk" for d in devs)
                if _last_mtk_seen and not has_mtk:
                    _last_mtk_cpu = ""
                _last_mtk_seen = has_mtk
                if devs != last_devices:
                    last_devices = devs
                    await broadcast({"type": "devices", "devices": devs, "ts": time.time()})
        except Exception:
            pass
        await asyncio.sleep(2.0)


@app.on_event("startup")
async def on_startup() -> None:
    asyncio.create_task(device_poller())


# ───────────────────────── WebSocket ─────────────────────────


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket, token: str = Query(default="")) -> None:
    if AUTH_TOKEN and token != AUTH_TOKEN:
        await ws.close(code=4401)
        return
    await ws.accept()
    ws_clients.add(ws)
    try:
        await ws.send_json(
            {
                "type": "hello",
                "devices": last_devices,
                "status": runner.status(),
                "platform": get_platform_info(),
                "ts": time.time(),
            }
        )
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        ws_clients.discard(ws)
    except Exception:
        ws_clients.discard(ws)


# ───────────────────────── Models ─────────────────────────


class ConfigUpdate(BaseModel):
    updates: dict[str, Any]


class RunCommandRequest(BaseModel):
    command_id: str | None = None
    protocol: str | None = None
    args: list[str] = Field(default_factory=list)
    params: dict[str, str] = Field(default_factory=dict)
    serial: str | None = None
    title: str | None = None


class CustomCommandCreate(BaseModel):
    protocol: str
    title: str
    description: str = ""
    args: list[str]
    risk: str = "warn"
    brands: list[str] = Field(default_factory=lambda: ["all"])


class QuickActionRequest(BaseModel):
    action: str
    protocol: str = "auto"
    brand_id: str = "generic"
    device_name: str | None = None
    serial: str | None = None
    auto_backup: bool = True
    auto_reset: bool = False
    preloader_mode: str = "auto"  # auto | lu0 | lu1 | boot1 | legacy


class PartitionOpRequest(BaseModel):
    protocol: str = "mtk"  # mtk | fastboot
    engine: str = "mtkclient"  # mtkclient | spft
    op: str  # read | write | erase | backup_critical | scatter_download
    partitions: list[str] = Field(default_factory=list)
    file_path: str | None = None
    scatter_path: str | None = None
    chip_name: str | None = None
    storage_type: str | None = None
    file_overrides: dict[str, str] | None = None
    device_name: str | None = None
    output_dir: str | None = None
    serial: str | None = None
    brand_id: str = "generic"
    auto_reset: bool = False


class AdbPackageActionRequest(BaseModel):
    action: str  # disable | enable | uninstall | restore
    packages: list[str] = Field(default_factory=list)
    serial: str | None = None


class ScatterRequest(BaseModel):
    path: str


# ───────────────────────── Core / Metadata ─────────────────────────


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "version": "0.1.0", "platform": get_platform_info()}


@app.get("/api/config", dependencies=[Depends(require_token)])
async def get_config() -> dict[str, Any]:
    return load_config()


@app.post("/api/config", dependencies=[Depends(require_token)])
async def update_config(req: ConfigUpdate) -> dict[str, Any]:
    return save_config(req.updates)


@app.get("/api/brands", dependencies=[Depends(require_token)])
async def list_brands() -> list[dict[str, Any]]:
    return load_brands()


@app.get("/api/commands", dependencies=[Depends(require_token)])
async def list_commands() -> list[dict[str, Any]]:
    return load_commands()


@app.post("/api/commands/custom", dependencies=[Depends(require_token)])
async def add_custom_command(req: CustomCommandCreate) -> dict[str, Any]:
    if req.protocol not in {"adb", "fastboot", "mtk"}:
        raise HTTPException(status_code=400, detail="Unsupported protocol")
    if not req.title.strip() or not req.args:
        raise HTTPException(status_code=400, detail="Title and args are required")
    items = load_custom_commands()
    new_item = {
        "id": f"custom_{uuid.uuid4().hex[:8]}",
        "protocol": req.protocol,
        "title": req.title.strip(),
        "description": req.description.strip() or "Пользовательская команда",
        "args": req.args,
        "risk": req.risk if req.risk in {"safe", "warn", "danger"} else "warn",
        "brands": req.brands or ["all"],
        "params": [],
        "custom": True,
    }
    items.append(new_item)
    save_custom_commands(items)
    return new_item


@app.delete("/api/commands/custom/{cmd_id}", dependencies=[Depends(require_token)])
async def delete_custom_command(cmd_id: str) -> dict[str, Any]:
    items = load_custom_commands()
    filtered = [i for i in items if i.get("id") != cmd_id]
    save_custom_commands(filtered)
    return {"ok": True, "deleted": len(items) - len(filtered)}


# ───────────────────────── Devices & Info ─────────────────────────


@app.get("/api/devices", dependencies=[Depends(require_token)])
async def get_devices() -> dict[str, Any]:
    global last_devices
    cfg = load_config()
    devs = await scan_all_devices(cfg)
    last_devices = devs
    return {"devices": devs}


@app.get("/api/device/info", dependencies=[Depends(require_token)])
async def get_device_info(
    protocol: str = Query(...),
    serial: str | None = Query(default=None),
) -> dict[str, Any]:
    cfg = load_config()
    if protocol == "adb":
        return {"protocol": "adb", "info": await get_adb_info(cfg, serial)}
    if protocol == "fastboot":
        vars_map = await get_fastboot_vars(cfg, serial)
        return {"protocol": "fastboot", "info": vars_map}
    return {"protocol": protocol, "info": {}}


# ───────────────────────── Jobs & Execution ─────────────────────────


@app.get("/api/job/status", dependencies=[Depends(require_token)])
async def job_status() -> dict[str, Any]:
    return runner.status()


@app.post("/api/job/cancel", dependencies=[Depends(require_token)])
async def job_cancel() -> dict[str, Any]:
    cancelled = await runner.cancel(broadcast)
    return {"ok": cancelled}


def _sanitize_device_label(raw: str | None) -> str:
    if not raw:
        return ""
    s = raw.strip()
    low = s.lower()
    if (
        not s
        or low.startswith("mediatek ")
        or low.startswith("fastboot")
        or low.startswith("oppo/realme mtk")
        or low.startswith("lg mtk")
        or low.startswith("sony mtk")
        or low in {"unknown", "generic", "device"}
    ):
        return ""
    import re

    clean = re.sub(r"[^A-Za-z0-9._\-]+", "_", s).strip("._-")
    return clean[:48]


def _backup_session_dir(
    cfg: dict[str, Any],
    brand_id: str,
    device_name: str | None = None,
) -> Path:
    base = Path(cfg.get("backup_dir") or (Path.home() / "FlashDeckBackups"))
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    prefix = _sanitize_device_label(device_name) or _sanitize_device_label(brand_id) or "device"
    folder = base / f"{prefix}_{stamp}"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


async def _rename_backup_dir_by_cpu(bdir: Path, brand_id: str, output: str) -> Path:
    """If backup folder used generic brand prefix, rename it with the real MTK CPU name."""
    global _last_mtk_cpu
    detected = parse_mtk_cpu_name(output)
    if detected:
        _last_mtk_cpu = detected
    cpu = detected or _last_mtk_cpu
    if not bdir.is_dir():
        return bdir
    # Clean up empty backup folder created by failed/cancelled reads
    try:
        if not any(bdir.iterdir()):
            bdir.rmdir()
            return bdir
    except OSError:
        pass
    if not cpu:
        return bdir
    name = bdir.name
    # Preserve trailing _YYYYMMDD_HHMMSS
    prefix_check = _sanitize_device_label(brand_id) or "generic"
    if not (name.startswith(f"{prefix_check}_") or name.startswith("device_")):
        return bdir
    suffix = name[len(prefix_check) :] if name.startswith(f"{prefix_check}_") else name[len("device") :]
    target = bdir.parent / f"{cpu}{suffix}"
    if target == bdir or target.exists():
        return bdir
    try:
        bdir.rename(target)
        await broadcast(
            {
                "type": "log",
                "level": "info",
                "text": f"[BACKUP] Папка переименована по устройству: {target.name}",
                "ts": time.time(),
            }
        )
        return target
    except OSError:
        return bdir


def _build_mtk_read_args(partitions: list[str], out_dir: Path) -> list[str]:
    clean = [p.strip() for p in partitions if p.strip()]
    files = [str(out_dir / f"{p}.img") for p in clean]
    return ["r", ",".join(clean), ",".join(files)]


def _fmt_mb(size_bytes: int) -> str:
    return f"{size_bytes / (1024 * 1024):.1f} МБ"


async def _prepare_mtk_write_args(args: list[str]) -> tuple[list[str], list[Path]]:
    """Unpack Android sparse images before calling `mtk.py w`, returning (new_args, temp_files)."""
    if len(args) < 3 or args[0] != "w":
        return args, []

    raw_files = [f.strip() for f in args[2].split(",")]
    resolved_files: list[str] = []
    temp_files: list[Path] = []
    tmp_dir = APP_DIR / "sparse_tmp"

    for fstr in raw_files:
        hdr = read_sparse_header(fstr)
        if not hdr:
            resolved_files.append(fstr)
            continue

        src = Path(fstr)
        dst = tmp_dir / f"{src.stem}_{uuid.uuid4().hex[:8]}_raw.img"
        await broadcast(
            {
                "type": "log",
                "level": "info",
                "text": (
                    f"[SPARSE] Обнаружен Android sparse image: {src.name} "
                    f"({_fmt_mb(hdr['file_size'])} → {_fmt_mb(hdr['raw_size'])} raw, "
                    f"{hdr['total_chunks']} чанков). Распаковываю..."
                ),
                "ts": time.time(),
            }
        )
        t0 = time.monotonic()
        await asyncio.to_thread(unsparse_image, src, dst)
        dt_sec = time.monotonic() - t0
        temp_files.append(dst)
        resolved_files.append(str(dst))
        await broadcast(
            {
                "type": "log",
                "level": "info",
                "text": f"[SPARSE] Готово: {src.name} распакован за {dt_sec:.1f}s.",
                "ts": time.time(),
            }
        )

    new_args = list(args)
    new_args[2] = ",".join(resolved_files)
    return new_args, temp_files


def _cleanup_temp_files(temp_files: list[Path]) -> None:
    for p in temp_files:
        try:
            p.unlink(missing_ok=True)
        except OSError:
            pass


async def _run_mtk_with_sparse(
    cfg: dict[str, Any],
    title: str,
    args: list[str],
    auto_reset: bool = False,
) -> None:
    temp_files: list[Path] = []
    try:
        prepared_args, temp_files = await _prepare_mtk_write_args(args)
        cmd, cwd = build_mtk_cmd(cfg, prepared_args)
        res = await runner.run(title, cmd, broadcast, cwd=cwd)
        await _maybe_auto_reset(cfg, auto_reset, bool(res.get("ok")))
    except Exception as exc:
        await broadcast({"type": "log", "level": "error", "text": f"[SPARSE] {exc}", "ts": time.time()})
        await broadcast(
            {
                "type": "job_end",
                "title": title,
                "ok": False,
                "raw_ok": False,
                "soft_error": False,
                "warnings": [],
                "returncode": -1,
                "duration_sec": 0.0,
                "cancelled": False,
                "ts": time.time(),
            }
        )
    finally:
        _cleanup_temp_files(temp_files)


def _render_args(template_args: list[str], params: dict[str, str]) -> list[str]:
    rendered: list[str] = []
    for arg in template_args:
        out = arg
        for k, v in params.items():
            out = out.replace("{" + k + "}", v)
        if "{" in out and "}" in out:
            raise HTTPException(status_code=400, detail=f"Не заполнен параметр в аргументе: {arg}")
        rendered.append(out)
    return rendered


@app.post("/api/run", dependencies=[Depends(require_token)])
async def run_command(req: RunCommandRequest) -> dict[str, Any]:
    cfg = load_config()
    protocol = req.protocol
    title = req.title or "Custom command"
    raw_args = req.args

    if req.command_id:
        found = next((c for c in load_commands() if c["id"] == req.command_id), None)
        if not found:
            raise HTTPException(status_code=404, detail="Command not found")
        protocol = found["protocol"]
        title = found["title"]
        raw_args = _render_args(found["args"], req.params)

    if protocol not in {"adb", "fastboot", "mtk"}:
        raise HTTPException(status_code=400, detail="Unsupported protocol")

    cwd: str | None = None
    try:
        if protocol == "adb":
            cmd = build_adb_cmd(cfg, raw_args, req.serial)
        elif protocol == "fastboot":
            cmd = build_fastboot_cmd(cfg, raw_args, req.serial)
        else:
            cmd, cwd = build_mtk_cmd(cfg, raw_args)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    if protocol == "mtk" and raw_args and raw_args[0] == "w" and len(raw_args) >= 3:
        asyncio.create_task(_run_mtk_with_sparse(cfg, title, raw_args, auto_reset=False))
    else:
        asyncio.create_task(runner.run(title, cmd, broadcast, cwd=cwd))
    return {"started": True, "title": title, "command": " ".join(cmd)}


async def _maybe_auto_reset(cfg: dict[str, Any], do_reset: bool, prev_ok: bool) -> None:
    if not do_reset or not prev_ok:
        return
    try:
        rcmd, rcwd = build_mtk_cmd(cfg, ["reset"])
        await broadcast(
            {
                "type": "log",
                "level": "info",
                "text": "Авто-перезагрузка устройства (mtk reset)…",
                "ts": time.time(),
            }
        )
        await runner.run("MTK Auto-Reset", rcmd, broadcast, cwd=rcwd)
    except Exception as exc:
        await broadcast({"type": "log", "level": "error", "text": str(exc), "ts": time.time()})


@app.post("/api/action", dependencies=[Depends(require_token)])
async def quick_action(req: QuickActionRequest) -> dict[str, Any]:
    cfg = load_config()
    brand = get_brand(req.brand_id)
    proto = req.protocol
    action = req.action

    async def run_mtk_job(main_title: str, main_args: list[str]) -> None:
        cmd, cwd = build_mtk_cmd(cfg, main_args)
        res = await runner.run(main_title, cmd, broadcast, cwd=cwd)
        await _maybe_auto_reset(cfg, req.auto_reset, bool(res.get("ok")))

    async def run_mtk_with_optional_backup(main_title: str, main_args: list[str], do_backup: bool) -> None:
        if do_backup:
            bdir = _backup_session_dir(cfg, req.brand_id, req.device_name)
            part_list = brand.get("critical_partitions", ["nvram", "nvdata", "proinfo", "seccfg"])
            parts = ",".join(part_list)
            await broadcast(
                {
                    "type": "log",
                    "level": "info",
                    "text": f"[SAFETY] Авто-бэкап критичных разделов ({parts}) → {bdir}",
                    "ts": time.time(),
                }
            )
            try:
                bcmd, bcwd = build_mtk_cmd(cfg, _build_mtk_read_args(part_list, bdir))
                res = await runner.run(
                    f"Auto-backup ({brand['short']})",
                    bcmd,
                    broadcast,
                    cwd=bcwd,
                    collect_output=True,
                )
                if not _sanitize_device_label(req.device_name):
                    await _rename_backup_dir_by_cpu(bdir, req.brand_id, str(res.get("output") or ""))
                if not res.get("ok"):
                    await broadcast(
                        {
                            "type": "log",
                            "level": "error",
                            "text": "[SAFETY] Авто-бэкап не удался — основная операция отменена. Сними галочку, если уверен.",
                            "ts": time.time(),
                        }
                    )
                    return
            except Exception as exc:
                await broadcast({"type": "log", "level": "error", "text": str(exc), "ts": time.time()})
                return
        cmd, cwd = build_mtk_cmd(cfg, main_args)
        res = await runner.run(main_title, cmd, broadcast, cwd=cwd)
        await _maybe_auto_reset(cfg, req.auto_reset, bool(res.get("ok")))

    try:
        if action == "unlock_bl":
            if proto == "mtk":
                asyncio.create_task(
                    run_mtk_with_optional_backup(
                        "MTK Unlock Bootloader (seccfg)",
                        ["da", "seccfg", "unlock"],
                        req.auto_backup,
                    )
                )
                return {"started": True}
            cmd = build_fastboot_cmd(cfg, ["flashing", "unlock"], req.serial)
            asyncio.create_task(runner.run("Fastboot Unlock Bootloader", cmd, broadcast))
            return {"started": True}

        if action == "unlock_bl_oem":
            cmd = build_fastboot_cmd(cfg, ["oem", "unlock"], req.serial)
            asyncio.create_task(runner.run("Fastboot OEM Unlock", cmd, broadcast))
            return {"started": True}

        if action == "lock_bl":
            if proto == "mtk":
                asyncio.create_task(
                    run_mtk_with_optional_backup(
                        "MTK Lock Bootloader (seccfg)",
                        ["da", "seccfg", "lock"],
                        req.auto_backup,
                    )
                )
                return {"started": True}
            cmd = build_fastboot_cmd(cfg, ["flashing", "lock"], req.serial)
            asyncio.create_task(runner.run("Fastboot Lock Bootloader", cmd, broadcast))
            return {"started": True}

        if action == "disable_vbmeta":
            asyncio.create_task(run_mtk_job("MTK Disable vbmeta (AVB)", ["da", "vbmeta", "3"]))
            return {"started": True}

        if action == "backup_critical":
            if runner.status()["running"]:
                raise HTTPException(status_code=409, detail="Уже выполняется другая задача. Дождись или нажми Stop.")
            bdir = _backup_session_dir(cfg, req.brand_id, req.device_name)
            part_list = brand.get("critical_partitions", ["nvram", "nvdata", "proinfo", "seccfg"])

            async def _run_crit() -> None:
                cmd, cwd = build_mtk_cmd(cfg, _build_mtk_read_args(part_list, bdir))
                res = await runner.run(
                    f"Backup critical ({brand['short']})",
                    cmd,
                    broadcast,
                    cwd=cwd,
                    collect_output=True,
                )
                if not _sanitize_device_label(req.device_name):
                    await _rename_backup_dir_by_cpu(bdir, req.brand_id, str(res.get("output") or ""))
                await _maybe_auto_reset(cfg, req.auto_reset, bool(res.get("ok")))

            asyncio.create_task(_run_crit())
            return {"started": True, "backup_dir": str(bdir)}

        if action == "mtk_target_config":
            asyncio.create_task(run_mtk_job("MTK Target Config", ["gettargetconfig"]))
            return {"started": True}

        if action == "mtk_dump_preloader":
            if runner.status()["running"]:
                raise HTTPException(status_code=409, detail="Уже выполняется другая задача. Дождись или нажми Stop.")
            bdir = _backup_session_dir(cfg, req.brand_id, req.device_name)
            mode = req.preloader_mode or "auto"
            if mode == "auto":
                last = load_last_gpt()
                stype = (last or {}).get("storage_type", "unknown")
                if stype == "ufs":
                    mode = "lu0"
                elif stype == "emmc":
                    mode = "boot1"
                else:
                    mode = "legacy"

            if mode in {"lu0", "lu1"}:
                out_file = bdir / f"preloader_{mode}.bin"
                args = ["rf", str(out_file), "--parttype", mode]
                title = f"MTK Dump Preloader (UFS {mode})"
            elif mode == "boot1":
                out_file = bdir / "preloader_boot1.bin"
                args = ["rf", str(out_file), "--parttype", "boot1"]
                title = "MTK Dump Preloader (eMMC boot1)"
            else:
                out_file = bdir / "preloader.bin"
                args = ["dumppreloader", f"--filename={out_file}"]
                title = "MTK Dump Preloader"

            async def _run_pl() -> None:
                cmd, cwd = build_mtk_cmd(cfg, args)
                res = await runner.run(title, cmd, broadcast, cwd=cwd, collect_output=True)
                if not _sanitize_device_label(req.device_name):
                    await _rename_backup_dir_by_cpu(bdir, req.brand_id, str(res.get("output") or ""))
                await _maybe_auto_reset(cfg, req.auto_reset, bool(res.get("ok")))

            asyncio.create_task(_run_pl())
            return {"started": True, "backup_dir": str(bdir), "mode": mode, "file": str(out_file)}

        if action == "reboot_system":
            if proto == "fastboot":
                cmd = build_fastboot_cmd(cfg, ["reboot"], req.serial)
                cwd = None
            elif proto == "mtk":
                cmd, cwd = build_mtk_cmd(cfg, ["reset"])
            else:
                cmd = build_adb_cmd(cfg, ["reboot"], req.serial)
                cwd = None
            asyncio.create_task(runner.run("Reboot → System", cmd, broadcast, cwd=cwd))
            return {"started": True}

        if action == "reboot_bootloader":
            if proto == "fastboot":
                cmd = build_fastboot_cmd(cfg, ["reboot-bootloader"], req.serial)
            else:
                cmd = build_adb_cmd(cfg, ["reboot", "bootloader"], req.serial)
            asyncio.create_task(runner.run("Reboot → Bootloader", cmd, broadcast))
            return {"started": True}

        if action == "reboot_fastbootd":
            if proto == "fastboot":
                cmd = build_fastboot_cmd(cfg, ["reboot", "fastboot"], req.serial)
            else:
                cmd = build_adb_cmd(cfg, ["reboot", "fastboot"], req.serial)
            asyncio.create_task(runner.run("Reboot → Fastbootd", cmd, broadcast))
            return {"started": True}

        if action == "reboot_recovery":
            cmd = build_adb_cmd(cfg, ["reboot", "recovery"], req.serial)
            asyncio.create_task(runner.run("Reboot → Recovery", cmd, broadcast))
            return {"started": True}

        if action == "reboot_edl":
            cmd = build_adb_cmd(cfg, ["reboot", "edl"], req.serial)
            asyncio.create_task(runner.run("Reboot → EDL / Preloader", cmd, broadcast))
            return {"started": True}

        if action == "wipe_userdata_mtk":
            asyncio.create_task(run_mtk_job("MTK Wipe metadata + userdata", ["e", "metadata,userdata"]))
            return {"started": True}

        if action == "wipe_userdata_fb":
            cmd = build_fastboot_cmd(cfg, ["-w"], req.serial)
            asyncio.create_task(runner.run("Fastboot Wipe (-w)", cmd, broadcast))
            return {"started": True}

    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    raise HTTPException(status_code=400, detail=f"Unknown action: {action}")


# ───────────────────────── Partitions & Scatter ─────────────────────────


@app.get("/api/partitions/last", dependencies=[Depends(require_token)])
async def get_last_partitions() -> dict[str, Any]:
    data = load_last_gpt()
    return {"exists": bool(data), "data": data}


@app.get("/api/partitions/read", dependencies=[Depends(require_token)])
async def read_partitions(
    protocol: str = Query("mtk"),
    serial: str | None = Query(default=None),
) -> dict[str, Any]:
    cfg = load_config()
    if protocol == "fastboot":
        vars_map = await get_fastboot_vars(cfg, serial)
        parts = parse_fastboot_partitions(vars_map)
        return {"protocol": "fastboot", "partitions": parts, "vars": vars_map}

    if protocol == "mtk":
        try:
            cmd, cwd = build_mtk_cmd(cfg, ["printgpt"])
        except FileNotFoundError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        res = await runner.run("MTK Read GPT Table", cmd, broadcast, cwd=cwd, collect_output=True)
        raw_out = res.get("output", "")
        cpu_found = parse_mtk_cpu_name(raw_out)
        if cpu_found:
            global _last_mtk_cpu
            _last_mtk_cpu = cpu_found
        parts = parse_mtk_gpt_output(raw_out)
        geo = parse_mtk_storage_info(raw_out)
        if parts:
            save_last_gpt(
                parts,
                storage_type=geo["storage_type"],
                sector_size=geo["sector_size"],
                disk_size=geo["disk_size"],
                source="mtk",
            )
        await broadcast(
            {
                "type": "partitions",
                "protocol": "mtk",
                "partitions": parts,
                "storage_type": geo["storage_type"],
                "sector_size": geo["sector_size"],
                "ts": time.time(),
            }
        )
        return {
            "protocol": "mtk",
            "ok": res.get("ok"),
            "partitions": parts,
            "storage_type": geo["storage_type"],
            "sector_size": geo["sector_size"],
            "disk_size": geo["disk_size"],
        }

    raise HTTPException(status_code=400, detail="Unsupported protocol for GPT read")


@app.post("/api/partitions/op", dependencies=[Depends(require_token)])
async def partition_operation(req: PartitionOpRequest) -> dict[str, Any]:
    cfg = load_config()

    async def run_part_mtk(title: str, args: list[str]) -> None:
        cmd, cwd = build_mtk_cmd(cfg, args)
        res = await runner.run(title, cmd, broadcast, cwd=cwd)
        await _maybe_auto_reset(cfg, req.auto_reset, bool(res.get("ok")))

    try:
        if req.protocol == "mtk" and req.engine == "spft":
            async def run_spft(title: str, cmd: list[str], cwd: str, env_extra: dict[str, str], tmp_xml: Path | None) -> None:
                try:
                    await runner.run(title, cmd, broadcast, cwd=cwd, env_extra=env_extra)
                except Exception as exc:
                    await broadcast({"type": "log", "level": "error", "text": f"[SPFT] {exc}", "ts": time.time()})
                finally:
                    if tmp_xml is not None:
                        _cleanup_temp_files([tmp_xml])

            if req.op == "write":
                if len(req.partitions) != 1 or not req.file_path:
                    raise HTTPException(status_code=400, detail="Для записи выбери 1 раздел и файл образа.")
                cmd, cwd, env, tmp_xml = build_spft_write_cmd(
                    cfg,
                    req.partitions[0],
                    req.file_path,
                    chip_name=req.chip_name,
                    storage_type=req.storage_type,
                    auto_reset=req.auto_reset,
                )
                asyncio.create_task(run_spft(f"SPFT Write {req.partitions[0]}", cmd, cwd, env, tmp_xml))
                return {"started": True}

            if req.op == "scatter_download":
                if not req.scatter_path:
                    raise HTTPException(status_code=400, detail="Сначала открой scatter-файл.")
                cmd, cwd, env, tmp_xml = build_spft_scatter_cmd(
                    cfg,
                    req.scatter_path,
                    partitions=req.partitions or None,
                    auto_reset=req.auto_reset,
                    file_overrides=req.file_overrides,
                )
                label = (
                    f"SPFT Download ({', '.join(req.partitions[:3])})"
                    if req.partitions
                    else "SPFT Download Only (scatter)"
                )
                asyncio.create_task(run_spft(label, cmd, cwd, env, tmp_xml))
                return {"started": True}

            raise HTTPException(
                status_code=400,
                detail="В режиме SP Flash Tool доступна только прошивка (Write / Scatter Download). Чтение GPT и Erase — в mtkclient.",
            )

        if req.protocol == "mtk":
            if req.op == "read":
                if not req.partitions:
                    raise HTTPException(status_code=400, detail="Выбери хотя бы один раздел.")
                if runner.status()["running"]:
                    raise HTTPException(status_code=409, detail="Уже выполняется другая задача. Дождись или нажми Stop.")
                is_custom_dir = bool(req.output_dir)
                out_dir = (
                    Path(req.output_dir)
                    if req.output_dir
                    else _backup_session_dir(cfg, req.brand_id, req.device_name)
                )
                out_dir.mkdir(parents=True, exist_ok=True)

                async def _run_read() -> None:
                    cmd, cwd = build_mtk_cmd(cfg, _build_mtk_read_args(req.partitions, out_dir))
                    res = await runner.run(
                        f"MTK Read ({', '.join(req.partitions[:3])})",
                        cmd,
                        broadcast,
                        cwd=cwd,
                        collect_output=True,
                    )
                    if not is_custom_dir and not _sanitize_device_label(req.device_name):
                        await _rename_backup_dir_by_cpu(out_dir, req.brand_id, str(res.get("output") or ""))
                    await _maybe_auto_reset(cfg, req.auto_reset, bool(res.get("ok")))

                asyncio.create_task(_run_read())
                return {"started": True, "output_dir": str(out_dir)}

            if req.op == "write":
                if len(req.partitions) != 1 or not req.file_path:
                    raise HTTPException(status_code=400, detail="Для записи выбери 1 раздел и файл образа.")
                asyncio.create_task(
                    _run_mtk_with_sparse(
                        cfg,
                        f"MTK Write {req.partitions[0]}",
                        ["w", req.partitions[0], req.file_path],
                        auto_reset=req.auto_reset,
                    )
                )
                return {"started": True}

            if req.op == "erase":
                if not req.partitions:
                    raise HTTPException(status_code=400, detail="Выбери раздел для очистки.")
                asyncio.create_task(
                    run_part_mtk(
                        f"MTK Erase ({', '.join(req.partitions[:3])})",
                        ["e", ",".join(req.partitions)],
                    )
                )
                return {"started": True}

        if req.protocol == "fastboot":
            if req.op == "write":
                if len(req.partitions) != 1 or not req.file_path:
                    raise HTTPException(status_code=400, detail="Для прошивки выбери 1 раздел и файл.")
                cmd = build_fastboot_cmd(cfg, ["flash", req.partitions[0], req.file_path], req.serial)
                asyncio.create_task(runner.run(f"Fastboot Flash {req.partitions[0]}", cmd, broadcast))
                return {"started": True}
            if req.op == "erase":
                if len(req.partitions) != 1:
                    raise HTTPException(status_code=400, detail="Выбери 1 раздел для erase.")
                cmd = build_fastboot_cmd(cfg, ["erase", req.partitions[0]], req.serial)
                asyncio.create_task(runner.run(f"Fastboot Erase {req.partitions[0]}", cmd, broadcast))
                return {"started": True}
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    raise HTTPException(status_code=400, detail=f"Unsupported partition op: {req.protocol}/{req.op}")


@app.post("/api/scatter/parse", dependencies=[Depends(require_token)])
async def parse_scatter(req: ScatterRequest) -> dict[str, Any]:
    try:
        return parse_scatter_file(req.path)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ───────────────────────── Backups Inspector ─────────────────────────


@app.get("/api/backups", dependencies=[Depends(require_token)])
async def get_backups(
    brand_id: str = Query("generic"),
    compare_gpt: bool = Query(True),
) -> dict[str, Any]:
    cfg = load_config()
    brand = get_brand(brand_id)
    return list_backups(
        cfg.get("backup_dir", ""),
        brand.get("critical_partitions", []),
        compare_gpt=compare_gpt,
    )


@app.get("/api/backups/hash", dependencies=[Depends(require_token)])
async def get_backup_hash(folder: str = Query(...), filename: str = Query(...)) -> dict[str, Any]:
    cfg = load_config()
    try:
        return hash_backup_file(cfg.get("backup_dir", ""), folder, filename)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/backups/file", dependencies=[Depends(require_token)])
async def remove_backup_file(folder: str = Query(...), filename: str = Query(...)) -> dict[str, Any]:
    cfg = load_config()
    try:
        return delete_backup_file(cfg.get("backup_dir", ""), folder, filename)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ───────────────────────── ADB Packages ─────────────────────────


@app.get("/api/adb/packages", dependencies=[Depends(require_token)])
async def adb_packages(
    serial: str | None = Query(default=None),
    scope: str = Query("3p"),
) -> dict[str, Any]:
    cfg = load_config()
    try:
        pkgs = await list_adb_packages(cfg, serial, scope)
        return {"packages": pkgs}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/adb/packages/action", dependencies=[Depends(require_token)])
async def adb_packages_action(req: AdbPackageActionRequest) -> dict[str, Any]:
    cfg = load_config()
    if req.action not in {"disable", "enable", "uninstall", "restore"}:
        raise HTTPException(status_code=400, detail="Unsupported action")
    if not req.packages:
        raise HTTPException(status_code=400, detail="Выбери хотя бы один пакет.")

    async def run_batch() -> None:
        for pkg in req.packages:
            if req.action == "disable":
                args = ["shell", "pm", "disable-user", "--user", "0", pkg]
            elif req.action == "enable":
                args = ["shell", "pm", "enable", pkg]
            elif req.action == "uninstall":
                args = ["shell", "pm", "uninstall", "--user", "0", pkg]
            else:
                args = ["shell", "cmd", "package", "install-existing", pkg]
            try:
                cmd = build_adb_cmd(cfg, args, req.serial)
                await runner.run(f"ADB {req.action}: {pkg}", cmd, broadcast)
            except Exception as exc:
                await broadcast({"type": "log", "level": "error", "text": str(exc), "ts": time.time()})

    asyncio.create_task(run_batch())
    return {"started": True, "count": len(req.packages)}


# ───────────────────────── Diagnostics ─────────────────────────


class SetupInstallRequest(BaseModel):
    component: str  # platform_tools | mtkclient


@app.get("/api/setup/status", dependencies=[Depends(require_token)])
async def setup_status() -> dict[str, Any]:
    return await get_setup_status()


@app.post("/api/setup/install", dependencies=[Depends(require_token)])
async def setup_install(req: SetupInstallRequest) -> dict[str, Any]:
    if req.component == "platform_tools":
        asyncio.create_task(install_platform_tools(broadcast))
        return {"started": True, "component": req.component}
    if req.component == "mtkclient":
        asyncio.create_task(install_mtkclient(broadcast))
        return {"started": True, "component": req.component}
    raise HTTPException(status_code=400, detail=f"Unsupported component: {req.component}")


@app.get("/api/udev/status", dependencies=[Depends(require_token)])
async def udev_status() -> dict[str, Any]:
    return check_udev_permissions()


@app.get("/api/diagnostics", dependencies=[Depends(require_token)])
async def diagnostics() -> dict[str, Any]:
    cfg = load_config()
    adb = resolve_adb(cfg)
    fb = resolve_fastboot(cfg)
    mtk_py, mtk_script = resolve_mtk(cfg)
    spft_exe, spft_dir, spft_da = resolve_spft(cfg)

    adb_ver = ""
    if adb:
        _, out, _ = await run_quick([adb, "version"], timeout=3.0)
        adb_ver = out.splitlines()[0].strip() if out else ""

    fb_ver = ""
    if fb:
        _, out, _ = await run_quick([fb, "--version"], timeout=3.0)
        fb_ver = out.splitlines()[0].strip() if out else ""

    checks: list[dict[str, Any]] = [
        {
            "id": "adb",
            "title": "ADB (Android Debug Bridge)",
            "ok": bool(adb),
            "detail": f"{adb} — {adb_ver}" if adb else "Не найден в PATH и настройках",
            "fix": "Установи Android platform-tools или укажи путь к adb.",
        },
        {
            "id": "fastboot",
            "title": "Fastboot",
            "ok": bool(fb),
            "detail": f"{fb} — {fb_ver}" if fb else "Не найден в PATH и настройках",
            "fix": "Установи Android platform-tools или укажи путь к fastboot.",
        },
        {
            "id": "mtkclient",
            "title": "mtkclient (BROM / Preloader)",
            "ok": bool(mtk_py and mtk_script),
            "detail": f"{mtk_script} (python: {mtk_py})" if mtk_script else "mtk.py не найден",
            "fix": "Укажи папку с mtkclient в настройках ниже (рекомендуется с собственным venv).",
        },
        {
            "id": "spft",
            "title": "SP Flash Tool (CLI Download Only)",
            "ok": bool(spft_exe and spft_da),
            "detail": f"{spft_exe} (DA: {spft_da or 'не найден'})" if spft_exe else "flash_tool не найден",
            "fix": "Укажи папку SP_Flash_Tool в настройках ниже (для прошивки sparse и старых MTK).",
        },
    ]

    if os.name != "nt":
        import grp
        import pwd

        rules_dir = Path("/etc/udev/rules.d")
        mtk_rules = list(rules_dir.glob("*mtk*")) if rules_dir.exists() else []
        android_rules = list(rules_dir.glob("*android*")) if rules_dir.exists() else []
        user = pwd.getpwuid(os.getuid()).pw_name
        groups = [g.gr_name for g in grp.getgrall() if user in g.gr_mem]
        checks.append(
            {
                "id": "udev_mtk",
                "title": "Linux udev rules (MTK)",
                "ok": bool(mtk_rules),
                "detail": ", ".join(str(p) for p in mtk_rules) if mtk_rules else "Не найдены *mtk*.rules",
                "fix": "Скопируй 50-android.rules / 51-edl.rules / 99-mtk.rules в /etc/udev/rules.d/ и выполни sudo udevadm control --reload-rules.",
            }
        )
        checks.append(
            {
                "id": "udev_android",
                "title": "Linux udev rules (ADB/Fastboot)",
                "ok": bool(android_rules) or bool(mtk_rules),
                "detail": (
                    ", ".join(str(p) for p in android_rules)
                    if android_rules
                    else "Отдельные android-правила не найдены (иногда уже покрыты общим udev)"
                ),
                "fix": "При проблемах с permissions в adb/fastboot добавь android-udev-rules.",
            }
        )
        in_usb_group = "plugdev" in groups or "dialout" in groups
        checks.append(
            {
                "id": "linux_groups",
                "title": "Группы пользователя (plugdev/dialout)",
                "ok": in_usb_group,
                "detail": f"{user}: {', '.join(groups) if groups else 'нет'}",
                "fix": "sudo usermod -aG plugdev,dialout $USER && перелогинься.",
            }
        )
    else:
        code, out, _ = await run_quick(
            ["powershell", "-NoProfile", "-Command", "Get-Service UsbDk -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Status"],
            timeout=3.0,
        )
        usbdk_ok = code == 0 and "running" in out.lower()
        checks.append(
            {
                "id": "win_usbdk",
                "title": "Windows UsbDk драйвер",
                "ok": usbdk_ok,
                "detail": out.strip() if out.strip() else "Служба UsbDk не найдена",
                "fix": "Для mtkclient на Windows установи UsbDk x64 (github.com/daynix/UsbDk) и перезагрузи ПК.",
            }
        )

    return {"platform": get_platform_info(), "checks": checks, "config": cfg}
