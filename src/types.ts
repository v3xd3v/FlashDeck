export type Protocol = "adb" | "fastboot" | "mtk";

export interface BackendInfo {
  baseUrl: string;
  wsUrl: string;
  token: string;
  ready: boolean;
  error?: string;
}

export interface DeviceInfo {
  id: string;
  serial: string;
  protocol: Protocol;
  mode: string;
  state: string;
  label: string;
  product?: string;
  device_code?: string;
  vid?: string;
  pid?: string;
  usb_path?: string;
}

export interface BrandProfile {
  id: string;
  name: string;
  short: string;
  accent: string;
  chip_hint: string;
  brom_combo: string;
  fastboot_combo: string;
  critical_partitions: string[];
  notes: string[];
  unlock_hint: string;
}

export interface CommandParam {
  key: string;
  label: string;
  placeholder: string;
  kind?: "text" | "file" | "dir";
}

export interface CommandPreset {
  id: string;
  protocol: Protocol;
  title: string;
  description: string;
  args: string[];
  risk: "safe" | "warn" | "danger";
  brands: string[];
  params: CommandParam[];
  custom?: boolean;
}

export interface PartitionEntry {
  name: string;
  start_addr?: string;
  size_hex?: string;
  size_bytes?: number;
  type?: string;
  file_name?: string;
  is_download?: boolean;
  source?: string;
}

export interface GptMeta {
  storage_type: "ufs" | "emmc" | "unknown";
  sector_size: number;
  disk_size: number;
  saved_at?: number;
}

export interface LogEntry {
  id: number;
  level: "info" | "warn" | "error" | "success" | "cmd" | "stderr";
  text: string;
  ts: number;
}

export interface AppConfig {
  mtkclient_path: string;
  spft_path: string;
  spft_da_path: string;
  mtk_engine: "mtkclient" | "spft";
  adb_path: string;
  fastboot_path: string;
  backup_dir: string;
  loader_path: string;
  preloader_path: string;
  auth_path: string;
  cert_path: string;
  mtk_debug: boolean;
  auto_backup_critical: boolean;
  auto_reset_after_mtk: boolean;
  selected_brand: string;
}

export interface DiagnosticCheck {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
  fix: string;
}

export interface UdevDeniedDevice {
  vid: string;
  pid: string;
  vendor: string;
  node: string;
  exists: boolean;
  rw_ok: boolean;
}

export interface UdevStatus {
  supported: boolean;
  needs_fix: boolean;
  severity: "ok" | "warn" | "error";
  summary: string;
  issues: string[];
  denied_devices: UdevDeniedDevice[];
  rule_filename: string;
  rule_text: string;
  install_cmd: string;
}

export interface BackupFileInfo {
  name: string;
  partition: string;
  size_bytes: number;
  expected_bytes: number;
  status: "ok" | "empty" | "partial";
  mtime: number;
}

export interface BackupFolderInfo {
  name: string;
  path: string;
  mtime: number;
  total_bytes: number;
  file_count: number;
  empty_count: number;
  partial_count: number;
  gpt_matched?: boolean;
  gpt_source?: "folder" | "last" | "none";
  files: BackupFileInfo[];
}

export interface BackupsSummary {
  backup_dir: string;
  folders: BackupFolderInfo[];
  missing_critical: string[];
  missing_from_gpt: string[];
  has_gpt: boolean;
  compare_gpt?: boolean;
  gpt_matched_any?: boolean;
}

export interface AdbPackage {
  name: string;
  disabled: boolean;
}

export interface JobInfo {
  id: string;
  title: string;
  command: string;
  started_at: number;
}

export interface SetupItem {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
  auto_install: boolean;
  action_label: string;
  install_cmd?: string;
  external_url?: string;
  config_key?: string;
  detected_path?: string;
  pick_dir?: boolean;
  download_label?: string;
}

export interface SetupStatus {
  ok: boolean;
  missing_count: number;
  items: SetupItem[];
}

export interface SetupProgressEvent {
  component: string;
  percent: number | null;
  stage: string;
  running: boolean;
  ok?: boolean;
}

export interface ConfirmOptions {
  title: string;
  summary: string;
  effects?: string[];
  detail?: string;
  confirmLabel?: string;
  severity?: "info" | "warn" | "danger";
}

declare global {
  interface Window {
    flashdeck?: {
      getBackendInfo: () => Promise<BackendInfo>;
      pickFile: (opts?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }) => Promise<string | null>;
      pickDirectory: (opts?: { title?: string }) => Promise<string | null>;
      saveLog: (content: string) => Promise<string | null>;
      saveFile: (opts: {
        title?: string;
        defaultPath?: string;
        filters?: Array<{ name: string; extensions: string[] }>;
        content: string;
      }) => Promise<string | null>;
      openPath: (targetPath: string) => Promise<boolean>;
      openExternal: (url: string) => Promise<boolean>;
      windowControl: (action: "minimize" | "maximize" | "close") => Promise<boolean>;
      isMaximized: () => Promise<boolean>;
      onWindowState: (cb: (state: { maximized: boolean }) => void) => () => void;
    };
  }
}
