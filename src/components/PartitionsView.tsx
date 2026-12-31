import React, { useMemo, useState } from "react";
import { Download, FileSpreadsheet, Search } from "lucide-react";
import { api, estimateReadTime, formatBytes } from "../api";
import type { BrandProfile, ConfirmOptions, DeviceInfo, GptMeta, PartitionEntry } from "../types";

interface PartitionsViewProps {
  brand: BrandProfile;
  device: DeviceInfo | null;
  busy: boolean;
  autoReset: boolean;
  mtkEngine: "mtkclient" | "spft";
  onMtkEngineChange: (engine: "mtkclient" | "spft") => void;
  partitions: PartitionEntry[];
  gptMeta: GptMeta | null;
  setPartitions: (parts: PartitionEntry[]) => void;
  setGptMeta: (meta: GptMeta | null) => void;
  onConfirm: (opts: ConfirmOptions) => Promise<boolean>;
  onToast: (msg: string, kind?: "info" | "error" | "success") => void;
}

export const PartitionsView: React.FC<PartitionsViewProps> = ({
  brand,
  device,
  busy,
  autoReset,
  mtkEngine,
  onMtkEngineChange,
  partitions,
  gptMeta,
  setPartitions,
  setGptMeta,
  onConfirm,
  onToast,
}) => {
  const [proto, setProto] = useState<"mtk" | "fastboot">("mtk");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [dragPart, setDragPart] = useState<string | null>(null);
  const [scatterMeta, setScatterMeta] = useState<{
    source: string;
    platform: string;
    storage: string;
    format: string;
  } | null>(null);

  const criticalSet = useMemo(
    () => new Set(brand.critical_partitions.map((p) => p.toLowerCase())),
    [brand.critical_partitions]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return partitions;
    return partitions.filter(
      (p) =>
        p.name.toLowerCase().includes(q) || (p.file_name || "").toLowerCase().includes(q)
    );
  }, [partitions, search]);

  const toggleOne = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleAllVisible = () => {
    if (filtered.length > 0 && filtered.every((p) => selected.has(p.name))) {
      setSelected(new Set());
    } else {
      setSelected(new Set(filtered.map((p) => p.name)));
    }
  };

  const selectCritical = () => {
    const hits = partitions
      .map((p) => p.name)
      .filter((n) => criticalSet.has(n.toLowerCase()));
    setSelected(new Set(hits));
    if (hits.length === 0) {
      onToast(`Критичные разделы (${brand.short}) не найдены в таблице.`);
    }
  };

  const handleReadTable = async () => {
    setLoading(true);
    try {
      const res = await api.readPartitions(
        proto,
        device?.protocol === proto ? device.serial : undefined
      );
      setScatterMeta(null);
      setPartitions(res.partitions || []);
      if (proto === "mtk" && res.storage_type) {
        setGptMeta({
          storage_type: res.storage_type,
          sector_size: res.sector_size || 0,
          disk_size: res.disk_size || 0,
          saved_at: Date.now() / 1000,
        });
      }
      setSelected(new Set());
      onToast(`Загружено разделов: ${res.partitions?.length || 0}`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setLoading(false);
    }
  };

  const loadScatterFromPath = async (path: string) => {
    try {
      const res = await api.parseScatter(path);
      setScatterMeta({
        source: res.source,
        platform: res.platform,
        storage: res.storage,
        format: res.format,
      });
      setPartitions(res.partitions);
      setSelected(new Set());
      onToast(`Scatter: ${res.partitions.length} разделов`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const handleLoadScatter = async () => {
    const path = window.flashdeck?.pickFile
      ? await window.flashdeck.pickFile({
          title: "Выбрать MTK scatter",
          filters: [{ name: "Scatter", extensions: ["txt", "xml"] }],
        })
      : window.prompt("Путь к scatter-файлу (.txt / .xml):");
    if (path) await loadScatterFromPath(path);
  };

  const handleExport = async (fmt: "json" | "txt") => {
    if (!partitions.length) return;
    const content =
      fmt === "json"
        ? JSON.stringify({ meta: gptMeta, partitions }, null, 2)
        : partitions
            .map(
              (p) =>
                `${p.name.padEnd(24)} ${formatBytes(p.size_bytes).padEnd(10)} ${
                  p.start_addr || ""
                } ${p.type || ""}`
            )
            .join("\n");
    if (window.flashdeck?.saveFile) {
      const saved = await window.flashdeck.saveFile({
        title: `Экспорт GPT (${fmt.toUpperCase()})`,
        defaultPath: `flashdeck-gpt.${fmt}`,
        filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
        content,
      });
      if (saved) onToast(`Сохранено: ${saved}`);
    } else {
      await navigator.clipboard.writeText(content).catch(() => {});
      onToast(`Скопировано в буфер (${fmt.toUpperCase()})`);
    }
  };

  const confirmAndRead = async (names: string[]) => {
    if (!names.length) return;
    const totalBytes = partitions
      .filter((p) => names.includes(p.name))
      .reduce((acc, p) => acc + (p.size_bytes || 0), 0);
    const big = totalBytes >= 500 * 1024 * 1024;
    const eta = estimateReadTime(totalBytes, gptMeta?.storage_type);

    if (big) {
      const ok = await onConfirm({
        title: "Чтение большого объёма данных",
        summary: `Выбрано разделов: ${names.length} (${formatBytes(totalBytes)}).`,
        effects: [
          `Ориентировочное время: ${eta} (${
            gptMeta?.storage_type === "ufs" ? "UFS ~13 MB/s" : "eMMC ~1.5 MB/s"
          }).`,
          "На длинном чтении возможен обрыв USB — используй задний порт ПК.",
          "Разделы вроде userdata/super обычно не нужны для спасения телефона.",
        ],
        detail: names.slice(0, 12).join(", ") + (names.length > 12 ? ` … (+${names.length - 12})` : ""),
        confirmLabel: "Всё равно считать",
        severity: "warn",
      });
      if (!ok) return;
    }

    try {
      const dir =
        names.length > 1 && window.flashdeck?.pickDirectory
          ? await window.flashdeck.pickDirectory({ title: "Папка для дампов" })
          : undefined;
      const res = await api.partitionOp({
        protocol: "mtk",
        op: "read",
        partitions: names,
        output_dir: dir || undefined,
        brand_id: brand.id,
        device_name: scatterMeta?.platform || (device?.protocol !== "mtk" ? device?.label : undefined),
        auto_reset: autoReset,
      });
      onToast(`Чтение запущено: ${res.output_dir}`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const confirmAndFlash = async (name: string, file: string) => {
    const isCrit = criticalSet.has(name.toLowerCase());
    const useSpftScatter = proto === "mtk" && mtkEngine === "spft" && Boolean(scatterMeta?.source);
    const engineLabel = proto === "mtk" ? (mtkEngine === "spft" ? "SP Flash Tool" : "mtkclient") : "Fastboot";
    const ok = await onConfirm({
      title: `Прошивка раздела ${name}`,
      summary: `Файл будет записан напрямую в раздел ${name} через ${engineLabel}.`,
      effects: [
        "Старое содержимое раздела будет полностью перезаписано.",
        ...(useSpftScatter
          ? [
              "Используется режим Download Only по открытому scatter (надёжнее download-withoutScatter на Linux).",
              ...(name.toLowerCase() !== "preloader"
                ? ["Подсказка: в BROM-режиме SPFT может потребовать preloader (ошибка 5054)."]
                : []),
            ]
          : proto === "mtk" && mtkEngine === "spft"
          ? ["SP Flash Tool нативно распакует sparse-образ (download-withoutScatter)."]
          : []),
        ...(isCrit
          ? [`ВНИМАНИЕ: ${name} — критичный раздел! Ошибочный образ может убить IMEI или превратить телефон в кирпич.`]
          : []),
        "Не отключай USB-кабель во время записи.",
      ],
      detail: `${file}\n→ ${name} (${engineLabel})`,
      confirmLabel: "Прошить",
      severity: "danger",
    });
    if (!ok) return;
    try {
      if (useSpftScatter && scatterMeta?.source) {
        await api.partitionOp({
          protocol: "mtk",
          engine: "spft",
          op: "scatter_download",
          partitions: [name],
          scatter_path: scatterMeta.source,
          file_overrides: { [name]: file },
          brand_id: brand.id,
          auto_reset: autoReset,
        });
      } else {
        await api.partitionOp({
          protocol: proto,
          engine: proto === "mtk" ? mtkEngine : undefined,
          op: "write",
          partitions: [name],
          file_path: file,
          chip_name: scatterMeta?.platform || undefined,
          storage_type: scatterMeta?.storage || gptMeta?.storage_type || undefined,
          serial: device?.protocol === proto ? device.serial : undefined,
          brand_id: brand.id,
          auto_reset: autoReset,
        });
      }
      onToast(`Запись ${name} (${engineLabel}) запущена`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const confirmAndScatterSpft = async () => {
    if (!scatterMeta?.source) return;
    const chosen = Array.from(selected);
    const missingPreloader =
      chosen.length > 0 && !chosen.some((n) => n.toLowerCase() === "preloader");
    const ok = await onConfirm({
      title: "SP Flash Tool — Download Only",
      summary:
        chosen.length > 0
          ? `Будут прошиты выбранные разделы (${chosen.length}) по scatter-файлу.`
          : "Будут прошиты все разделы с файлами из scatter-файла (строго Download Only).",
      effects: [
        "Режим строго Download Only — без Format All (NVRAM/IMEI не трогаются).",
        "SP Flash Tool сам распакует sparse-образы (system/cache/userdata).",
        ...(missingPreloader
          ? [
              "Подсказка: preloader не выбран — в BROM-режиме SPFT может выдать ошибку 5054 (нет EMI/DRAM). Если вылетит 5054, отметь preloader (только от родной прошивки!).",
            ]
          : []),
        "Не отключай USB-кабель во время прошивки.",
      ],
      detail:
        `${scatterMeta.source}\n` +
        (chosen.length > 0 ? `Разделы: ${chosen.join(", ")}` : "Все включённые разделы scatter"),
      confirmLabel: "Прошить (SPFT)",
      severity: "danger",
    });
    if (!ok) return;
    try {
      await api.partitionOp({
        protocol: "mtk",
        engine: "spft",
        op: "scatter_download",
        partitions: chosen,
        scatter_path: scatterMeta.source,
        brand_id: brand.id,
        auto_reset: autoReset,
      });
      onToast("SP Flash Tool (Download Only) запущен");
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const handleFlashPick = async (name: string) => {
    const file = window.flashdeck?.pickFile
      ? await window.flashdeck.pickFile({
          title: `Образ для раздела ${name}`,
          filters: [
            { name: "Images", extensions: ["img", "bin", "mbn", "elf"] },
            { name: "All", extensions: ["*"] },
          ],
        })
      : window.prompt(`Путь к файлу для ${name}:`);
    if (file) await confirmAndFlash(name, file);
  };

  const handleErase = async (names: string[]) => {
    if (!names.length) return;
    const dangerNames = names.filter((n) => criticalSet.has(n.toLowerCase()));
    const ok = await onConfirm({
      title: `Очистка (Erase) разделов`,
      summary: `Будут полностью стёрты ${names.length} раздел(ов) через ${proto.toUpperCase()}.`,
      effects: [
        "Содержимое разделов удалится без возможности восстановления без бэкапа.",
        ...(dangerNames.length
          ? [`ОПАСНО: выбраны критичные разделы (${dangerNames.join(", ")}). Можно потерять IMEI или загрузочность.`]
          : []),
      ],
      detail: names.join(", "),
      confirmLabel: "Стереть",
      severity: "danger",
    });
    if (!ok) return;
    try {
      await api.partitionOp({
        protocol: proto,
        op: "erase",
        partitions: names,
        serial: device?.protocol === proto ? device.serial : undefined,
        brand_id: brand.id,
        auto_reset: autoReset,
      });
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const getDroppedPath = (e: React.DragEvent): string | null => {
    const f = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
    return f?.path || null;
  };

  const selectedBytes = useMemo(
    () =>
      partitions
        .filter((p) => selected.has(p.name))
        .reduce((acc, p) => acc + (p.size_bytes || 0), 0),
    [partitions, selected]
  );

  return (
    <div
      className="space-y-4"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        const p = getDroppedPath(e);
        if (p && /\.(txt|xml)$/i.test(p)) {
          e.preventDefault();
          loadScatterFromPath(p);
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-md border border-line bg-bg-subtle p-0.5">
            {(["mtk", "fastboot"] as const).map((p) => (
              <button
                key={p}
                onClick={() => setProto(p)}
                className={`px-3 py-1 rounded-[5px] text-xs font-medium transition ${
                  proto === p ? "bg-bg-elevated text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {p === "mtk" ? "MTK" : "Fastboot"}
              </button>
            ))}
          </div>
          {proto === "mtk" && (
            <div
              className="inline-flex items-center rounded-md border border-line bg-bg-subtle p-0.5"
              title="Движок прошивки MTK: mtkclient или SP Flash Tool (Download Only)"
            >
              {(["mtkclient", "spft"] as const).map((eng) => (
                <button
                  key={eng}
                  onClick={() => onMtkEngineChange(eng)}
                  className={`px-2.5 py-1 rounded-[5px] text-xs font-medium transition ${
                    mtkEngine === eng ? "bg-bg-elevated text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  {eng === "mtkclient" ? "mtkclient" : "SPFT"}
                </button>
              ))}
            </div>
          )}
          <button onClick={handleReadTable} disabled={loading || busy} className="btn-primary">
            {loading ? "Чтение…" : proto === "mtk" ? "Считать GPT" : "Считать разделы"}
          </button>
          <button onClick={handleLoadScatter} className="btn">
            <FileSpreadsheet className="w-3.5 h-3.5 text-zinc-400" />
            Scatter
          </button>
          {proto === "mtk" && mtkEngine === "spft" && scatterMeta && (
            <button onClick={confirmAndScatterSpft} disabled={busy} className="btn-primary">
              Прошить SPFT{selected.size > 0 ? ` (${selected.size})` : " (scatter)"}
            </button>
          )}
          {partitions.length > 0 && (
            <button onClick={() => handleExport("json")} className="btn-subtle" title="Экспорт в JSON">
              <Download className="w-3.5 h-3.5" />
              JSON
            </button>
          )}
          {partitions.length > 0 && (
            <button onClick={() => handleExport("txt")} className="btn-subtle" title="Экспорт в TXT">
              TXT
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button onClick={selectCritical} disabled={partitions.length === 0} className="btn-subtle">
            Критичные
          </button>
          {proto === "mtk" && (
            <button
              onClick={() => confirmAndRead(Array.from(selected))}
              disabled={busy || selected.size === 0}
              className="btn"
            >
              Считать ({selected.size}
              {selectedBytes > 0 ? ` · ${formatBytes(selectedBytes)}` : ""})
            </button>
          )}
          <button
            onClick={() => handleErase(Array.from(selected))}
            disabled={busy || selected.size === 0}
            className="btn-danger"
          >
            Стереть ({selected.size})
          </button>
        </div>
      </div>

      {/* Meta strip */}
      {(scatterMeta || (gptMeta && partitions.length > 0)) && (
        <div className="text-[11px] text-zinc-500 font-mono flex flex-wrap items-center justify-between gap-2 px-1">
          <span className="truncate">
            {scatterMeta
              ? `scatter: ${scatterMeta.source}`
              : `кеш GPT${
                  gptMeta?.saved_at
                    ? ` от ${new Date(gptMeta.saved_at * 1000).toLocaleString()}`
                    : ""
                }`}
          </span>
          <span>
            {scatterMeta
              ? `${scatterMeta.platform || "—"} · ${scatterMeta.storage || "—"}`
              : `${gptMeta?.storage_type?.toUpperCase() || "—"}${
                  gptMeta?.disk_size ? ` · ${formatBytes(gptMeta.disk_size)}` : ""
                }${gptMeta?.sector_size ? ` · ${gptMeta.sector_size} B/sec` : ""}`}
          </span>
        </div>
      )}

      <div className="relative">
        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Фильтр по разделу… (можно перетащить .img на строку или scatter сюда)"
          className="field !pl-8"
        />
      </div>

      <div className="panel overflow-hidden">
        <div className="overflow-x-auto max-h-[54vh]">
          <table className="w-full text-left border-collapse">
            <thead className="bg-bg-subtle sticky top-0 z-10 text-[11px] font-medium text-zinc-500 border-b border-line">
              <tr>
                <th className="py-2.5 px-3 w-10">
                  <input
                    type="checkbox"
                    checked={filtered.length > 0 && filtered.every((p) => selected.has(p.name))}
                    onChange={toggleAllVisible}
                    className="accent-zinc-200"
                  />
                </th>
                <th className="py-2.5 px-3">Раздел</th>
                <th className="py-2.5 px-3">Размер</th>
                <th className="py-2.5 px-3">Смещение</th>
                <th className="py-2.5 px-3">Файл / тип</th>
                <th className="py-2.5 px-3 text-right">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-zinc-500">
                    Таблица пуста. Считай GPT с устройства или перетащи сюда scatter-файл.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const isCrit = criticalSet.has(p.name.toLowerCase());
                  const checked = selected.has(p.name);
                  const isDrag = dragPart === p.name;
                  return (
                    <tr
                      key={p.name}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragPart !== p.name) setDragPart(p.name);
                      }}
                      onDragLeave={() => {
                        if (dragPart === p.name) setDragPart(null);
                      }}
                      onDrop={(e) => {
                        const file = getDroppedPath(e);
                        setDragPart(null);
                        if (file && !/\.(txt|xml)$/i.test(file)) {
                          e.preventDefault();
                          e.stopPropagation();
                          confirmAndFlash(p.name, file);
                        }
                      }}
                      className={`transition hover:bg-bg-elevated/50 ${
                        isDrag
                          ? "bg-zinc-800/80 ring-1 ring-inset ring-zinc-400"
                          : checked
                          ? "bg-bg-elevated/70"
                          : ""
                      }`}
                    >
                      <td className="py-2 px-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleOne(p.name)}
                          className="accent-zinc-200"
                        />
                      </td>
                      <td className="py-2 px-3 font-mono text-zinc-100">
                        {p.name}
                        {isCrit && (
                          <span className="ml-2 font-sans text-[10px] text-zinc-500">critical</span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono text-zinc-400 tabular-nums">
                        {formatBytes(p.size_bytes)}
                      </td>
                      <td className="py-2 px-3 font-mono text-zinc-500 tabular-nums">
                        {p.start_addr || "—"}
                      </td>
                      <td className="py-2 px-3 font-mono text-zinc-500">
                        {p.file_name || p.type || "—"}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          {proto === "mtk" && (
                            <button
                              disabled={busy}
                              onClick={() => confirmAndRead([p.name])}
                              className="btn-subtle !py-1 !px-2 text-[11px]"
                            >
                              Read
                            </button>
                          )}
                          <button
                            disabled={busy}
                            onClick={() => handleFlashPick(p.name)}
                            className="btn-subtle !py-1 !px-2 text-[11px]"
                          >
                            Flash
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => handleErase([p.name])}
                            className="btn-subtle !py-1 !px-2 text-[11px] hover:!text-red-300"
                          >
                            Erase
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
