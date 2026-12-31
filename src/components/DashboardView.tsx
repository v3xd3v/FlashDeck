import React, { useEffect, useState } from "react";
import { RefreshCw, Smartphone } from "lucide-react";
import { api } from "../api";
import type { AppConfig, BrandProfile, ConfirmOptions, DeviceInfo, GptMeta, Protocol } from "../types";

interface DashboardViewProps {
  brand: BrandProfile;
  device: DeviceInfo | null;
  config: AppConfig;
  gptMeta: GptMeta | null;
  busy: boolean;
  onConfigChange: (updates: Partial<AppConfig>) => void;
  onConfirm: (opts: ConfirmOptions) => Promise<boolean>;
  onToast: (msg: string, kind?: "info" | "error" | "success") => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  brand,
  device,
  config,
  gptMeta,
  busy,
  onConfigChange,
  onConfirm,
  onToast,
}) => {
  const [targetProto, setTargetProto] = useState<Protocol>("mtk");
  const [devProps, setDevProps] = useState<Record<string, string>>({});
  const [loadingProps, setLoadingProps] = useState(false);

  // Root helper state
  const [rootPart, setRootPart] = useState<"init_boot" | "boot">("init_boot");
  const [rootSlot, setRootSlot] = useState<"_a" | "_b" | "">("_a");

  useEffect(() => {
    if (device) setTargetProto(device.protocol);
  }, [device?.id]);

  const fetchDeviceProps = async () => {
    if (!device || device.protocol === "mtk") {
      setDevProps({});
      return;
    }
    setLoadingProps(true);
    try {
      const res = await api.getDeviceInfo(device.protocol, device.serial);
      setDevProps(res.info || {});
      const slot = res.info?.slot_suffix || res.info?.["current-slot"];
      if (slot === "_a" || slot === "a") setRootSlot("_a");
      else if (slot === "_b" || slot === "b") setRootSlot("_b");
    } catch (e) {
      onToast(String(e), "error");
    } finally {
      setLoadingProps(false);
    }
  };

  useEffect(() => {
    if (device && (device.protocol === "adb" || device.protocol === "fastboot")) {
      fetchDeviceProps();
    } else {
      setDevProps({});
    }
  }, [device?.id]);

  const runAction = async (
    action: string,
    proto: Protocol,
    confirmOpts?: ConfirmOptions,
    extra?: { preloader_mode?: "auto" | "lu0" | "lu1" | "boot1" | "legacy" }
  ) => {
    if (confirmOpts) {
      const ok = await onConfirm(confirmOpts);
      if (!ok) return;
    }
    try {
      const res = await api.quickAction({
        action,
        protocol: proto,
        brand_id: brand.id,
        device_name: device?.protocol !== "mtk" ? device?.label : undefined,
        serial: device?.protocol === proto ? device.serial : undefined,
        auto_backup: config.auto_backup_critical,
        auto_reset: config.auto_reset_after_mtk,
        ...extra,
      });
      if (res.backup_dir) {
        onToast(`Запущено. Бэкап: ${res.backup_dir}`);
      }
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const blLabel =
    devProps["unlocked"] === "yes" || devProps["bootloader_locked"] === "0"
      ? "разблокирован"
      : devProps["unlocked"] === "no" || devProps["bootloader_locked"] === "1"
      ? "заблокирован"
      : null;

  const fullRootPart = `${rootPart}${rootSlot}`;

  const handleDumpRootStock = async () => {
    const ok = await onConfirm({
      title: `Сдампить стоковый ${fullRootPart}`,
      summary: `Считает текущий раздел ${fullRootPart} через MTK в папку бэкапов.`,
      effects: [
        "Выполняется только чтение — система не изменяется.",
        `После дампа пропатчи ${fullRootPart}.img в Magisk/KernelSU и прошей кнопкой справа.`,
      ],
      confirmLabel: "Сдампить",
      severity: "info",
    });
    if (!ok) return;
    try {
      const res = await api.partitionOp({
        protocol: "mtk",
        op: "read",
        partitions: [fullRootPart],
        brand_id: brand.id,
        device_name: device?.protocol !== "mtk" ? device?.label : undefined,
        auto_reset: config.auto_reset_after_mtk,
      });
      onToast(`Чтение ${fullRootPart}: ${res.output_dir}`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const handleFlashRootPatched = async () => {
    const proto: "mtk" | "fastboot" = targetProto === "fastboot" ? "fastboot" : "mtk";
    const file = window.flashdeck?.pickFile
      ? await window.flashdeck.pickFile({
          title: `Выбрать пропатченный образ для ${fullRootPart}`,
          filters: [{ name: "Images", extensions: ["img", "bin"] }],
        })
      : window.prompt(`Путь к пропатченному файлу для ${fullRootPart}:`);
    if (!file) return;

    const ok = await onConfirm({
      title: `Прошить пропатченный ${fullRootPart}`,
      summary: `Образ будет записан в раздел ${fullRootPart} через ${proto.toUpperCase()}.`,
      effects: [
        "Убедись, что образ собран именно из стока текущей прошивки и версии Android.",
        "Если загрузчик заблокирован или AVB активен — возможен bootloop.",
        "Не отключай USB-кабель во время записи.",
      ],
      detail: `${file}\n→ ${fullRootPart} (${proto})`,
      confirmLabel: "Прошить",
      severity: "danger",
    });
    if (!ok) return;
    try {
      await api.partitionOp({
        protocol: proto,
        op: "write",
        partitions: [fullRootPart],
        file_path: file,
        serial: device?.protocol === proto ? device.serial : undefined,
        brand_id: brand.id,
        auto_reset: config.auto_reset_after_mtk,
      });
      onToast(`Запись ${fullRootPart} запущена`);
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const preloaderLabel =
    gptMeta?.storage_type === "ufs"
      ? "Дамп preloader (UFS lu0)"
      : gptMeta?.storage_type === "emmc"
      ? "Дамп preloader (eMMC boot1)"
      : "Дамп preloader";

  return (
    <div className="space-y-6">
      {/* Device summary */}
      <section className="panel p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-md border border-line bg-bg flex items-center justify-center shrink-0 text-zinc-400">
              <Smartphone className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-[15px] font-semibold text-zinc-100 truncate">
                {device ? device.label : "Устройство не подключено"}
              </h1>
              <p className="text-xs text-zinc-500 mt-0.5 truncate">
                {device
                  ? `${device.protocol.toUpperCase()} · ${device.mode} · ${device.serial}${
                      blLabel ? ` · загрузчик ${blLabel}` : ""
                    }`
                  : `Профиль: ${brand.name}${
                      gptMeta && gptMeta.storage_type !== "unknown"
                        ? ` · последняя GPT: ${gptMeta.storage_type.toUpperCase()}`
                        : ""
                    }`}
              </p>
            </div>
          </div>

          {device && device.protocol !== "mtk" && (
            <button onClick={fetchDeviceProps} disabled={loadingProps} className="btn shrink-0">
              <RefreshCw className={`w-3.5 h-3.5 ${loadingProps ? "animate-spin" : ""}`} />
              Обновить
            </button>
          )}
        </div>

        {Object.keys(devProps).length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3 pt-4 border-t border-line">
            {[
              ["Модель", devProps.model || devProps.product],
              [
                "Android",
                devProps.android_version
                  ? `${devProps.android_version} (API ${devProps.sdk})`
                  : devProps["version-os"],
              ],
              ["Платформа", devProps.platform || devProps.hardware || devProps["hw-revision"]],
              ["Слот", devProps.slot_suffix || devProps["current-slot"]],
              ["Патч безопасности", devProps.security_patch],
              ["Verified Boot", devProps.verified_boot || devProps["secure"]],
              ["Anti-Rollback", devProps.anti],
              ["Сборка", devProps.build_id || devProps["version-baseband"]],
            ].map(([k, v]) => (
              <div key={k}>
                <div className="label-muted">{k}</div>
                <div className="text-xs font-mono text-zinc-200 mt-0.5 truncate tabular-nums">
                  {v || "—"}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-line text-xs">
            <div>
              <div className="label-muted mb-1">Вход в MTK BROM / Preloader</div>
              <p className="text-zinc-400 leading-relaxed">{brand.brom_combo}</p>
            </div>
            <div>
              <div className="label-muted mb-1">Вход в Fastboot / Download</div>
              <p className="text-zinc-400 leading-relaxed">{brand.fastboot_combo}</p>
            </div>
          </div>
        )}
      </section>

      {/* Protocol & safety toggles */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center rounded-md border border-line bg-bg-subtle p-0.5">
          {(["mtk", "fastboot", "adb"] as Protocol[]).map((p) => {
            const active = targetProto === p;
            return (
              <button
                key={p}
                onClick={() => setTargetProto(p)}
                className={`px-3 py-1 rounded-[5px] text-xs font-medium transition ${
                  active ? "bg-bg-elevated text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {p === "mtk" ? "MTK" : p === "fastboot" ? "Fastboot" : "ADB"}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-400">
          <label className="flex items-center gap-2 cursor-pointer select-none hover:text-zinc-200 transition">
            <input
              type="checkbox"
              checked={config.auto_backup_critical}
              onChange={(e) => onConfigChange({ auto_backup_critical: e.target.checked })}
              className="accent-zinc-200"
            />
            <span>Авто-бэкап критичных перед Unlock/Lock</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer select-none hover:text-zinc-200 transition">
            <input
              type="checkbox"
              checked={config.auto_reset_after_mtk}
              onChange={(e) => onConfigChange({ auto_reset_after_mtk: e.target.checked })}
              className="accent-zinc-200"
            />
            <span>Перезагружать после MTK-операций</span>
          </label>
        </div>
      </div>

      {/* Action columns */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <section className="panel p-4 flex flex-col gap-3">
          <div>
            <h2 className="text-xs font-semibold text-zinc-200">Загрузчик</h2>
            <p className="text-[11px] text-zinc-500 mt-1 leading-relaxed">{brand.unlock_hint}</p>
          </div>
          <div className="space-y-1.5 mt-auto">
            <button
              disabled={busy}
              onClick={() =>
                runAction("unlock_bl", targetProto === "adb" ? "fastboot" : targetProto, {
                  title: "Разблокировка загрузчика",
                  summary:
                    targetProto === "mtk"
                      ? `Выполнить da seccfg unlock для ${brand.short}.`
                      : "Выполнить fastboot flashing unlock.",
                  effects: [
                    "Будет изменён статус загрузчика на UNLOCKED.",
                    "Пользовательские данные могут быть полностью стёрты (factory reset).",
                    targetProto === "mtk" && config.auto_backup_critical
                      ? "Перед операцией выполнится авто-бэкап критичных разделов."
                      : "Авто-бэкап не выполняется.",
                    "Не дёргай USB-кабель до завершения.",
                  ],
                  confirmLabel: "Разблокировать",
                  severity: "danger",
                })
              }
              className="btn w-full justify-start"
            >
              Разблокировать ({targetProto === "mtk" ? "seccfg" : "flashing unlock"})
            </button>

            {targetProto !== "mtk" && (
              <button
                disabled={busy}
                onClick={() =>
                  runAction("unlock_bl_oem", "fastboot", {
                    title: "OEM Unlock (fastboot)",
                    summary: "Стандартная команда fastboot oem unlock.",
                    effects: [
                      "Может стереть все пользовательские данные.",
                      "На современных прошивках команда может быть отключена вендором.",
                    ],
                    confirmLabel: "Выполнить",
                    severity: "danger",
                  })
                }
                className="btn w-full justify-start"
              >
                OEM unlock
              </button>
            )}

            <button
              disabled={busy}
              onClick={() =>
                runAction("lock_bl", targetProto === "adb" ? "fastboot" : targetProto, {
                  title: "Блокировка загрузчика",
                  summary:
                    targetProto === "mtk"
                      ? "Выполнить da seccfg lock."
                      : "Выполнить fastboot flashing lock.",
                  effects: [
                    "Опасно: блокировать загрузчик можно ТОЛЬКО на 100% стоковой прошивке.",
                    "Если стоит root, пропатченный boot/vbmeta или кастом — телефон не загрузится.",
                    "При блокировке возможен автоматический сброс данных.",
                  ],
                  confirmLabel: "Заблокировать",
                  severity: "danger",
                })
              }
              className="btn-danger w-full justify-start"
            >
              Заблокировать ({targetProto === "mtk" ? "seccfg" : "flashing lock"})
            </button>
          </div>
        </section>

        <section className="panel p-4 flex flex-col gap-3">
          <div>
            <h2 className="text-xs font-semibold text-zinc-200">Бэкап и сервис</h2>
            <p className="text-[11px] text-zinc-500 mt-1 leading-relaxed">
              Операции через mtkclient и очистка данных.
            </p>
          </div>
          <div className="space-y-1.5 mt-auto">
            <button
              disabled={busy}
              onClick={() =>
                runAction("backup_critical", "mtk", {
                  title: `Бэкап критичных разделов (${brand.short})`,
                  summary: "Сохранит важные системные и калибровочные разделы в новую папку.",
                  effects: [
                    "Выполняется только чтение — ничего не перезаписывается.",
                    `Разделы: ${brand.critical_partitions.join(", ")}.`,
                    "После нажатия подключи выключенный телефон (для V6 — без кнопок).",
                  ],
                  confirmLabel: "Начать бэкап",
                  severity: "info",
                })
              }
              className="btn-primary w-full justify-start"
            >
              Бэкап критичных ({brand.short})
            </button>
            <button
              disabled={busy}
              onClick={() => runAction("mtk_target_config", "mtk")}
              className="btn w-full justify-start"
            >
              Target config (SBC / DAA / SLA)
            </button>
            <button
              disabled={busy}
              onClick={() =>
                runAction("mtk_dump_preloader", "mtk", {
                  title: preloaderLabel,
                  summary:
                    gptMeta?.storage_type === "ufs"
                      ? "Обнаружен UFS — будет считан загрузочный раздел lu0 (rf --parttype lu0)."
                      : gptMeta?.storage_type === "emmc"
                      ? "Обнаружен eMMC — будет считан загрузочный раздел boot1 (rf --parttype boot1)."
                      : "Будет выполнена команда mtkclient dumppreloader.",
                  effects: [
                    "Выполняется только чтение — полностью безопасно.",
                    "Если телефон остался в DA-режиме с прошлого раза — сначала перезагрузи его («В систему»).",
                  ],
                  confirmLabel: "Сдампить",
                  severity: "info",
                })
              }
              className="btn w-full justify-start"
            >
              {preloaderLabel}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                runAction("disable_vbmeta", "mtk", {
                  title: "Отключение vbmeta (AVB)",
                  summary: "Выполнить mtk da vbmeta 3 (disable verity + verification).",
                  effects: [
                    "Изменит флаги проверки целостности в разделе vbmeta.",
                    "Нужно для загрузки пропатченного boot/init_boot или GSI.",
                    "На заблокированном загрузчике телефон может перестать загружаться.",
                  ],
                  confirmLabel: "Отключить",
                  severity: "danger",
                })
              }
              className="btn w-full justify-start"
            >
              Отключить vbmeta (AVB)
            </button>
            <button
              disabled={busy}
              onClick={() =>
                runAction(
                  targetProto === "mtk" ? "wipe_userdata_mtk" : "wipe_userdata_fb",
                  targetProto === "mtk" ? "mtk" : "fastboot",
                  {
                    title: "Сброс пользовательских данных",
                    summary:
                      targetProto === "mtk"
                        ? "Выполнить очистку разделов metadata и userdata."
                        : "Выполнить fastboot -w.",
                    effects: [
                      "Все приложения, фото, настройки и аккаунты на телефоне будут безвозвратно удалены.",
                      "Обычно делается после разблокировки загрузчика.",
                    ],
                    confirmLabel: "Стереть данные",
                    severity: "danger",
                  }
                )
              }
              className="btn-danger w-full justify-start"
            >
              Стереть userdata
            </button>
          </div>
        </section>

        <section className="panel p-4 flex flex-col gap-3">
          <div>
            <h2 className="text-xs font-semibold text-zinc-200">Перезагрузка</h2>
            <p className="text-[11px] text-zinc-500 mt-1 leading-relaxed">
              Перевод устройства в нужный режим.
            </p>
          </div>
          <div className="space-y-1.5 mt-auto">
            <button
              disabled={busy}
              onClick={() => runAction("reboot_system", targetProto)}
              className="btn w-full justify-start"
            >
              В систему
            </button>
            <button
              disabled={busy}
              onClick={() =>
                runAction("reboot_bootloader", targetProto === "mtk" ? "adb" : targetProto)
              }
              className="btn w-full justify-start"
            >
              В bootloader / fastboot
            </button>
            <button
              disabled={busy}
              onClick={() =>
                runAction("reboot_fastbootd", targetProto === "mtk" ? "adb" : targetProto)
              }
              className="btn w-full justify-start"
            >
              В fastbootd
            </button>
            <button
              disabled={busy}
              onClick={() => runAction("reboot_recovery", "adb")}
              className="btn w-full justify-start"
            >
              В recovery (ADB)
            </button>
            <button
              disabled={busy}
              onClick={() => runAction("reboot_edl", "adb")}
              className="btn w-full justify-start"
            >
              В EDL / preloader (ADB)
            </button>
          </div>
        </section>
      </div>

      {/* Root helper */}
      <section className="panel p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xs font-semibold text-zinc-200">Поставить root (Magisk / KernelSU)</h2>
          <p className="text-[11px] text-zinc-500 mt-0.5">
            Сдампи стоковый образ, пропатчи его на телефоне и прошей обратно в активный слот.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={rootPart}
            onChange={(e) => setRootPart(e.target.value as "init_boot" | "boot")}
            className="rounded-md border border-line bg-bg px-2.5 py-1.5 text-xs font-mono text-zinc-200 outline-none"
          >
            <option value="init_boot">init_boot</option>
            <option value="boot">boot</option>
          </select>
          <select
            value={rootSlot}
            onChange={(e) => setRootSlot(e.target.value as "_a" | "_b" | "")}
            className="rounded-md border border-line bg-bg px-2.5 py-1.5 text-xs font-mono text-zinc-200 outline-none"
          >
            <option value="_a">_a</option>
            <option value="_b">_b</option>
            <option value="">без слота</option>
          </select>
          <button disabled={busy} onClick={handleDumpRootStock} className="btn">
            1. Сдампить сток
          </button>
          <button disabled={busy} onClick={handleFlashRootPatched} className="btn-primary">
            2. Прошить патч
          </button>
        </div>
      </section>

      {/* Quiet brand notes */}
      {brand.notes.length > 0 && (
        <section className="panel p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-zinc-300">Заметки для {brand.short}</h3>
            <span className="text-[11px] font-mono text-zinc-500 truncate">
              {brand.critical_partitions.join(", ")}
            </span>
          </div>
          <ul className="space-y-1 text-xs text-zinc-500 leading-relaxed">
            {brand.notes.map((n, i) => (
              <li key={i}>— {n}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};
