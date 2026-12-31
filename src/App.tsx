import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  HardDrive,
  LayoutGrid,
  Minus,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { api, initBackend } from "./api";
import { BackupsView } from "./components/BackupsView";
import { CommandPalette } from "./components/CommandPalette";
import { CommandsView } from "./components/CommandsView";
import { ConfirmModal } from "./components/ConfirmModal";
import { DashboardView } from "./components/DashboardView";
import { DiagnosticsView } from "./components/DiagnosticsView";
import { LogConsole } from "./components/LogConsole";
import { PackagesView } from "./components/PackagesView";
import { PartitionsView } from "./components/PartitionsView";
import { SetupModal } from "./components/SetupModal";
import { UdevBanner } from "./components/UdevBanner";
import type {
  AppConfig,
  BrandProfile,
  CommandPreset,
  ConfirmOptions,
  DeviceInfo,
  GptMeta,
  JobInfo,
  LogEntry,
  PartitionEntry,
  Protocol,
  SetupProgressEvent,
  SetupStatus,
  UdevStatus,
} from "./types";

type Tab = "dashboard" | "partitions" | "backups" | "packages" | "commands" | "diagnostics";

const DEFAULT_CONFIG: AppConfig = {
  mtkclient_path: "",
  spft_path: "",
  spft_da_path: "",
  mtk_engine: "mtkclient",
  adb_path: "",
  fastboot_path: "",
  backup_dir: "",
  loader_path: "",
  preloader_path: "",
  auth_path: "",
  cert_path: "",
  mtk_debug: false,
  auto_backup_critical: true,
  auto_reset_after_mtk: false,
  selected_brand: "generic",
};

const DEFAULT_BRAND: BrandProfile = {
  id: "generic",
  name: "Generic",
  short: "Generic",
  accent: "#a1a1aa",
  chip_hint: "MTK, Fastboot, ADB",
  brom_combo: "Выключи телефон, зажми Vol+ и Vol−, подключи USB (для V6 — без кнопок).",
  fastboot_combo: "Выключи телефон, зажми Vol− и Power.",
  critical_partitions: ["nvram", "nvdata", "proinfo", "seccfg"],
  notes: [],
  unlock_hint: "Fastboot или MTK seccfg.",
};

