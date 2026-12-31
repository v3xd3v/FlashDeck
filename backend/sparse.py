from __future__ import annotations

import struct
from pathlib import Path
from typing import Callable

SPARSE_MAGIC = 0xED26FF3A
CHUNK_RAW = 0xCAC1
CHUNK_FILL = 0xCAC2
CHUNK_DONT_CARE = 0xCAC3
CHUNK_CRC32 = 0xCAC4

FILE_HEADER_FMT = "<IHHHHIIII"
FILE_HEADER_SIZE = struct.calcsize(FILE_HEADER_FMT)  # 28
CHUNK_HEADER_FMT = "<HHII"
CHUNK_HEADER_SIZE = struct.calcsize(CHUNK_HEADER_FMT)  # 12
IO_CHUNK_SIZE = 4 * 1024 * 1024  # 4 MiB


def read_sparse_header(path: str | Path) -> dict[str, int] | None:
    p = Path(path)
    if not p.is_file():
        return None
    try:
        with p.open("rb") as f:
            raw = f.read(FILE_HEADER_SIZE)
        if len(raw) < FILE_HEADER_SIZE:
            return None
        magic, major, minor, file_hdr_sz, chunk_hdr_sz, blk_sz, total_blks, total_chunks, checksum = (
            struct.unpack(FILE_HEADER_FMT, raw)
        )
        if magic != SPARSE_MAGIC:
            return None
        if file_hdr_sz < FILE_HEADER_SIZE or chunk_hdr_sz < CHUNK_HEADER_SIZE or blk_sz <= 0:
            return None
        return {
            "major": major,
            "minor": minor,
            "file_hdr_sz": file_hdr_sz,
            "chunk_hdr_sz": chunk_hdr_sz,
            "blk_sz": blk_sz,
            "total_blks": total_blks,
            "total_chunks": total_chunks,
            "checksum": checksum,
            "raw_size": blk_sz * total_blks,
            "file_size": p.stat().st_size,
        }
    except OSError:
        return None


def is_sparse_image(path: str | Path) -> bool:
    return read_sparse_header(path) is not None


def unsparse_image(
    src_path: str | Path,
    dst_path: str | Path,
    on_progress: Callable[[int, int], None] | None = None,
) -> dict[str, int]:
    """Convert an Android sparse image to a raw image without external tools."""
    src = Path(src_path)
    dst = Path(dst_path)
    hdr = read_sparse_header(src)
    if not hdr:
        raise ValueError(f"Файл не является корректным Android sparse image: {src.name}")

    dst.parent.mkdir(parents=True, exist_ok=True)
    blk_sz = hdr["blk_sz"]
    total_blks = hdr["total_blks"]
    total_chunks = hdr["total_chunks"]
    expected_size = hdr["raw_size"]
    file_hdr_sz = hdr["file_hdr_sz"]
    chunk_hdr_sz = hdr["chunk_hdr_sz"]

    written_blks = 0
    last_reported_pct = -1

    try:
        with src.open("rb") as fin, dst.open("wb") as fout:
            fin.seek(file_hdr_sz)

            for idx in range(total_chunks):
                ch_raw = fin.read(CHUNK_HEADER_SIZE)
                if len(ch_raw) < CHUNK_HEADER_SIZE:
                    raise ValueError(f"Неожиданный конец sparse-файла на чанке {idx + 1}/{total_chunks}.")
                chunk_type, _reserved, chunk_sz, total_sz = struct.unpack(CHUNK_HEADER_FMT, ch_raw)

                if chunk_hdr_sz > CHUNK_HEADER_SIZE:
                    fin.seek(chunk_hdr_sz - CHUNK_HEADER_SIZE, 1)

                data_sz = total_sz - chunk_hdr_sz
                out_bytes = chunk_sz * blk_sz

                if chunk_type == CHUNK_RAW:
                    if data_sz != out_bytes:
                        raise ValueError(
                            f"Повреждённый RAW-чанк {idx + 1}: ожидалось {out_bytes} Б, в заголовке {data_sz} Б."
                        )
                    remaining = out_bytes
                    while remaining > 0:
                        buf = fin.read(min(IO_CHUNK_SIZE, remaining))
                        if not buf:
                            raise ValueError(f"Неожиданный EOF внутри RAW-чанка {idx + 1}/{total_chunks}.")
                        fout.write(buf)
                        remaining -= len(buf)
                    written_blks += chunk_sz

                elif chunk_type == CHUNK_FILL:
                    if data_sz != 4:
                        raise ValueError(f"Некорректный размер FILL-чанка {idx + 1}: {data_sz} Б.")
                    fill_word = fin.read(4)
                    if len(fill_word) != 4:
                        raise ValueError(f"Неожиданный EOF внутри FILL-чанка {idx + 1}/{total_chunks}.")
                    pattern_block = fill_word * (blk_sz // 4)
                    if len(pattern_block) < blk_sz:
                        pattern_block = (pattern_block + fill_word)[:blk_sz]
                    if fill_word == b"\x00\x00\x00\x00":
                        fout.seek(out_bytes, 1)
                    else:
                        blocks_per_buf = max(1, IO_CHUNK_SIZE // blk_sz)
                        big_buf = pattern_block * blocks_per_buf
                        rem_blks = chunk_sz
                        while rem_blks > 0:
                            n = min(blocks_per_buf, rem_blks)
                            fout.write(big_buf if n == blocks_per_buf else pattern_block * n)
                            rem_blks -= n
                    written_blks += chunk_sz

                elif chunk_type == CHUNK_DONT_CARE:
                    if data_sz != 0:
                        fin.seek(data_sz, 1)
                    fout.seek(out_bytes, 1)
                    written_blks += chunk_sz

                elif chunk_type == CHUNK_CRC32:
                    if data_sz > 0:
                        fin.seek(data_sz, 1)

                else:
                    raise ValueError(f"Неизвестный тип sparse-чанка: 0x{chunk_type:04X} (чанк {idx + 1}).")

                if on_progress and total_chunks > 0:
                    pct = int(((idx + 1) * 100) / total_chunks)
                    if pct >= last_reported_pct + 20 or idx + 1 == total_chunks:
                        last_reported_pct = pct
                        on_progress(idx + 1, total_chunks)

            fout.truncate(expected_size)

        if written_blks != total_blks:
            raise ValueError(
                f"Несовпадение размера после распаковки: записано {written_blks} блоков, ожидалось {total_blks}."
            )
    except Exception:
        try:
            dst.unlink(missing_ok=True)
        except OSError:
            pass
        raise

    return {
        "raw_size": expected_size,
        "file_size": hdr["file_size"],
        "chunks": total_chunks,
        "blocks": written_blks,
    }
