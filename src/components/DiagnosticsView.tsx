import React, { useEffect, useState } from "react";
import { FolderOpen, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { AppConfig, DiagnosticCheck } from "../types";

interface DiagnosticsViewProps {
  config: AppConfig;
  onConfigSaved: (cfg: AppConfig) => void;
  onOpenSetup: () => void;
  onToast: (msg: string, kind?: "info" | "error" | "success") => void;
}

export const DiagnosticsView: React.FC<DiagnosticsViewProps> = ({
  config,
  onConfigSaved,
  onOpenSetup,
  onToast,
}) => {
  const [checks, setChecks] = useState<DiagnosticCheck[]>([]);
  const [platform, setPlatform] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState<AppConfig>(config);

  useEffect(() => {
    setForm(config);
  }, [config]);

  const loadDiag = async () => {
    setLoading(true);
    try {
      const res = await api.diagnostics();
      setChecks(res.checks);
      setPlatform(res.platform);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDiag();
  }, []);

  const handleSave = async () => {
    try {
      const updated = await api.saveConfig(form);
      onConfigSaved(updated);
      onToast("Настройки сохранены.");
      loadDiag();
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const pickFile = async (key: keyof AppConfig, title: string) => {
    const p = await window.flashdeck?.pickFile({ title });
    if (p) setForm((prev) => ({ ...prev, [key]: p }));
  };

  const pickDir = async (key: keyof AppConfig, title: string) => {
    const p = await window.flashdeck?.pickDirectory({ title });
    if (p) setForm((prev) => ({ ...prev, [key]: p }));
  };

  return (
    <div className="space-y-6">
      <section className="panel overflow-hidden">
        <div className="px-4 py-3 border-b border-line flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-zinc-200">Окружение и драйверы</h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              {platform.system} {platform.release} ({platform.arch})
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={onOpenSetup} className="btn">
              Установщик
            </button>
            <button onClick={loadDiag} disabled={loading} className="btn">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Проверить
            </button>
          </div>
        </div>

        <div className="divide-y divide-line">
          {checks.map((c) => (
            <div key={c.id} className="px-4 py-3 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-medium text-zinc-200">{c.title}</div>
                <div className="text-[11px] font-mono text-zinc-500 break-all mt-0.5">{c.detail}</div>
                {!c.ok && <div className="text-[11px] text-zinc-400 mt-1">{c.fix}</div>}
              </div>
              <span
                className={`text-[11px] font-medium shrink-0 ${
                  c.ok ? "text-zinc-400" : "text-red-400"
                }`}
              >
                {c.ok ? "OK" : "Ошибка"}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="panel p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-zinc-200">Пути и параметры MTK</h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              Для MTK V6 укажи --loader и/или --preloader.
            </p>
          </div>
          <button onClick={handleSave} className="btn-primary">
            Сохранить
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {[
            { key: "mtkclient_path" as const, label: "Папка mtkclient", dir: true },
            { key: "spft_path" as const, label: "Папка SP Flash Tool", dir: true },
            { key: "spft_da_path" as const, label: "SPFT Download Agent (DA)", dir: false },
            { key: "backup_dir" as const, label: "Папка бэкапов", dir: true },
            { key: "loader_path" as const, label: "Loader (--loader)", dir: false },
            { key: "preloader_path" as const, label: "Preloader (--preloader)", dir: false },
            { key: "auth_path" as const, label: "Auth (--auth)", dir: false },
            { key: "cert_path" as const, label: "Cert (--cert)", dir: false },
            { key: "adb_path" as const, label: "Путь к adb (пусто — авто)", dir: false },
            { key: "fastboot_path" as const, label: "Путь к fastboot (пусто — авто)", dir: false },
          ].map(({ key, label, dir }) => (
            <div key={key} className="space-y-1">
              <label className="label-muted">{label}</label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={String(form[key] ?? "")}
                  onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))}
                  className="field font-mono"
                />
                <button
                  type="button"
                  onClick={() => (dir ? pickDir(key, label) : pickFile(key, label))}
                  className="btn !px-2.5 shrink-0"
                  title="Выбрать"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <label className="flex items-center gap-2 text-xs text-zinc-400 cursor-pointer select-none pt-1">
          <input
            type="checkbox"
            checked={form.mtk_debug}
            onChange={(e) => setForm((prev) => ({ ...prev, mtk_debug: e.target.checked }))}
            className="accent-zinc-200"
          />
          <span>Включить --debugmode для mtkclient</span>
        </label>
      </section>
    </div>
  );
};
