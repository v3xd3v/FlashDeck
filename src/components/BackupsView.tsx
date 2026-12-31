import React, { useEffect, useState } from "react";
import { FolderOpen, Hash, RefreshCw, Trash2 } from "lucide-react";
import { api, formatBytes } from "../api";
import type { BackupsSummary, BrandProfile, ConfirmOptions } from "../types";

interface BackupsViewProps {
  brand: BrandProfile;
  busy: boolean;
  onConfirm: (opts: ConfirmOptions) => Promise<boolean>;
  onToast: (msg: string, kind?: "info" | "error" | "success") => void;
}

export const BackupsView: React.FC<BackupsViewProps> = ({
  brand,
  busy,
  onConfirm,
  onToast,
}) => {
  const [data, setData] = useState<BackupsSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [openFolder, setOpenFolder] = useState<string>("");
  const [hashes, setHashes] = useState<Record<string, string>>({});
  const [compareGpt, setCompareGpt] = useState(true);

  const load = async (withGpt = compareGpt) => {
    setLoading(true);
    try {
      const res = await api.getBackups(brand.id, withGpt);
      setData(res);
      if (!openFolder && res.folders.length > 0) {
        setOpenFolder(res.folders[0].name);
      }
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(compareGpt);
  }, [brand.id, compareGpt]);

  const currentFolder = data?.folders.find((f) => f.name === openFolder) || data?.folders[0] || null;

  const handleHash = async (folder: string, filename: string) => {
    const key = `${folder}/${filename}`;
    try {
      const res = await api.hashBackupFile(folder, filename);
      setHashes((prev) => ({ ...prev, [key]: res.sha256 }));
      await navigator.clipboard.writeText(res.sha256).catch(() => {});
      onToast(`SHA256 посчитан и скопирован: ${res.sha256.slice(0, 12)}…`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const handleDelete = async (folder: string, filename: string, isEmpty: boolean) => {
    const ok = await onConfirm({
      title: `Удалить файл бэкапа`,
      summary: `Вы удаляете ${filename} из папки ${folder}.`,
      effects: [
        isEmpty ? "Файл пустой (0 байт), восстановить из него ничего нельзя." : "Файл будет удалён с диска безвозвратно.",
        "Убедись, что у тебя есть другая копия, если это критичный раздел.",
      ],
      confirmLabel: "Удалить",
      severity: isEmpty ? "warn" : "danger",
    });
    if (!ok) return;
    try {
      await api.deleteBackupFile(folder, filename);
      onToast(`Удалено: ${filename}`);
      load();
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const handleDumpMissing = async (parts: string[]) => {
    if (!parts.length) return;
    const ok = await onConfirm({
      title: "Дослить недостающие разделы",
      summary: `Будут считаны разделы (${parts.length} шт.) через MTK в новую папку бэкапа.`,
      effects: [
        "Выполняется только чтение — данные на телефоне не изменяются.",
        "После нажатия подключи выключенный телефон по USB (для V6 — без кнопок).",
      ],
      detail: parts.join(", "),
      confirmLabel: "Начать чтение",
      severity: "info",
    });
    if (!ok) return;
    try {
      const res = await api.partitionOp({
        protocol: "mtk",
        op: "read",
        partitions: parts,
        brand_id: brand.id,
      });
      onToast(`Чтение запущено: ${res.output_dir}`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-[15px] font-semibold text-zinc-100">Бэкапы</h1>
          <p className="text-xs text-zinc-500 mt-0.5 font-mono">
            {data?.backup_dir || "—"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-zinc-400 cursor-pointer select-none mr-1">
            <input
              type="checkbox"
              checked={compareGpt}
              onChange={(e) => setCompareGpt(e.target.checked)}
              className="accent-zinc-200"
            />
            <span>Сверять с GPT</span>
          </label>
          {data?.backup_dir && (
            <button
              onClick={() => window.flashdeck?.openPath(data.backup_dir)}
              className="btn"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Открыть папку
            </button>
          )}
          <button onClick={() => load()} disabled={loading} className="btn">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Обновить
          </button>
        </div>
      </div>

      {/* Missing critical summary */}
      {data && data.missing_critical.length > 0 && (
        <div className="panel p-4 flex flex-wrap items-center justify-between gap-3 border-red-900/60">
          <div className="min-w-0">
            <div className="text-xs font-medium text-zinc-100">
              Не найдены критичные разделы ({brand.short})
            </div>
            <div className="text-[11px] font-mono text-zinc-400 mt-0.5 break-all">
              {data.missing_critical.join(", ")}
            </div>
          </div>
          <button
            disabled={busy}
            onClick={() => handleDumpMissing(data.missing_critical)}
            className="btn-primary shrink-0"
          >
            Дослить критичные
          </button>
        </div>
      )}

      {data && data.missing_from_gpt.length > 0 && (
        <div className="panel p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-zinc-200">
              Сверка с последней GPT: нет целых дампов для {data.missing_from_gpt.length} разделов
            </div>
            <div className="text-[11px] font-mono text-zinc-500 mt-0.5 truncate">
              {data.missing_from_gpt.slice(0, 14).join(", ")}
              {data.missing_from_gpt.length > 14 ? ` … (+${data.missing_from_gpt.length - 14})` : ""}
            </div>
          </div>
          <button
            disabled={busy}
            onClick={() => handleDumpMissing(data.missing_from_gpt.slice(0, 30))}
            className="btn shrink-0"
          >
            Дослить
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Folders list */}
        <div className="panel lg:col-span-4 divide-y divide-line overflow-hidden h-fit">
          {!data || data.folders.length === 0 ? (
            <div className="p-6 text-center text-xs text-zinc-500">Папок с бэкапами пока нет.</div>
          ) : (
            data.folders.map((f) => {
              const active = currentFolder?.name === f.name;
              const bad = f.empty_count + f.partial_count;
              return (
                <button
                  key={f.name}
                  onClick={() => setOpenFolder(f.name)}
                  className={`w-full text-left px-3.5 py-2.5 transition ${
                    active ? "bg-bg-elevated" : "hover:bg-bg-elevated/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-zinc-100 truncate">{f.name}</span>
                    {bad > 0 ? (
                      <span className="text-[10px] text-red-400 shrink-0">{bad} битых</span>
                    ) : compareGpt && data.has_gpt && f.file_count > 0 && f.gpt_matched === false ? (
                      <span className="text-[10px] text-zinc-500 shrink-0">другая GPT</span>
                    ) : null}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-0.5 tabular-nums">
                    {f.file_count} файлов · {formatBytes(f.total_bytes)}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Files table */}
        <div className="panel lg:col-span-8 overflow-hidden">
          {currentFolder ? (
            <>
              <div className="px-4 py-2.5 border-b border-line flex items-center justify-between gap-2">
                <span className="font-mono text-xs text-zinc-200 truncate">{currentFolder.name}</span>
                <button
                  onClick={() => window.flashdeck?.openPath(currentFolder.path)}
                  className="btn-subtle !py-1 text-[11px]"
                >
                  Открыть
                </button>
              </div>
              <div className="overflow-x-auto max-h-[54vh]">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-bg-subtle sticky top-0 text-[11px] font-medium text-zinc-500 border-b border-line">
                    <tr>
                      <th className="py-2 px-3">Файл</th>
                      <th className="py-2 px-3">Размер</th>
                      <th className="py-2 px-3">Статус</th>
                      <th className="py-2 px-3 text-right">Действия</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/70 text-xs">
                    {currentFolder.files.map((file) => {
                      const key = `${currentFolder.name}/${file.name}`;
                      const sha = hashes[key];
                      return (
                        <tr key={file.name} className="hover:bg-bg-elevated/40 transition">
                          <td className="py-2 px-3 font-mono text-zinc-200">
                            <div>{file.name}</div>
                            {sha && (
                              <div className="text-[10px] text-zinc-500 mt-0.5 break-all">
                                sha256: {sha}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-zinc-400 tabular-nums whitespace-nowrap">
                            {formatBytes(file.size_bytes)}
                            {file.expected_bytes > 0 && file.status === "partial" && (
                              <span className="text-zinc-600"> / {formatBytes(file.expected_bytes)}</span>
                            )}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {file.status === "empty" ? (
                              <span className="text-[11px] text-red-400">0 байт</span>
                            ) : file.status === "partial" ? (
                              <span className="text-[11px] text-red-300">неполный</span>
                            ) : (
                              <span className="text-[11px] text-zinc-500">ok</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {(file.status === "empty" || file.status === "partial") && (
                                <button
                                  disabled={busy}
                                  onClick={() => handleDumpMissing([file.partition])}
                                  className="btn-subtle !py-1 !px-2 text-[11px]"
                                >
                                  Дослить
                                </button>
                              )}
                              <button
                                onClick={() => handleHash(currentFolder.name, file.name)}
                                className="btn-subtle !p-1"
                                title="Посчитать SHA256"
                              >
                                <Hash className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() =>
                                  handleDelete(currentFolder.name, file.name, file.status === "empty")
                                }
                                className="btn-subtle !p-1 hover:!text-red-300"
                                title="Удалить"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="p-10 text-center text-xs text-zinc-500">Выбери папку слева.</div>
          )}
        </div>
      </div>
    </div>
  );
};
