import React, { useState } from "react";
import { Check, Copy, Download, ExternalLink, FolderOpen, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { SetupItem, SetupProgressEvent, SetupStatus } from "../types";

interface SetupModalProps {
  open: boolean;
  status: SetupStatus | null;
  progressMap: Record<string, SetupProgressEvent>;
  onRecheck: () => void;
  onClose: () => void;
  onToast: (msg: string, kind?: "info" | "error" | "success") => void;
}

export const SetupModal: React.FC<SetupModalProps> = ({
  open,
  status,
  progressMap,
  onRecheck,
  onClose,
  onToast,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  if (!open || !status) return null;

  const handleSavePath = async (item: SetupItem, dirPath: string) => {
    if (!item.config_key || !dirPath) return;
    try {
      await api.saveConfig({ [item.config_key]: dirPath });
      onToast(`Путь сохранён: ${dirPath}`);
      await onRecheck();
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const handlePickDir = async (item: SetupItem) => {
    const dir = window.flashdeck?.pickDirectory
      ? await window.flashdeck.pickDirectory({ title: `Выбрать папку: ${item.title}` })
      : window.prompt(`Путь к папке (${item.title}):`);
    if (dir) await handleSavePath(item, dir);
  };

  const handleOpenExternal = async (url: string) => {
    if (window.flashdeck?.openExternal) {
      await window.flashdeck.openExternal(url);
    } else {
      window.open(url, "_blank");
    }
  };

  const handleAction = async (item: SetupItem) => {
    if (item.auto_install) {
      try {
        await api.installSetupComponent(item.id);
      } catch (e: unknown) {
        onToast(e instanceof Error ? e.message : String(e), "error");
      }
      return;
    }
    if (item.detected_path && item.config_key) {
      await handleSavePath(item, item.detected_path);
      return;
    }
    if (item.pick_dir && item.config_key) {
      await handlePickDir(item);
      return;
    }
    if (item.install_cmd) {
      try {
        await navigator.clipboard.writeText(item.install_cmd);
        setCopiedId(item.id);
        setTimeout(() => setCopiedId(null), 1800);
        onToast("Команда установки скопирована — вставь её в терминал.");
      } catch {
        onToast("Не удалось скопировать команду.", "error");
      }
      return;
    }
    if (item.external_url) {
      await handleOpenExternal(item.external_url);
    }
  };

  const handleRecheck = async () => {
    setChecking(true);
    try {
      await onRecheck();
    } finally {
      setChecking(false);
    }
  };

  const anyRunning = Object.values(progressMap).some((p) => p.running);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 px-4">
      <div className="panel w-full max-w-lg shadow-2xl overflow-hidden border-line-strong">
        <div className="px-5 pt-5 pb-3 border-b border-line">
          <h2 className="text-sm font-semibold text-zinc-100">Проверка компонентов</h2>
          <p className="text-xs text-zinc-500 mt-1">
            {status.ok
              ? "Все нужные инструменты и драйверы на месте."
              : "Для полной работы не хватает некоторых компонентов. Можно скачать их прямо сейчас или пропустить."}
          </p>
        </div>

        <div className="divide-y divide-line">
          {status.items.map((item) => {
            const prog = progressMap[item.id];
            const running = Boolean(prog?.running);
            return (
              <div key={item.id} className="px-5 py-3.5 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-100">{item.title}</div>
                    <div className="text-[11px] font-mono text-zinc-500 break-all mt-0.5">
                      {prog?.stage || item.detail}
                    </div>
                  </div>

                  {item.ok && item.detected_path && item.config_key ? (
                    <button
                      onClick={() => handleAction(item)}
                      className="btn shrink-0"
                    >
                      {item.action_label || "Сохранить путь"}
                    </button>
                  ) : item.ok ? (
                    <span className="text-[11px] text-zinc-400 shrink-0">OK</span>
                  ) : (
                    <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                      <button
                        disabled={running}
                        onClick={() => handleAction(item)}
                        className={item.auto_install ? "btn-primary shrink-0" : "btn shrink-0"}
                      >
                        {running ? (
                          "Установка…"
                        ) : item.auto_install ? (
                          <>
                            <Download className="w-3.5 h-3.5" />
                            {item.action_label}
                          </>
                        ) : item.pick_dir ? (
                          <>
                            <FolderOpen className="w-3.5 h-3.5" />
                            {item.action_label}
                          </>
                        ) : item.install_cmd ? (
                          <>
                            {copiedId === item.id ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            {copiedId === item.id ? "Скопировано" : item.action_label}
                          </>
                        ) : (
                          <>
                            <ExternalLink className="w-3.5 h-3.5" />
                            {item.action_label}
                          </>
                        )}
                      </button>
                      {item.pick_dir && item.external_url && (
                        <button
                          onClick={() => handleOpenExternal(item.external_url!)}
                          className="btn-subtle shrink-0"
                          title={item.download_label || "Скачать"}
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          {item.download_label || "Скачать"}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {running && (
                  <div className="h-1 w-full rounded bg-bg overflow-hidden">
                    <div
                      className={`h-full bg-zinc-200 transition-all duration-150 ${
                        prog?.percent == null ? "w-1/3 animate-pulse" : ""
                      }`}
                      style={
                        prog?.percent != null
                          ? { width: `${Math.min(100, Math.max(0, prog.percent))}%` }
                          : undefined
                      }
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="px-5 py-3 border-t border-line bg-bg flex items-center justify-between gap-2">
          <button onClick={handleRecheck} disabled={checking || anyRunning} className="btn">
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
            Проверить снова
          </button>
          <button onClick={onClose} className={status.ok ? "btn-primary" : "btn-subtle"}>
            {status.ok ? "Готово" : "Пропустить"}
          </button>
        </div>
      </div>
    </div>
  );
};
