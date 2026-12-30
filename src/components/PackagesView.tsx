import React, { useMemo, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { api } from "../api";
import type { AdbPackage, ConfirmOptions, DeviceInfo } from "../types";

interface PackagesViewProps {
  device: DeviceInfo | null;
  busy: boolean;
  onConfirm: (opts: ConfirmOptions) => Promise<boolean>;
  onToast: (msg: string, kind?: "info" | "error" | "success") => void;
}

export const PackagesView: React.FC<PackagesViewProps> = ({
  device,
  busy,
  onConfirm,
  onToast,
}) => {
  const [scope, setScope] = useState<"3p" | "system" | "all">("3p");
  const [packages, setPackages] = useState<AdbPackage[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [restoreName, setRestoreName] = useState("");

  const adbSerial = device?.protocol === "adb" ? device.serial : undefined;

  const load = async (nextScope = scope) => {
    setLoading(true);
    try {
      const res = await api.getAdbPackages(nextScope, adbSerial);
      setPackages(res.packages);
      setSelected(new Set());
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setLoading(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return packages;
    return packages.filter((p) => p.name.toLowerCase().includes(q));
  }, [packages, search]);

  const toggle = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const runBatch = async (
    action: "disable" | "enable" | "uninstall" | "restore",
    names: string[]
  ) => {
    if (!names.length) return;
    const labels: Record<typeof action, { title: string; summary: string; effects: string[]; sev: "info" | "warn" | "danger" }> = {
      disable: {
        title: "Заморозить пакеты",
        summary: `Отключить ${names.length} пакет(ов) для пользователя 0 (без удаления данных).`,
        effects: [
          "Приложения пропадут из лаунчера и перестанут запускаться.",
          "Можно вернуть кнопкой «Включить».",
        ],
        sev: "warn",
      },
      enable: {
        title: "Включить пакеты",
        summary: `Снова активировать ${names.length} пакет(ов).`,
        effects: ["Пакеты снова станут доступны в системе."],
        sev: "info",
      },
      uninstall: {
        title: "Удалить пакеты для user 0",
        summary: `Удалить ${names.length} пакет(ов) без root.`,
        effects: [
          "Данные этих приложений будут удалены.",
          "Системные пакеты при ошибке можно вернуть через «Восстановить» (install-existing).",
          "Не удаляй системные компоненты, если не уверен — возможен bootloop.",
        ],
        sev: "danger",
      },
      restore: {
        title: "Восстановить системный пакет",
        summary: `Выполнить cmd package install-existing для ${names.join(", ")}.`,
        effects: ["Пакет вернётся для user 0, если его APK остался в system/vendor."],
        sev: "info",
      },
    };
    const meta = labels[action];
    const ok = await onConfirm({
      title: meta.title,
      summary: meta.summary,
      effects: meta.effects,
      detail: names.slice(0, 12).join("\n") + (names.length > 12 ? `\n… (+${names.length - 12})` : ""),
      confirmLabel: "Выполнить",
      severity: meta.sev,
    });
    if (!ok) return;
    try {
      await api.runAdbPackageAction({ action, packages: names, serial: adbSerial });
      onToast(`Запущено: ${action} (${names.length})`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-md border border-line bg-bg-subtle p-0.5">
            {(
              [
                ["3p", "Сторонние"],
                ["system", "Системные"],
                ["all", "Все"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                onClick={() => {
                  setScope(val);
                  if (packages.length > 0) load(val);
                }}
                className={`px-3 py-1 rounded-[5px] text-xs font-medium transition ${
                  scope === val ? "bg-bg-elevated text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button onClick={() => load(scope)} disabled={loading || busy} className="btn-primary">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {packages.length ? "Обновить" : "Загрузить"}
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            disabled={busy || selected.size === 0}
            onClick={() => runBatch("disable", Array.from(selected))}
            className="btn"
          >
            Отключить ({selected.size})
          </button>
          <button
            disabled={busy || selected.size === 0}
            onClick={() => runBatch("enable", Array.from(selected))}
            className="btn"
          >
            Включить
          </button>
          <button
            disabled={busy || selected.size === 0}
            onClick={() => runBatch("uninstall", Array.from(selected))}
            className="btn-danger"
          >
            Удалить
          </button>
        </div>
      </div>

      {/* Restore helper */}
      <div className="flex gap-2">
        <input
          type="text"
          value={restoreName}
          onChange={(e) => setRestoreName(e.target.value)}
          placeholder="Восстановить удалённый пакет по имени (напр. com.xiaomi.mipicks)"
          className="field font-mono"
        />
        <button
          disabled={busy || !restoreName.trim()}
          onClick={() => runBatch("restore", [restoreName.trim()])}
          className="btn shrink-0"
        >
          Восстановить
        </button>
      </div>

      <div className="relative">
        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск пакета…"
          className="field !pl-8"
        />
      </div>

      <div className="panel overflow-hidden">
        <div className="max-h-[54vh] overflow-y-auto divide-y divide-line/70">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-zinc-500">
              {packages.length === 0
                ? "Подключи телефон по ADB и нажми «Загрузить»."
                : "Ничего не найдено."}
            </div>
          ) : (
            filtered.map((pkg) => {
              const checked = selected.has(pkg.name);
              return (
                <label
                  key={pkg.name}
                  className={`px-4 py-2 flex items-center justify-between gap-3 cursor-pointer transition hover:bg-bg-elevated/40 ${
                    checked ? "bg-bg-elevated/60" : ""
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(pkg.name)}
                      className="accent-zinc-200"
                    />
                    <span className="font-mono text-xs text-zinc-200 truncate">{pkg.name}</span>
                  </div>
                  {pkg.disabled && (
                    <span className="text-[11px] text-zinc-500 shrink-0">отключено</span>
                  )}
                </label>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
