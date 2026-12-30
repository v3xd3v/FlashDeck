import React, { useMemo, useState } from "react";
import { Plus, Search, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { BrandProfile, CommandPreset, ConfirmOptions, DeviceInfo, Protocol } from "../types";

interface CommandsViewProps {
  brand: BrandProfile;
  device: DeviceInfo | null;
  commands: CommandPreset[];
  busy: boolean;
  onReloadCommands: () => void;
  onConfirm: (opts: ConfirmOptions) => Promise<boolean>;
  onToast: (msg: string, kind?: "info" | "error" | "success") => void;
}

export const CommandsView: React.FC<CommandsViewProps> = ({
  brand,
  device,
  commands,
  busy,
  onReloadCommands,
  onConfirm,
  onToast,
}) => {
  const [protoFilter, setProtoFilter] = useState<"all" | Protocol>("all");
  const [onlyBrand, setOnlyBrand] = useState(false);
  const [search, setSearch] = useState("");
  const [paramValues, setParamValues] = useState<Record<string, Record<string, string>>>({});
  const [showAdd, setShowAdd] = useState(false);

  const [newProto, setNewProto] = useState<Protocol>("fastboot");
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newArgs, setNewArgs] = useState("");
  const [newRisk, setNewRisk] = useState<"safe" | "warn" | "danger">("warn");

  const [rawProto, setRawProto] = useState<Protocol>("adb");
  const [rawArgs, setRawArgs] = useState("");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return commands.filter((c) => {
      if (protoFilter !== "all" && c.protocol !== protoFilter) return false;
      if (onlyBrand && !c.brands.includes(brand.id)) return false;
      if (q) {
        const hay = `${c.title} ${c.description} ${c.args.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [commands, protoFilter, onlyBrand, search, brand.id]);

  const setParam = (cmdId: string, key: string, val: string) => {
    setParamValues((prev) => ({
      ...prev,
      [cmdId]: { ...(prev[cmdId] || {}), [key]: val },
    }));
  };

  const runPreset = async (cmd: CommandPreset) => {
    if (cmd.risk === "danger" || cmd.risk === "warn") {
      const ok = await onConfirm({
        title: cmd.title,
        summary: cmd.description,
        effects:
          cmd.risk === "danger"
            ? ["Потенциально опасная команда — может изменить системные разделы или стереть данные."]
            : ["Команда изменяет состояние устройства или системы."],
        detail: `${cmd.protocol} ${cmd.args.join(" ")}`,
        confirmLabel: "Запустить",
        severity: cmd.risk === "danger" ? "danger" : "warn",
      });
      if (!ok) return;
    }
    try {
      await api.runCommand({
        command_id: cmd.id,
        params: paramValues[cmd.id] || {},
        serial: device?.protocol === cmd.protocol ? device.serial : undefined,
      });
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const runRaw = async () => {
    const trimmed = rawArgs.trim();
    if (!trimmed) return;
    const args = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((s) => s.replace(/^"|"$/g, "")) || [];
    try {
      await api.runCommand({
        protocol: rawProto,
        args,
        title: `${rawProto} custom`,
        serial: device?.protocol === rawProto ? device.serial : undefined,
      });
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const handleAddCustom = async () => {
    const args = newArgs.trim().match(/(?:[^\s"]+|"[^"]*")+/g)?.map((s) => s.replace(/^"|"$/g, "")) || [];
    if (!newTitle.trim() || args.length === 0) {
      onToast("Укажи название и аргументы команды.", "error");
      return;
    }
    try {
      await api.addCustomCommand({
        protocol: newProto,
        title: newTitle.trim(),
        description: newDesc.trim(),
        args,
        risk: newRisk,
        brands: ["all", brand.id],
      });
      setNewTitle("");
      setNewDesc("");
      setNewArgs("");
      setShowAdd(false);
      onReloadCommands();
      onToast("Команда сохранена.");
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const handleDeleteCustom = async (id: string, title: string) => {
    const ok = await onConfirm({
      title: "Удалить команду",
      summary: `Удалить пользовательский пресет «${title}»?`,
      confirmLabel: "Удалить",
      severity: "warn",
    });
    if (!ok) return;
    try {
      await api.deleteCustomCommand(id);
      onReloadCommands();
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap sm:flex-nowrap gap-2">
        <select
          value={rawProto}
          onChange={(e) => setRawProto(e.target.value as Protocol)}
          className="rounded-md border border-line bg-bg-subtle px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-zinc-500"
        >
          <option value="adb">adb</option>
          <option value="fastboot">fastboot</option>
          <option value="mtk">mtk</option>
        </select>
        <input
          type="text"
          value={rawArgs}
          onChange={(e) => setRawArgs(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runRaw()}
          placeholder="Своя команда (например: getvar anti или rf preloader_lu0.bin --parttype lu0)"
          className="field font-mono"
        />
        <button onClick={runRaw} disabled={busy || !rawArgs.trim()} className="btn-primary shrink-0">
          Выполнить
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center rounded-md border border-line bg-bg-subtle p-0.5">
            {(["all", "adb", "fastboot", "mtk"] as const).map((p) => (
              <button
                key={p}
                onClick={() => setProtoFilter(p)}
                className={`px-3 py-1 rounded-[5px] text-xs font-medium transition ${
                  protoFilter === p ? "bg-bg-elevated text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {p === "all" ? "Все" : p === "mtk" ? "MTK" : p === "adb" ? "ADB" : "Fastboot"}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-xs text-zinc-500 cursor-pointer select-none hover:text-zinc-300 transition">
            <input
              type="checkbox"
              checked={onlyBrand}
              onChange={(e) => setOnlyBrand(e.target.checked)}
              className="accent-zinc-200"
            />
            Только {brand.short}
          </label>
        </div>

        <button onClick={() => setShowAdd((v) => !v)} className="btn">
          {showAdd ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          {showAdd ? "Закрыть" : "Добавить"}
        </button>
      </div>

      {showAdd && (
        <div className="panel p-4 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <select
              value={newProto}
              onChange={(e) => setNewProto(e.target.value as Protocol)}
              className="field"
            >
              <option value="adb">ADB</option>
              <option value="fastboot">Fastboot</option>
              <option value="mtk">MTK</option>
            </select>
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Название"
              className="field sm:col-span-2"
            />
            <select
              value={newRisk}
              onChange={(e) => setNewRisk(e.target.value as "safe" | "warn" | "danger")}
              className="field"
            >
              <option value="safe">Обычная</option>
              <option value="warn">Осторожно</option>
              <option value="danger">Опасная</option>
            </select>
          </div>
          <input
            type="text"
            value={newArgs}
            onChange={(e) => setNewArgs(e.target.value)}
            placeholder="Аргументы (напр. shell wm density 420)"
            className="field font-mono"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Описание (необязательно)"
              className="field"
            />
            <button onClick={handleAddCustom} className="btn-primary shrink-0">
              Сохранить
            </button>
          </div>
        </div>
      )}

      <div className="relative">
        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск команд…"
          className="field !pl-8"
        />
      </div>

      <div className="panel divide-y divide-line">
        {filtered.map((cmd) => (
          <div key={cmd.id} className="p-4 flex flex-col gap-2.5 hover:bg-bg-elevated/35 transition">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[13px] font-medium text-zinc-100">{cmd.title}</span>
                  <span className="text-[11px] font-mono text-zinc-500">{cmd.protocol}</span>
                  {cmd.risk === "danger" && (
                    <span className="text-[10px] text-red-400/90">опасно</span>
                  )}
                  {cmd.custom && <span className="text-[10px] text-zinc-500">своя</span>}
                </div>
                <p className="text-xs text-zinc-500 leading-relaxed">{cmd.description}</p>
                <div className="font-mono text-[11px] text-zinc-400 break-all">
                  {cmd.protocol} {cmd.args.join(" ")}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {cmd.custom && (
                  <button
                    onClick={() => handleDeleteCustom(cmd.id, cmd.title)}
                    className="btn-subtle !p-1.5 hover:!text-red-300"
                    title="Удалить"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  disabled={busy}
                  onClick={() => runPreset(cmd)}
                  className={cmd.risk === "danger" ? "btn-danger" : "btn"}
                >
                  Запустить
                </button>
              </div>
            </div>

            {cmd.params?.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
                {cmd.params.map((pm) => (
                  <div key={pm.key} className="flex gap-1.5 items-center">
                    <input
                      type="text"
                      value={paramValues[cmd.id]?.[pm.key] || ""}
                      onChange={(e) => setParam(cmd.id, pm.key, e.target.value)}
                      placeholder={`${pm.label}: ${pm.placeholder}`}
                      className="field font-mono"
                    />
                    {pm.kind === "file" && (
                      <button
                        type="button"
                        onClick={async () => {
                          const picked = await window.flashdeck?.pickFile({ title: pm.label });
                          if (picked) setParam(cmd.id, pm.key, picked);
                        }}
                        className="btn shrink-0"
                      >
                        Файл
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
