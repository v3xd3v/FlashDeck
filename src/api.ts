import type {
  AdbPackage,
  AppConfig,
  BackendInfo,
  BackupsSummary,
  BrandProfile,
  CommandPreset,
  DeviceInfo,
  DiagnosticCheck,
  GptMeta,
  PartitionEntry,
  SetupStatus,
  UdevStatus,
} from "./types";

let backend: BackendInfo = {
  baseUrl: "",
  wsUrl: "",
  token: "",
  ready: false,
};

export async function initBackend(): Promise<BackendInfo> {
  if (window.flashdeck?.getBackendInfo) {
    backend = await window.flashdeck.getBackendInfo();
  } else {
    backend = {
      baseUrl: "http://127.0.0.1:8765",
      wsUrl: "ws://127.0.0.1:8765/ws",
      token: "",
      ready: true,
    };
  }
  return backend;
}

export function getBackend(): BackendInfo {
  return backend;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init?.headers as Record<string, string>),
  };
  if (backend.token) {
    headers["X-FlashDeck-Token"] = backend.token;
  }
  const res = await fetch(`${backend.baseUrl}${path}`, { ...init, headers });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = body.detail || JSON.stringify(body);
    } catch {
      // keep statusText
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getConfig: () => req<AppConfig>("/api/config"),
  saveConfig: (updates: Partial<AppConfig>) =>
    req<AppConfig>("/api/config", { method: "POST", body: JSON.stringify({ updates }) }),
  getBrands: () => req<BrandProfile[]>("/api/brands"),
  getCommands: () => req<CommandPreset[]>("/api/commands"),
  addCustomCommand: (payload: {
    protocol: string;
    title: string;
    description: string;
    args: string[];
    risk: string;
    brands: string[];
  }) => req<CommandPreset>("/api/commands/custom", { method: "POST", body: JSON.stringify(payload) }),
  deleteCustomCommand: (id: string) =>
    req<{ ok: boolean }>(`/api/commands/custom/${encodeURIComponent(id)}`, { method: "DELETE" }),
  getDevices: () => req<{ devices: DeviceInfo[] }>("/api/devices"),
  getDeviceInfo: (protocol: string, serial?: string) => {
    const q = new URLSearchParams({ protocol });
    if (serial) q.set("serial", serial);
    return req<{ protocol: string; info: Record<string, string> }>(`/api/device/info?${q.toString()}`);
  },
  runCommand: (payload: {
    command_id?: string;
    protocol?: string;
    args?: string[];
    params?: Record<string, string>;
    serial?: string;
    title?: string;
  }) => req<{ started: boolean; title: string; command: string }>("/api/run", { method: "POST", body: JSON.stringify(payload) }),
  quickAction: (payload: {
    action: string;
    protocol: string;
    brand_id: string;
    device_name?: string;
    serial?: string;
    auto_backup: boolean;
    auto_reset?: boolean;
    preloader_mode?: "auto" | "lu0" | "lu1" | "boot1" | "legacy";
  }) =>
    req<{ started: boolean; backup_dir?: string; mode?: string; file?: string }>("/api/action", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  cancelJob: () => req<{ ok: boolean }>("/api/job/cancel", { method: "POST" }),
  getLastPartitions: () =>
    req<{ exists: boolean; data: (GptMeta & { partitions: PartitionEntry[] }) | null }>(
      "/api/partitions/last"
    ),
  readPartitions: (protocol: "mtk" | "fastboot", serial?: string) => {
    const q = new URLSearchParams({ protocol });
    if (serial) q.set("serial", serial);
    return req<{
      protocol: string;
      partitions: PartitionEntry[];
      storage_type?: "ufs" | "emmc" | "unknown";
      sector_size?: number;
      disk_size?: number;
      vars?: Record<string, string>;
    }>(`/api/partitions/read?${q.toString()}`);
  },
  partitionOp: (payload: {
    protocol: "mtk" | "fastboot";
    engine?: "mtkclient" | "spft";
    op: "read" | "write" | "erase" | "scatter_download";
    partitions: string[];
    file_path?: string;
    scatter_path?: string;
    chip_name?: string;
    storage_type?: string;
    file_overrides?: Record<string, string>;
    device_name?: string;
    output_dir?: string;
    serial?: string;
    brand_id: string;
    auto_reset?: boolean;
  }) => req<{ started: boolean; output_dir?: string }>("/api/partitions/op", { method: "POST", body: JSON.stringify(payload) }),
  parseScatter: (path: string) =>
    req<{ source: string; format: string; platform: string; storage: string; partitions: PartitionEntry[] }>(
      "/api/scatter/parse",
      { method: "POST", body: JSON.stringify({ path }) }
    ),
  diagnostics: () =>
    req<{ platform: Record<string, string>; checks: DiagnosticCheck[]; config: AppConfig }>("/api/diagnostics"),
  getSetupStatus: () => req<SetupStatus>("/api/setup/status"),
  installSetupComponent: (component: string) =>
    req<{ started: boolean; component: string }>("/api/setup/install", {
      method: "POST",
      body: JSON.stringify({ component }),
    }),
  getUdevStatus: () => req<UdevStatus>("/api/udev/status"),
  getBackups: (brandId: string, compareGpt = true) =>
    req<BackupsSummary>(
      `/api/backups?brand_id=${encodeURIComponent(brandId)}&compare_gpt=${compareGpt ? "true" : "false"}`
    ),
  hashBackupFile: (folder: string, filename: string) =>
    req<{ folder: string; filename: string; size_bytes: number; sha256: string }>(
      `/api/backups/hash?folder=${encodeURIComponent(folder)}&filename=${encodeURIComponent(filename)}`
    ),
  deleteBackupFile: (folder: string, filename: string) =>
    req<{ ok: boolean }>(`/api/backups/file?folder=${encodeURIComponent(folder)}&filename=${encodeURIComponent(filename)}`, {
      method: "DELETE",
    }),
  getAdbPackages: (scope: "3p" | "system" | "all", serial?: string) => {
    const q = new URLSearchParams({ scope });
    if (serial) q.set("serial", serial);
    return req<{ packages: AdbPackage[] }>(`/api/adb/packages?${q.toString()}`);
  },
  runAdbPackageAction: (payload: {
    action: "disable" | "enable" | "uninstall" | "restore";
    packages: string[];
    serial?: string;
  }) =>
    req<{ started: boolean; count: number }>("/api/adb/packages/action", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function estimateReadTime(bytes: number, storageType?: string): string {
  if (!bytes || bytes <= 0) return "";
  const speedMBs = storageType === "ufs" ? 13 : 1.5;
  const secs = bytes / (1024 * 1024) / speedMBs;
  if (secs < 60) return `~${Math.max(1, Math.round(secs))} сек`;
  const mins = Math.round(secs / 60);
  return `~${mins} мин`;
}
