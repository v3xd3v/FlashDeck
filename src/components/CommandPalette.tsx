import React, { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { BrandProfile, CommandPreset, Protocol } from "../types";

interface PaletteItem {
  id: string;
  title: string;
  subtitle: string;
  meta?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  brands: BrandProfile[];
  commands: CommandPreset[];
  onSwitchTab: (tab: "dashboard" | "partitions" | "backups" | "packages" | "commands" | "diagnostics") => void;
  onSelectBrand: (id: string) => void;
  onRunCommand: (cmd: CommandPreset) => void;
  onQuickAction: (action: string, proto: Protocol) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  brands,
  commands,
  onSwitchTab,
  onSelectBrand,
  onRunCommand,
  onQuickAction,
}) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      { id: "nav-dash", title: "Операции", subtitle: "Загрузчик, бэкап, root, перезагрузка", onSelect: () => onSwitchTab("dashboard") },
      { id: "nav-part", title: "Разделы", subtitle: "GPT и scatter", onSelect: () => onSwitchTab("partitions") },
      { id: "nav-bkp", title: "Бэкапы", subtitle: "Проверка 0 байт, SHA256, сверка с GPT", onSelect: () => onSwitchTab("backups") },
      { id: "nav-pkg", title: "Пакеты", subtitle: "Менеджер приложений ADB", onSelect: () => onSwitchTab("packages") },
      { id: "nav-cmd", title: "Команды", subtitle: "Список ADB / Fastboot / MTK", onSelect: () => onSwitchTab("commands") },
      { id: "nav-diag", title: "Настройки", subtitle: "Драйверы и пути", onSelect: () => onSwitchTab("diagnostics") },
      {
        id: "qa-backup",
        title: "Бэкап критичных разделов",
        subtitle: "MTK",
        meta: "действие",
        onSelect: () => onQuickAction("backup_critical", "mtk"),
      },
      {
        id: "qa-targetcfg",
        title: "Target config (SBC / DAA / SLA)",
        subtitle: "MTK",
        meta: "действие",
        onSelect: () => onQuickAction("mtk_target_config", "mtk"),
      },
      ...brands.map<PaletteItem>((b) => ({
        id: `brand-${b.id}`,
        title: `Бренд: ${b.name}`,
        subtitle: b.chip_hint,
        meta: "бренд",
        onSelect: () => onSelectBrand(b.id),
      })),
      ...commands.map<PaletteItem>((c) => ({
        id: `cmd-${c.id}`,
        title: c.title,
        subtitle: `${c.protocol} ${c.args.join(" ")}`,
        meta: c.protocol,
        onSelect: () => onRunCommand(c),
      })),
    ];

    const q = query.trim().toLowerCase();
    if (!q) return base.slice(0, 18);
    return base
      .filter((i) => `${i.title} ${i.subtitle} ${i.meta || ""}`.toLowerCase().includes(q))
      .slice(0, 24);
  }, [query, brands, commands, onSwitchTab, onSelectBrand, onRunCommand, onQuickAction]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter" && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx].onSelect();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] bg-black/60 px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="panel w-full max-w-xl shadow-2xl overflow-hidden border-line-strong">
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-line bg-bg">
          <Search className="w-4 h-4 text-zinc-500 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKey}
            placeholder="Поиск…"
            className="w-full bg-transparent text-sm text-zinc-100 placeholder-zinc-600 outline-none"
          />
          <span className="font-mono text-[10px] text-zinc-600">Esc</span>
        </div>

        <div className="max-h-[46vh] overflow-y-auto py-1">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">Ничего не найдено.</div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  item.onSelect();
                  onClose();
                }}
                className={`w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left transition ${
                  idx === activeIdx ? "bg-bg-elevated text-white" : "text-zinc-300 hover:bg-bg-elevated/50"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium truncate">{item.title}</div>
                  <div className="text-[11px] font-mono text-zinc-500 truncate">{item.subtitle}</div>
                </div>
                {item.meta && (
                  <span className="text-[11px] text-zinc-500 shrink-0">{item.meta}</span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
