from __future__ import annotations

import re
from typing import Any

from config import resolve_fastboot
from runner import run_quick


def build_fastboot_cmd(cfg: dict[str, Any], args: list[str], serial: str | None = None) -> list[str]:
    fb = resolve_fastboot(cfg)
    if not fb:
        raise FileNotFoundError(
            "fastboot не найден. Укажи путь в Diagnostics / Settings или установи platform-tools."
        )
    cmd = [fb]
    if serial:
        cmd.extend(["-s", serial])
    cmd.extend(args)
    return cmd


async def get_fastboot_vars(cfg: dict[str, Any], serial: str | None = None) -> dict[str, str]:
    fb = resolve_fastboot(cfg)
    if not fb:
        return {}
    cmd = [fb]
    if serial:
        cmd.extend(["-s", serial])
    cmd.extend(["getvar", "all"])
    code, out, err = await run_quick(cmd, timeout=8.0)
    combined = f"{out}\n{err}"
    result: dict[str, str] = {}
    for line in combined.splitlines():
        m = re.match(r"^\(bootloader\)\s*([^:]+):\s*(.*)$", line.strip())
        if m:
            result[m.group(1).strip()] = m.group(2).strip()
    return result


def parse_fastboot_partitions(vars_map: dict[str, str]) -> list[dict[str, Any]]:
    sizes: dict[str, int] = {}
    types: dict[str, str] = {}
    for k, v in vars_map.items():
        if k.startswith("partition-size:"):
            name = k.split(":", 1)[1].strip()
            try:
                sizes[name] = int(v, 16) if v.startswith("0x") else int(v, 16)
            except ValueError:
                sizes[name] = 0
        elif k.startswith("partition-type:"):
            name = k.split(":", 1)[1].strip()
            types[name] = v.strip()
    partitions: list[dict[str, Any]] = []
    for name in sorted(set(sizes.keys()) | set(types.keys())):
        sb = sizes.get(name, 0)
        partitions.append(
            {
                "name": name,
                "size_bytes": sb,
                "size_hex": hex(sb) if sb else "",
                "type": types.get(name, ""),
                "start_addr": "",
                "source": "fastboot",
            }
        )
    return partitions