export default function App() {
  const [tab, setTab] = useState<Tab>("dashboard");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [isMax, setIsMax] = useState(false);

  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState("");
  const [wsConnected, setWsConnected] = useState(false);

  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [brands, setBrands] = useState<BrandProfile[]>([DEFAULT_BRAND]);
  const [commands, setCommands] = useState<CommandPreset[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [partitions, setPartitions] = useState<PartitionEntry[]>([]);
  const [gptMeta, setGptMeta] = useState<GptMeta | null>(null);

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [activeJob, setActiveJob] = useState<JobInfo | null>(null);
  const [mtkWaiting, setMtkWaiting] = useState(false);
  const [mtkSessionDirty, setMtkSessionDirty] = useState(false);
  const [jobWarnings, setJobWarnings] = useState<string[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [toast, setToast] = useState<{ msg: string; kind: "info" | "error" } | null>(null);
  const [udevStatus, setUdevStatus] = useState<UdevStatus | null>(null);
  const [udevDismissed, setUdevDismissed] = useState(false);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupProgress, setSetupProgress] = useState<Record<string, SetupProgressEvent>>({});

  // Promise-based confirm modal
  const [confirmOpts, setConfirmOpts] = useState<ConfirmOptions | null>(null);
  const confirmResolver = useRef<((val: boolean) => void) | null>(null);

  const askConfirm = useCallback((opts: ConfirmOptions): Promise<boolean> => {
    setConfirmOpts(opts);
    return new Promise((resolve) => {
      confirmResolver.current = resolve;
    });
  }, []);

  const settleConfirm = useCallback((result: boolean) => {
    setConfirmOpts(null);
    const fn = confirmResolver.current;
    confirmResolver.current = null;
    fn?.(result);
  }, []);

  const logIdRef = useRef(1);
  const toastTimer = useRef<number | null>(null);

  const showToast = (msg: string, kind: "info" | "error" | "success" = "info") => {
    setToast({ msg, kind: kind === "error" ? "error" : "info" });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  };

  const isProgressLine = (text: string) =>
    /^(Progress|Done)\s*\|/.test(text) || /^Progress:\s*\|/.test(text);

  const pushLog = (level: LogEntry["level"], text: string, ts = Date.now() / 1000) => {
    setLogs((prev) => {
      if (isProgressLine(text) && prev.length > 0 && isProgressLine(prev[prev.length - 1].text)) {
        const updated = [...prev];
        updated[updated.length - 1] = { id: updated[updated.length - 1].id, level, text, ts };
        return updated;
      }
      const next = [...prev, { id: logIdRef.current++, level, text, ts }];
      return next.length > 1400 ? next.slice(-1400) : next;
    });
  };

  const reloadCommands = async () => {
    try {
      setCommands(await api.getCommands());
    } catch {
      // ignore
    }
  };

  const refreshDevices = async () => {
    try {
      const res = await api.getDevices();
      setDevices(res.devices);
    } catch (e: unknown) {
      showToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const checkSetup = async (openIfMissing = false) => {
    try {
      const st = await api.getSetupStatus();
      setSetupStatus(st);
      if (openIfMissing && !st.ok) setSetupOpen(true);
    } catch {
      // ignore
    }
  };

  const checkUdev = async (forceShow = false) => {
    try {
      const st = await api.getUdevStatus();
      setUdevStatus(st);
      if (forceShow && st.needs_fix) setUdevDismissed(false);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    window.flashdeck?.isMaximized?.().then(setIsMax).catch(() => {});
    const off = window.flashdeck?.onWindowState?.((st) => setIsMax(st.maximized));
    return () => off?.();
  }, []);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let alive = true;

    (async () => {
      const info = await initBackend();
      if (!info.ready) {
        setBootError(info.error || "Не удалось запустить бэкенд.");
        return;
      }

      try {
        const [cfg, br, cmds, devs, lastGpt] = await Promise.all([
          api.getConfig(),
          api.getBrands(),
          api.getCommands(),
          api.getDevices(),
          api.getLastPartitions().catch(() => ({ exists: false, data: null })),
        ]);
        if (!alive) return;
        setConfig(cfg);
        setBrands(br);
        setCommands(cmds);
        setDevices(devs.devices);
        if (lastGpt.exists && lastGpt.data) {
          setPartitions(lastGpt.data.partitions || []);
          setGptMeta({
            storage_type: lastGpt.data.storage_type,
            sector_size: lastGpt.data.sector_size,
            disk_size: lastGpt.data.disk_size,
            saved_at: lastGpt.data.saved_at,
          });
        }
        setReady(true);
        checkUdev();
        checkSetup(true);
      } catch (e: unknown) {
        setBootError(e instanceof Error ? e.message : String(e));
        return;
      }

      const connectWs = () => {
        if (!alive) return;
        ws = new WebSocket(info.wsUrl);
        ws.onopen = () => setWsConnected(true);
        ws.onclose = () => {
          setWsConnected(false);
          if (alive) window.setTimeout(connectWs, 2000);
        };
        ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            if (msg.type === "devices") {
              setDevices(msg.devices || []);
            } else if (msg.type === "hello") {
              setDevices(msg.devices || []);
              if (msg.status?.running) setActiveJob(msg.status.job);
            } else if (msg.type === "log") {
              pushLog(msg.level || "info", msg.text, msg.ts);
            } else if (msg.type === "progress") {
              setProgress(typeof msg.percent === "number" ? msg.percent : null);
            } else if (msg.type === "setup_progress") {
              const ev = msg as SetupProgressEvent;
              setSetupProgress((prev) => ({ ...prev, [ev.component]: ev }));
              if (!ev.running) {
                checkSetup(false);
                checkUdev(false);
                api.getConfig().then(setConfig).catch(() => {});
              }
            } else if (msg.type === "mtk_waiting") {
              setMtkWaiting(Boolean(msg.waiting));
              if (!msg.waiting) setMtkSessionDirty(true);
            } else if (msg.type === "job_start") {
              setActiveJob({
                id: msg.job_id,
                title: msg.title,
                command: msg.command,
                started_at: msg.ts,
              });
              setProgress(null);
              const t = String(msg.title || "").toLowerCase();
              if (t.includes("mtk") && !t.includes("reset")) {
                setMtkWaiting(true);
              }
            } else if (msg.type === "job_end") {
              setActiveJob(null);
              setMtkWaiting(false);
              setProgress(msg.ok ? 100 : null);
              const warns: string[] = Array.isArray(msg.warnings) ? msg.warnings : [];
              if (warns.length > 0) {
                setJobWarnings(warns);
                warns.forEach((w) => pushLog("warn", `Внимание: ${w}`));
              }
              if (String(msg.title || "").toLowerCase().includes("reset") && msg.raw_ok) {
                setMtkSessionDirty(false);
              }
              pushLog(
                msg.ok ? "success" : msg.cancelled ? "warn" : "error",
                `Завершено: ${msg.title} — ${
                  msg.cancelled
                    ? "остановлено"
                    : msg.soft_error
                    ? "с предупреждениями"
                    : msg.ok
                    ? "готово"
                    : `код ${msg.code}`
                } (${msg.duration}s)`
              );
              if (msg.soft_error) {
                showToast(`«${msg.title}» завершилось с предупреждениями — проверь детали сверху.`, "error");
              }
            } else if (msg.type === "partitions" && Array.isArray(msg.partitions)) {
              setPartitions(msg.partitions);
              if (msg.storage_type) {
                setGptMeta({
                  storage_type: msg.storage_type,
                  sector_size: msg.sector_size || 0,
                  disk_size: msg.disk_size || 0,
                  saved_at: Date.now() / 1000,
                });
              }
            }
          } catch {
            // ignore
          }
        };
      };
      connectWs();
    })();

    return () => {
      alive = false;
      ws?.close();
    };
  }, []);

  const currentBrand = useMemo(
    () => brands.find((b) => b.id === config.selected_brand) || brands[0] || DEFAULT_BRAND,
    [brands, config.selected_brand]
  );

  const activeDevice = useMemo(() => {
    if (!devices.length) return null;
    return devices.find((d) => d.id === selectedDeviceId) || devices[0];
  }, [devices, selectedDeviceId]);

  const devicesSig = devices.map((d) => d.id).join("|");
  useEffect(() => {
    if (ready) checkUdev();
  }, [ready, devicesSig]);

  const handleConfigChange = async (updates: Partial<AppConfig>) => {
    setConfig((prev) => ({ ...prev, ...updates }));
    try {
      const saved = await api.saveConfig(updates);
      setConfig(saved);
    } catch {
      // ignore
    }
  };

  const handlePaletteCommand = async (cmd: CommandPreset) => {
    if (cmd.params?.length) {
      setTab("commands");
      showToast(`Укажи параметры для «${cmd.title}» во вкладке Команды.`);
      return;
    }
    if (cmd.risk === "danger" || cmd.risk === "warn") {
      const ok = await askConfirm({
        title: cmd.title,
        summary: cmd.description,
        detail: `${cmd.protocol} ${cmd.args.join(" ")}`,
        confirmLabel: "Запустить",
        severity: cmd.risk === "danger" ? "danger" : "warn",
      });
      if (!ok) return;
    }
    api
      .runCommand({
        command_id: cmd.id,
        serial: activeDevice?.protocol === cmd.protocol ? activeDevice.serial : undefined,
      })
      .catch((e) => showToast(String(e), "error"));
  };

  const handlePaletteAction = (action: string, proto: Protocol) => {
    api
      .quickAction({
        action,
        protocol: proto,
        brand_id: currentBrand.id,
        serial: activeDevice?.protocol === proto ? activeDevice.serial : undefined,
        auto_backup: config.auto_backup_critical,
        auto_reset: config.auto_reset_after_mtk,
      })
      .catch((e) => showToast(String(e), "error"));
  };

  if (bootError) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-bg">
        <div className="panel max-w-md w-full p-6 space-y-3">
          <h1 className="text-sm font-medium text-zinc-100">Не удалось запустить FlashDeck</h1>
          <p className="text-xs font-mono text-zinc-400 whitespace-pre-wrap break-words panel-inner p-3">
            {bootError}
          </p>
          <p className="text-xs text-zinc-500">
            Проверь зависимости Python в <span className="font-mono text-zinc-300">backend/.venv</span>.
          </p>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="h-full flex items-center justify-center bg-bg text-xs text-zinc-500">
        Запуск…
      </div>
    );
  }

  const navItems: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: "dashboard", label: "Операции", icon: <LayoutGrid className="w-4 h-4" /> },
    { id: "partitions", label: "Разделы", icon: <HardDrive className="w-4 h-4" /> },
    { id: "backups", label: "Бэкапы", icon: <Archive className="w-4 h-4" /> },
    { id: "packages", label: "Пакеты", icon: <Package className="w-4 h-4" /> },
    { id: "commands", label: "Команды", icon: <Terminal className="w-4 h-4" /> },
    { id: "diagnostics", label: "Настройки", icon: <Settings className="w-4 h-4" /> },
  ];

  const isElectron = Boolean(window.flashdeck?.windowControl);

  return (
    <div className="h-full flex flex-col bg-bg text-zinc-200 overflow-hidden">
      {/* Top bar */}
      <header className="h-11 shrink-0 border-b border-line bg-bg-subtle flex items-center justify-between gap-3 pl-4 drag-region select-none">
        <div className="flex items-center gap-4 no-drag">
          <span className="text-[13px] font-semibold tracking-tight text-zinc-100">FlashDeck</span>

          <select
            value={currentBrand.id}
            onChange={(e) => handleConfigChange({ selected_brand: e.target.value })}
            className="rounded-md border border-line bg-bg px-2.5 py-1 text-xs text-zinc-200 outline-none hover:border-line-strong transition"
            title="Профиль бренда"
          >
            {brands.map((b) => (
              <option key={b.id} value={b.id} className="bg-bg-subtle">
                {b.short}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center h-full no-drag">
          <div className="flex items-center gap-2 pr-3">
            {devices.length > 0 ? (
              <select
                value={activeDevice?.id || ""}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="rounded-md border border-line bg-bg px-2.5 py-1 text-xs text-zinc-200 outline-none max-w-[210px] hover:border-line-strong transition"
              >
                {devices.map((d) => (
                  <option key={d.id} value={d.id} className="bg-bg-subtle">
                    {d.label} ({d.protocol})
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-zinc-500 px-2">Нет устройств</span>
            )}

            <button
              onClick={() => setPaletteOpen(true)}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-md border border-line bg-bg px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200 hover:border-line-strong transition"
              title="Поиск команд (Ctrl+K)"
            >
              <Search className="w-3 h-3" />
              <span className="font-mono text-[10px] text-zinc-500">Ctrl K</span>
            </button>

            <button
              onClick={refreshDevices}
              className="rounded-md p-1.5 text-zinc-500 hover:bg-bg-elevated hover:text-zinc-200 transition"
              title="Обновить список устройств"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>

            <span
              className={`w-1.5 h-1.5 rounded-full ml-1 ${
                wsConnected ? "bg-zinc-400" : "bg-red-500/80"
              }`}
              title={wsConnected ? "Бэкенд подключён" : "Нет связи с бэкендом"}
            />
          </div>

          {isElectron && (
            <div className="flex items-center h-full border-l border-line">
              <button
                onClick={() => window.flashdeck?.windowControl("minimize")}
                className="h-full w-10 flex items-center justify-center text-zinc-500 hover:bg-bg-elevated hover:text-zinc-200 transition"
                title="Свернуть"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => window.flashdeck?.windowControl("maximize")}
                className="h-full w-10 flex items-center justify-center text-zinc-500 hover:bg-bg-elevated hover:text-zinc-200 transition"
                title={isMax ? "Восстановить" : "Развернуть"}
              >
                <Square className="w-3 h-3" />
              </button>
              <button
                onClick={() => window.flashdeck?.windowControl("close")}
                className="h-full w-10 flex items-center justify-center text-zinc-500 hover:bg-zinc-800 hover:text-white transition"
                title="Закрыть"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 flex min-h-0">
        <aside
          className={`shrink-0 border-r border-line bg-bg-subtle flex flex-col justify-between transition-all duration-150 ${
            sidebarOpen ? "w-48 p-2.5" : "w-12 p-1.5"
          }`}
        >
          <nav className="space-y-0.5">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  title={!sidebarOpen ? item.label : undefined}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[12.5px] transition ${
                    active
                      ? "bg-bg-elevated text-zinc-100 font-medium"
                      : "text-zinc-500 hover:text-zinc-200 hover:bg-bg-elevated/50"
                  }`}
                >
                  <span className="shrink-0">{item.icon}</span>
                  {sidebarOpen && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </nav>

          <button
            onClick={() => setSidebarOpen((v) => !v)}
            className="w-full flex items-center justify-center gap-2 py-1.5 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-bg-elevated/60 transition text-xs"
            title={sidebarOpen ? "Свернуть меню" : "Развернуть меню"}
          >
            {sidebarOpen ? (
              <>
                <PanelLeftClose className="w-3.5 h-3.5" />
                <span className="text-[11px]">Свернуть</span>
              </>
            ) : (
              <PanelLeftOpen className="w-3.5 h-3.5" />
            )}
          </button>
        </aside>

        {/* Main content */}
        <main className="flex-1 overflow-y-auto p-6 min-w-0 bg-bg">
          <div className="max-w-5xl mx-auto">
            {!udevDismissed && (
              <UdevBanner
                status={udevStatus}
                onRecheck={() => checkUdev(true)}
                onDismiss={() => setUdevDismissed(true)}
                onToast={showToast}
              />
            )}

            {mtkWaiting && activeJob && (
              <div className="panel mb-5 px-4 py-3 border-line-strong flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-medium text-zinc-100">
                    Подключи выключенный телефон к USB, зажав кнопку громкости
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    {currentBrand.brom_combo} · Выполняется: {activeJob.title}
                  </div>
                </div>
                <button
                  onClick={() => api.cancelJob().catch((e) => showToast(String(e), "error"))}
                  className="btn-danger !py-1 !px-2.5 text-[11px] shrink-0"
                >
                  Отмена
                </button>
              </div>
            )}

            {jobWarnings.length > 0 && (
              <div className="panel mb-5 px-4 py-3 border-red-900/70 flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-medium text-zinc-100">Предупреждения последней операции</div>
                  <ul className="space-y-0.5 text-[11px] text-zinc-400">
                    {jobWarnings.map((w, i) => (
                      <li key={i}>— {w}</li>
                    ))}
                  </ul>
                </div>
                <button
                  onClick={() => setJobWarnings([])}
                  className="btn-subtle !p-1 shrink-0"
                  title="Закрыть"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {mtkSessionDirty && !activeJob && !config.auto_reset_after_mtk && (
              <div className="panel mb-5 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-zinc-400">
                  Телефон может оставаться в DA-режиме — перед отключением кабеля лучше перезагрузить его в систему.
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => handlePaletteAction("reboot_system", "mtk")}
                    className="btn !py-1 !px-2.5 text-[11px]"
                  >
                    В систему
                  </button>
                  <button
                    onClick={() => setMtkSessionDirty(false)}
                    className="btn-subtle !p-1"
                    title="Скрыть"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {tab === "dashboard" && (
              <DashboardView
                brand={currentBrand}
                device={activeDevice}
                config={config}
                gptMeta={gptMeta}
                busy={Boolean(activeJob)}
                onConfigChange={handleConfigChange}
                onConfirm={askConfirm}
                onToast={showToast}
              />
            )}
            {tab === "partitions" && (
              <PartitionsView
                brand={currentBrand}
                device={activeDevice}
                busy={Boolean(activeJob)}
                autoReset={config.auto_reset_after_mtk}
                mtkEngine={config.mtk_engine || "mtkclient"}
                onMtkEngineChange={(engine) => handleConfigChange({ mtk_engine: engine })}
                partitions={partitions}
                gptMeta={gptMeta}
                setPartitions={setPartitions}
                setGptMeta={setGptMeta}
                onConfirm={askConfirm}
                onToast={showToast}
              />
            )}
            {tab === "backups" && (
              <BackupsView
                brand={currentBrand}
                busy={Boolean(activeJob)}
                onConfirm={askConfirm}
                onToast={showToast}
              />
            )}
            {tab === "packages" && (
              <PackagesView
                device={activeDevice}
                busy={Boolean(activeJob)}
                onConfirm={askConfirm}
                onToast={showToast}
              />
            )}
            {tab === "commands" && (
              <CommandsView
                brand={currentBrand}
                device={activeDevice}
                commands={commands}
                busy={Boolean(activeJob)}
                onReloadCommands={reloadCommands}
                onConfirm={askConfirm}
                onToast={showToast}
              />
            )}
            {tab === "diagnostics" && (
              <DiagnosticsView
                config={config}
                onConfigSaved={(cfg) => setConfig(cfg)}
                onOpenSetup={() => {
                  checkSetup(false);
                  setSetupOpen(true);
                }}
                onToast={showToast}
              />
            )}
          </div>
        </main>
      </div>

      <LogConsole
        logs={logs}
        activeJob={activeJob}
        progress={progress}
        onClear={() => setLogs([])}
        onCancel={() => api.cancelJob().catch((e) => showToast(String(e), "error"))}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        brands={brands}
        commands={commands}
        onSwitchTab={setTab}
        onSelectBrand={(id) => handleConfigChange({ selected_brand: id })}
        onRunCommand={handlePaletteCommand}
        onQuickAction={handlePaletteAction}
      />

      <ConfirmModal
        options={confirmOpts}
        onConfirm={() => settleConfirm(true)}
        onCancel={() => settleConfirm(false)}
      />

      <SetupModal
        open={setupOpen}
        status={setupStatus}
        progressMap={setupProgress}
        onRecheck={() => checkSetup(false)}
        onClose={() => setSetupOpen(false)}
        onToast={showToast}
      />

      {toast && (
        <div
          className={`fixed top-14 right-4 z-50 rounded-md border px-3.5 py-2 text-xs shadow-lg ${
            toast.kind === "error"
              ? "border-red-900/70 bg-bg-elevated text-red-200"
              : "border-line-strong bg-bg-elevated text-zinc-200"
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
