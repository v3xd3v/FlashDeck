from __future__ import annotations

import asyncio
import os
import re
import signal
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Awaitable, Callable

EventCallback = Callable[[dict], Awaitable[None]]

PROGRESS_RE = re.compile(r"(\d{1,3}(?:\.\d+)?)\s*%")
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")


def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", text)


@dataclass
class ActiveJob:
    id: str
    title: str
    command: list[str]
    started_at: float
    process: asyncio.subprocess.Process | None = None
    cancelled: bool = False
    output_lines: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    soft_error: bool = False


class CommandRunner:
    def __init__(self) -> None:
        self.active: ActiveJob | None = None
        self._lock = asyncio.Lock()

    def status(self) -> dict:
        if not self.active:
            return {"running": False, "job": None}
        return {
            "running": True,
            "job": {
                "id": self.active.id,
                "title": self.active.title,
                "command": " ".join(self.active.command),
                "started_at": self.active.started_at,
            },
        }

    async def cancel(self, emit: EventCallback | None = None) -> bool:
        job = self.active
        if not job or not job.process:
            return False
        job.cancelled = True
        if emit:
            await emit(
                {
                    "type": "log",
                    "level": "warn",
                    "job_id": job.id,
                    "text": f"[STOPPED] Задача «{job.title}» принудительно остановлена.",
                    "ts": time.time(),
                }
            )
        proc = job.process
        try:
            if os.name == "nt":
                kill_proc = await asyncio.create_subprocess_exec(
                    "taskkill",
                    "/T",
                    "/F",
                    "/PID",
                    str(proc.pid),
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.DEVNULL,
                )
                await kill_proc.wait()
            else:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                await asyncio.sleep(0.35)
                if proc.returncode is None:
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        return True

    async def run(
        self,
        title: str,
        cmd: list[str],
        emit: EventCallback,
        cwd: str | None = None,
        env_extra: dict[str, str] | None = None,
        collect_output: bool = False,
    ) -> dict:
        if self._lock.locked():
            await emit(
                {
                    "type": "log",
                    "level": "error",
                    "text": "Уже выполняется другая задача. Дождись или нажми Stop.",
                    "ts": time.time(),
                }
            )
            return {"ok": False, "code": -1, "error": "busy", "output": ""}

        async with self._lock:
            job = ActiveJob(
                id=uuid.uuid4().hex[:10],
                title=title,
                command=cmd,
                started_at=time.time(),
            )
            self.active = job

            env = os.environ.copy()
            env["PYTHONUNBUFFERED"] = "1"
            if env_extra:
                env.update(env_extra)

            await emit(
                {
                    "type": "job_start",
                    "job_id": job.id,
                    "title": title,
                    "command": " ".join(cmd),
                    "ts": job.started_at,
                }
            )
            await emit(
                {
                    "type": "log",
                    "level": "cmd",
                    "job_id": job.id,
                    "text": f"$ {' '.join(cmd)}",
                    "ts": time.time(),
                }
            )

            try:
                popen_kwargs: dict = {
                    "stdout": asyncio.subprocess.PIPE,
                    "stderr": asyncio.subprocess.PIPE,
                    "cwd": cwd,
                    "env": env,
                }
                if os.name != "nt":
                    popen_kwargs["preexec_fn"] = os.setsid
                else:
                    popen_kwargs["creationflags"] = 0x00000200  # CREATE_NEW_PROCESS_GROUP

                proc = await asyncio.create_subprocess_exec(*cmd, **popen_kwargs)
                job.process = proc

                async def pump(stream: asyncio.StreamReader | None, default_level: str) -> None:
                    if stream is None:
                        return
                    buf = b""
                    while True:
                        chunk = await stream.read(1024)
                        if not chunk:
                            break
                        buf += chunk
                        while True:
                            pos_n = buf.find(b"\n")
                            pos_r = buf.find(b"\r")
                            if pos_n == -1 and pos_r == -1:
                                break
                            if pos_n == -1:
                                idx = pos_r
                            elif pos_r == -1:
                                idx = pos_n
                            else:
                                idx = min(pos_n, pos_r)
                            line_bytes = buf[:idx]
                            sep = buf[idx : idx + 1]
                            buf = buf[idx + 1 :]
                            if sep == b"\r" and buf.startswith(b"\n"):
                                buf = buf[1:]
                            text = line_bytes.decode("utf-8", errors="replace").strip()
                            if not text:
                                continue
                            await _handle_line(text, default_level)
                    tail = buf.decode("utf-8", errors="replace").strip()
                    if tail:
                        await _handle_line(tail, default_level)

                async def _handle_line(text: str, default_level: str) -> None:
                    clean = strip_ansi(text).strip()
                    if not clean:
                        return
                    if collect_output:
                        job.output_lines.append(clean)
                    low = clean.lower()
                    if "waiting for preloader" in low or "please reconnect mobile" in low:
                        await emit(
                            {
                                "type": "mtk_waiting",
                                "job_id": job.id,
                                "waiting": True,
                                "ts": time.time(),
                            }
                        )
                    elif any(
                        k in low
                        for k in (
                            "device detected",
                            "connected to stage2",
                            "detected regular mode",
                            "handling da commands",
                            "requesting available partitions",
                            "dumping partition",
                            "formatted sector",
                        )
                    ):
                        await emit(
                            {
                                "type": "mtk_waiting",
                                "job_id": job.id,
                                "waiting": False,
                                "ts": time.time(),
                            }
                        )
                    if "failed to format all partitions" in low:
                        msg = "Часть разделов не была отформатирована (Failed to format all partitions)."
                        if msg not in job.warnings:
                            job.warnings.append(msg)
                        job.soft_error = True
                    elif "couldn't detect partition:" in low:
                        msg = clean.split("Couldn't detect partition:", 1)[-1].strip()
                        note = f"Раздел не найден на устройстве: {msg}"
                        if note not in job.warnings:
                            job.warnings.append(note)
                        job.soft_error = True
                    elif "usberror(5" in low or "input/output error" in low:
                        note = "Ошибка USB I/O (USBError 5) — проверь кабель/порт, последний файл мог недокачаться."
                        if note not in job.warnings:
                            job.warnings.append(note)
                        job.soft_error = True
                    elif "detected preloader:" in low:
                        pl_name = Path(clean.split(":", 1)[-1].strip()).name
                        note = f"mtkclient подставил preloader из своей базы: {pl_name} — проверь объём RAM или укажи родной --preloader."
                        if note not in job.warnings:
                            job.warnings.append(note)
                    elif "failed to upload da" in low:
                        note = "Не удалось загрузить DA (проверь режим Preloader / кабель / --loader)."
                        if note not in job.warnings:
                            job.warnings.append(note)
                        job.soft_error = True
                    elif "unknown lockstate or no lockstate" in low or "eof when reading a line" in low:
                        note = "seccfg пустой или неизвестного формата — mtkclient запросил ручной ввод (v3/v4). Для безопасности запусти эту команду вручную в терминале."
                        if note not in job.warnings:
                            job.warnings.append(note)
                        job.soft_error = True
                    elif "s_com_port_open_fail" in low:
                        note = "SPFT не смог открыть COM/ttyACM0 (1013). Проверь udev/ModemManager; на Linux 7.0 нужен gcc для авто-шима TIOCCBRK."
                        if note not in job.warnings:
                            job.warnings.append(note)
                        job.soft_error = True
                    elif "s_dl_get_dram_setting_fail" in low:
                        note = "SPFT ошибка 5054 (нет EMI/DRAM): в BROM-режиме нужно отметить preloader от родной прошивки."
                        if note not in job.warnings:
                            job.warnings.append(note)
                        job.soft_error = True

                    m = PROGRESS_RE.search(clean)
                    if m:
                        try:
                            pct = float(m.group(1))
                            if 0 <= pct <= 100:
                                await emit(
                                    {
                                        "type": "progress",
                                        "job_id": job.id,
                                        "percent": pct,
                                        "text": clean,
                                        "ts": time.time(),
                                    }
                                )
                        except ValueError:
                            pass
                    level = _classify_line(clean, default_level)
                    await emit(
                        {
                            "type": "log",
                            "level": level,
                            "job_id": job.id,
                            "text": clean,
                            "ts": time.time(),
                        }
                    )

                await asyncio.gather(
                    pump(proc.stdout, "info"),
                    pump(proc.stderr, "stderr"),
                )
                code = await proc.wait()
                ok = code == 0 and not job.cancelled and not job.soft_error
                await emit(
                    {
                        "type": "job_end",
                        "job_id": job.id,
                        "title": title,
                        "code": code,
                        "ok": ok,
                        "raw_ok": code == 0 and not job.cancelled,
                        "soft_error": job.soft_error,
                        "warnings": job.warnings,
                        "cancelled": job.cancelled,
                        "duration": round(time.time() - job.started_at, 2),
                        "ts": time.time(),
                    }
                )
                return {
                    "ok": ok,
                    "raw_ok": code == 0 and not job.cancelled,
                    "soft_error": job.soft_error,
                    "warnings": job.warnings,
                    "code": code,
                    "cancelled": job.cancelled,
                    "job_id": job.id,
                    "output": "\n".join(job.output_lines),
                }
            except FileNotFoundError as exc:
                await emit(
                    {
                        "type": "log",
                        "level": "error",
                        "job_id": job.id,
                        "text": f"Не найден исполняемый файл: {exc}",
                        "ts": time.time(),
                    }
                )
                await emit(
                    {
                        "type": "job_end",
                        "job_id": job.id,
                        "title": title,
                        "code": 127,
                        "ok": False,
                        "cancelled": False,
                        "duration": round(time.time() - job.started_at, 2),
                        "ts": time.time(),
                    }
                )
                return {"ok": False, "code": 127, "error": str(exc), "output": ""}
            except Exception as exc:
                await emit(
                    {
                        "type": "log",
                        "level": "error",
                        "job_id": job.id,
                        "text": f"Ошибка выполнения: {exc}",
                        "ts": time.time(),
                    }
                )
                await emit(
                    {
                        "type": "job_end",
                        "job_id": job.id,
                        "title": title,
                        "code": -1,
                        "ok": False,
                        "cancelled": False,
                        "duration": round(time.time() - job.started_at, 2),
                        "ts": time.time(),
                    }
                )
                return {"ok": False, "code": -1, "error": str(exc), "output": ""}
            finally:
                self.active = None


def _classify_line(text: str, default_level: str) -> str:
    low = text.lower()
    if any(k in low for k in ["error", "failed", "fatal", "traceback", "exception", "cannot "]):
        return "error"
    if any(k in low for k in ["warn", "warning", "denied", "unauthorized", "retry"]):
        return "warn"
    if any(k in low for k in ["okay", "success", "finished", "unlocked", "locked", "done!", "wrote "]):
        return "success"
    if default_level == "stderr":
        # fastboot writes normal status output to stderr
        if low.startswith(("sending", "writing", "erasing", "rebooting", "downloading", "target reported")):
            return "info"
        return "warn"
    return "info"


async def run_quick(cmd: list[str], timeout: float = 4.0) -> tuple[int, str, str]:
    """Run a short metadata command without touching the main streaming job slot."""
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.TimeoutError:
            proc.kill()
            return -1, "", "timeout"
        return (
            proc.returncode or 0,
            out.decode("utf-8", errors="replace"),
            err.decode("utf-8", errors="replace"),
        )
    except Exception as exc:
        return -1, "", str(exc)
