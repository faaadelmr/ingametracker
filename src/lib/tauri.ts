import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open, save } from "@tauri-apps/plugin-dialog";
import { check } from "@tauri-apps/plugin-updater";

export interface AppSettings {
  language: "auto" | "en" | "id";
  theme: "system" | "dark" | "light";
  afkThresholdMinutes: number;
  sampleRetentionDays: number;
  telemetryFlushIntervalS: number;
  startMinimized: boolean;
  activePlaytimePrimary: boolean;
}

export interface DbStatus {
  dbPath: string;
  schemaVersion: number;
  gamesCount: number;
  sessionsCount: number;
  samplesCount: number;
}

export interface AppInfo {
  name: string;
  version: string;
  phase: string;
}

export interface GameRecord {
  id: string;
  source: string;
  sourceId: string | null;
  name: string;
  installDir: string | null;
  installSize: number;
  isInstalled: boolean;
  isHidden: boolean;
  isFavorite: boolean;
  isExcluded: boolean;
  isCompleted: boolean;
  completedAt: string | null;
  coverUrl: string | null;
  executables: string[];
  totalPlaytimeS: number;
  activePlaytimeS: number;
  sessionsCount: number;
  firstPlayedAt: string | null;
  lastPlayedAt: string | null;
}

export interface CompletionInfo {
  gameId: string;
  gameName: string;
  isCompleted: boolean;
  totalPlaytimeS: number;
  sessionsCount: number;
  firstPlayedAt: string | null;
  completedAt: string | null;
}

export interface ScanSummary {
  totalFound: number;
  added: number;
  updated: number;
  markedUninstalled: number;
}

export interface StoreCount {
  source: string;
  count: number;
}

export interface TopPlaytimeGame {
  id: string;
  name: string;
  source: string;
  playtimeS: number;
}

export interface DailyActivityPoint {
  date: string;
  playtimeS: number;
  sessionsCount: number;
}

export interface DashboardStats {
  totalGames: number;
  installedGames: number;
  notInstalledGames: number;
  hiddenGames: number;
  favoriteGames: number;
  playedGames: number;
  notPlayedGames: number;
  totalInstallSize: number;
  totalPlaytimeS: number;
  avgPlaytimeS: number;
  byStore: StoreCount[];
  topPlaytime: TopPlaytimeGame[];
  totalSessions: number;
  avgSessionS: number;
  longestSessionS: number;
  longestSessionGame: string | null;
  avgFps: number | null;
  avgFpsLow1: number | null;
  peakGpuTemp: number | null;
  peakCpuTemp: number | null;
  dailyActivity: DailyActivityPoint[];
}

export interface GpuInfo {
  name: string;
  shortName: string;
  vendor: string;
  vendorId: number;
  vramMb: number;
  driverVersion: string | null;
  isPrimary: boolean;
}

export interface HardwareInfo {
  cpuName: string;
  cpuShortName: string;
  cpuCores: number;
  cpuThreads: number;
  cpuCoreTopology?: number[][];
  gpus: GpuInfo[];
  primaryGpuName: string;
  primaryGpuShortName: string;
  primaryGpuVendor: string;
  primaryGpuVramMb: number;
  primaryGpuDriver: string | null;
  ramTotalMb: number;
  ramType: string | null;
  ramSpeedMhz: number | null;
  ramShortLabel: string;
  resolution: string;
  refreshHz: number;
  osBuild: string;
  fingerprint: string;
}

export interface HardwareProfileRecord {
  id: string;
  cpuName: string;
  cpuCores: number | null;
  cpuThreads: number | null;
  gpuName: string;
  gpuVendor: string | null;
  gpuVramMb: number | null;
  gpuDriver: string | null;
  ramTotalMb: number | null;
  ramSpeedMhz: number | null;
  osBuild: string | null;
  fingerprint: string;
  firstSeen: string;
}

export interface HardwareSnapshot {
  live: HardwareInfo;
  activeProfile: HardwareProfileRecord;
  profiles: HardwareProfileRecord[];
}

export interface SensorReading {
  cpuUsage: number | null;
  cpuTemp: number | null;
  cpuClockMhz: number | null;
  cpuPowerW: number | null;
  cpuPerCoreUsage?: number[];
  gpuUsage: number | null;
  gpuTemp: number | null;
  gpuClockMhz: number | null;
  gpuPowerW: number | null;
  vramUsedMb: number | null;
  ramUsedMb: number | null;
  gameRamUsedMb: number | null;
  diskDrive?: string | null;
  diskMediaType?: string | null;
  diskReadMbS?: number | null;
  diskWriteMbS?: number | null;
  diskActivePct?: number | null;
  diskResponseMs?: number | null;
  diskTemp?: number | null;
  netDownKbS?: number | null;
  netUpKbS?: number | null;
}

export interface BenchmarkSamplePoint {
  t: number;
  fps?: number | null;
  frametimeMs?: number | null;
  cpuUsage?: number | null;
  gpuUsage?: number | null;
  cpuTemp?: number | null;
  gpuTemp?: number | null;
  cpuPowerW?: number | null;
  gpuPowerW?: number | null;
  vramMb?: number | null;
  gameRamMb?: number | null;
  sysRamMb?: number | null;
  cpuClockMhz?: number | null;
  gpuClockMhz?: number | null;
  gpuBusyMs?: number | null;
  displayLatencyMs?: number | null;
  baseFps?: number | null;
  lsfgOutputFps?: number | null;
  diskReadMbS?: number | null;
  diskWriteMbS?: number | null;
  diskActivePct?: number | null;
  diskResponseMs?: number | null;
  diskTemp?: number | null;
  netDownKbS?: number | null;
  netUpKbS?: number | null;
  ramLabel?: string | null;
  diskLabel?: string | null;
  cpuPerCoreUsage?: number[] | null;
  cpuCoreTopology?: number[][] | null;
}

export interface BenchmarkRecord {
  id: string;
  gameId: string;
  gameName: string;
  startedAt: string;
  durationS: number;
  graphicsApi: string | null;
  resolution: string | null;
  cpuName: string | null;
  gpuName: string | null;
  fpsAvg: number | null;
  fpsMin: number | null;
  fpsMax: number | null;
  fpsLow1: number | null;
  fpsLow01: number | null;
  frametimeAvgMs: number | null;
  cpuTempAvg: number | null;
  cpuTempMax: number | null;
  gpuTempAvg: number | null;
  gpuTempMax: number | null;
  cpuPowerAvg: number | null;
  gpuPowerAvg: number | null;
  vramMaxMb: number | null;
  gameRamMaxMb: number | null;
  sysRamMaxMb?: number | null;
  framegenTech?: string | null;
  baseFpsAvg?: number | null;
  lsfgResolution?: string | null;
  samplesJson?: string | null;
  videoPath?: string | null;
  label?: string | null;
}

export interface RecorderCapabilities {
  presentmonAvailable: boolean;
  presentmonPath: string | null;
  nvmlAvailable: boolean;
  sensorSidecarAvailable: boolean;
}

export interface ActiveSessionSnapshot {
  sessionId: string;
  gameId: string;
  gameName: string;
  pid: number;
  exePath: string;
  startedAt: string;
  durationS: number;
  activeS: number;
  isAfk: boolean;
  isForeground: boolean;
  todayPlaytimeS: number;
  allTimePlaytimeS: number;
  globalTodayPlaytimeS: number;
  globalAllTimePlaytimeS: number;
  presentmonActive: boolean;
  liveFps: number | null;
  liveFpsAvg?: number | null;
  liveFpsLow1: number | null;
  liveFpsLow01?: number | null;
  liveFrametimeMs: number | null;
  liveGpuBusyMs?: number | null;
  liveDisplayLatencyMs?: number | null;
  liveGraphicsApi?: string | null;
  liveBaseFps?: number | null;
  liveFramegenTech?: string | null;
  lsfgActive?: boolean;
  lsfgOutputFps?: number | null;
  lsfgMultiplier?: number | null;
  lsfgResolution?: string | null;
  benchmarkRemainingS?: number | null;
  liveSensors: SensorReading;
}

export interface SessionRecord {
  id: string;
  gameId: string;
  gameName: string;
  startedAt: string;
  endedAt: string | null;
  durationS: number;
  activeS: number;
  fpsAvg: number | null;
  fpsMin: number | null;
  fpsMax: number | null;
  fpsLow1: number | null;
  fpsLow01: number | null;
  cpuAvg: number | null;
  cpuMax: number | null;
  gpuAvg: number | null;
  gpuMax: number | null;
  cpuTempMax: number | null;
  gpuTempMax: number | null;
  cpuPowerAvg: number | null;
  gpuPowerAvg: number | null;
  ramMax: number | null;
  gameRamMax: number | null;
  vramMax: number | null;
  resolution: string | null;
  refreshHz: number | null;
}

export interface SampleRecord {
  ts: string;
  fps: number | null;
  frametimeMs: number | null;
  cpuUsage: number | null;
  cpuTemp: number | null;
  cpuClockMhz: number | null;
  cpuPowerW: number | null;
  cpuPerCoreUsage?: number[];
  gpuUsage: number | null;
  gpuTemp: number | null;
  gpuClockMhz: number | null;
  gpuPowerW: number | null;
  vramUsedMb: number | null;
  ramUsedMb: number | null;
  gameRamUsedMb: number | null;
  isAfk: boolean;
}

export interface SyncStatus {
  enabled: boolean;
  supabaseUrl: string | null;
  accountId: string | null;
  deviceId: string;
  deviceName: string;
  syncCodeDisplay: string | null;
  lastSyncAt: string | null;
  pendingCount: number;
}

export interface SyncResult {
  uploadedGames: number;
  uploadedSessions: number;
  mergedGames: number;
  mergedSessions: number;
  serverTime: string;
}

export interface MergeSummary {
  gamesMerged: number;
  sessionsMerged: number;
  samplesMerged: number;
}

export interface PermissionStatus {
  inPerfLogUsers: boolean;
  isElevated: boolean;
  sensorTaskInstalled: boolean;
  canInstallSensorService: boolean;
  sensorPipeActive: boolean;
  sensorSidecarActive: boolean;
  cpuSensorEnabled: boolean;
}

export type OverlayLayout = "horizontal" | "vertical";

export type OverlayRowKey =
  | "cpu"
  | "gpu"
  | "ram"
  | "disk"
  | "network"
  | "fps"
  | "bottleneck"
  | "lsfg"
  | "playtime"
  | "graph";

export type CpuMetricKey = "usage" | "temp" | "clock" | "power" | "cores";
export type GpuMetricKey = "usage" | "temp" | "vram" | "clock" | "power";
export type RamMetricKey = "game" | "system";
export type DiskMetricKey = "speed" | "temp" | "active" | "response";
export type NetworkMetricKey = "down" | "up";
export type FpsMetricKey = "framegen" | "avg" | "low1" | "low01" | "frametime" | "latency";
export type FpsVerticalMetricKey =
  | "fps"
  | "framegen"
  | "avg"
  | "low1"
  | "low01"
  | "frametime"
  | "latency";
export type BottleneckMetricKey = "busy" | "frametime";
export type LsfgMetricKey = "fps" | "res";

export interface OverlayMetricOrders {
  cpu: CpuMetricKey[];
  gpu: GpuMetricKey[];
  ram: RamMetricKey[];
  disk: DiskMetricKey[];
  network: NetworkMetricKey[];
  fps: FpsMetricKey[];
  bottleneck: BottleneckMetricKey[];
  lsfg: LsfgMetricKey[];
}

export interface OverlayVerticalGroups {
  cpu: CpuMetricKey[][];
  gpu: GpuMetricKey[][];
  ram: RamMetricKey[][];
  disk: DiskMetricKey[][];
  network: NetworkMetricKey[][];
  fps: FpsVerticalMetricKey[][];
  bottleneck: BottleneckMetricKey[][];
  lsfg: LsfgMetricKey[][];
}

export const DEFAULT_OVERLAY_ROW_ORDER: OverlayRowKey[] = [
  "cpu",
  "gpu",
  "ram",
  "disk",
  "network",
  "fps",
  "bottleneck",
  "lsfg",
  "playtime",
  "graph",
];

export const DEFAULT_OVERLAY_METRIC_ORDERS: OverlayMetricOrders = {
  cpu: ["usage", "temp", "clock", "power", "cores"],
  gpu: ["usage", "temp", "vram", "clock", "power"],
  ram: ["game", "system"],
  disk: ["speed", "temp", "active", "response"],
  network: ["down", "up"],
  fps: ["framegen", "avg", "low1", "low01", "frametime", "latency"],
  bottleneck: ["busy", "frametime"],
  lsfg: ["fps", "res"],
};

export const DEFAULT_OVERLAY_VERTICAL_GROUPS: OverlayVerticalGroups = {
  cpu: [["usage", "temp"], ["clock"], ["power"], ["cores"]],
  gpu: [["usage", "temp"], ["vram", "clock"], ["power"]],
  ram: [["game", "system"]],
  disk: [["speed", "temp"], ["active", "response"]],
  network: [["down", "up"]],
  fps: [["fps", "framegen", "frametime"], ["avg", "low1", "low01"], ["latency"]],
  bottleneck: [["busy", "frametime"]],
  lsfg: [["fps", "res"]],
};

const FPS_VERTICAL_KEYS: readonly FpsVerticalMetricKey[] = [
  "fps",
  "framegen",
  "avg",
  "low1",
  "low01",
  "frametime",
  "latency",
];

export const MAX_VERTICAL_ROW_ITEMS = 3;

function normalizeVerticalRowList<T extends string>(
  rows: readonly (readonly string[])[] | undefined,
  validKeys: readonly T[],
  defaults: readonly (readonly T[])[],
  soloKeys: readonly T[] = [],
): T[][] {
  const valid = new Set<string>(validKeys);
  const solo = new Set<string>(soloKeys);
  const seen = new Set<string>();
  const out: T[][] = [];
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const clean: T[] = [];
      const foundSolo: T[] = [];
      for (const raw of row) {
        const k = raw.trim().toLowerCase();
        if (valid.has(k) && !seen.has(k)) {
          seen.add(k);
          if (solo.has(k)) {
            foundSolo.push(k as T);
          } else {
            clean.push(k as T);
          }
        }
      }
      for (let i = 0; i < clean.length; i += MAX_VERTICAL_ROW_ITEMS) {
        out.push(clean.slice(i, i + MAX_VERTICAL_ROW_ITEMS));
      }
      for (const s of foundSolo) {
        out.push([s]);
      }
    }
  }
  if (out.length === 0) {
    return defaults.map((r) => [...r]);
  }
  for (const def of validKeys) {
    if (!seen.has(def)) {
      seen.add(def);
      out.push([def]);
    }
  }
  return out;
}

export function normalizeOverlayVerticalGroups(
  groups?: Partial<Record<keyof OverlayVerticalGroups, readonly (readonly string[])[]>>,
): OverlayVerticalGroups {
  return {
    cpu: normalizeVerticalRowList(
      groups?.cpu,
      DEFAULT_OVERLAY_METRIC_ORDERS.cpu,
      DEFAULT_OVERLAY_VERTICAL_GROUPS.cpu,
      ["cores"],
    ),
    gpu: normalizeVerticalRowList(
      groups?.gpu,
      DEFAULT_OVERLAY_METRIC_ORDERS.gpu,
      DEFAULT_OVERLAY_VERTICAL_GROUPS.gpu,
    ),
    ram: normalizeVerticalRowList(
      groups?.ram,
      DEFAULT_OVERLAY_METRIC_ORDERS.ram,
      DEFAULT_OVERLAY_VERTICAL_GROUPS.ram,
    ),
    disk: normalizeVerticalRowList(
      groups?.disk,
      DEFAULT_OVERLAY_METRIC_ORDERS.disk,
      DEFAULT_OVERLAY_VERTICAL_GROUPS.disk,
    ),
    network: normalizeVerticalRowList(
      groups?.network,
      DEFAULT_OVERLAY_METRIC_ORDERS.network,
      DEFAULT_OVERLAY_VERTICAL_GROUPS.network,
    ),
    fps: normalizeVerticalRowList(
      groups?.fps,
      FPS_VERTICAL_KEYS,
      DEFAULT_OVERLAY_VERTICAL_GROUPS.fps,
    ),
    bottleneck: normalizeVerticalRowList(
      groups?.bottleneck,
      DEFAULT_OVERLAY_METRIC_ORDERS.bottleneck,
      DEFAULT_OVERLAY_VERTICAL_GROUPS.bottleneck,
    ),
    lsfg: normalizeVerticalRowList(
      groups?.lsfg,
      DEFAULT_OVERLAY_METRIC_ORDERS.lsfg,
      DEFAULT_OVERLAY_VERTICAL_GROUPS.lsfg,
    ),
  };
}

function normalizeKeyList<T extends string>(
  order: readonly string[] | undefined,
  defaults: readonly T[],
): T[] {
  const valid = new Set<string>(defaults);
  const out: T[] = [];
  if (Array.isArray(order)) {
    for (const raw of order) {
      const k = raw.trim().toLowerCase();
      if (valid.has(k) && !out.includes(k as T)) {
        out.push(k as T);
      }
    }
  }
  for (const def of defaults) {
    if (!out.includes(def)) {
      out.push(def);
    }
  }
  return out;
}

export function normalizeOverlayRowOrder(order?: readonly string[]): OverlayRowKey[] {
  return normalizeKeyList(order, DEFAULT_OVERLAY_ROW_ORDER);
}

export function getActiveOverlayRowOrder(
  cfg: Pick<OverlayConfig, "layout" | "rowOrder" | "verticalRowOrder">,
): OverlayRowKey[] {
  if (normalizeOverlayLayout(cfg.layout) === "vertical") {
    const src =
      cfg.verticalRowOrder && cfg.verticalRowOrder.length > 0
        ? cfg.verticalRowOrder
        : cfg.rowOrder;
    return normalizeOverlayRowOrder(src);
  }
  return normalizeOverlayRowOrder(cfg.rowOrder);
}

export function normalizeOverlayLayout(layout?: string): OverlayLayout {
  return layout?.trim().toLowerCase() === "vertical" ? "vertical" : "horizontal";
}

export function normalizeOverlayMetricOrders(
  orders?: Partial<Record<keyof OverlayMetricOrders, readonly string[]>>,
): OverlayMetricOrders {
  const cpu = normalizeKeyList(orders?.cpu, DEFAULT_OVERLAY_METRIC_ORDERS.cpu);
  const coresIdx = cpu.indexOf("cores");
  if (coresIdx !== -1 && coresIdx !== cpu.length - 1) {
    cpu.splice(coresIdx, 1);
    cpu.push("cores");
  }
  return {
    cpu,
    gpu: normalizeKeyList(orders?.gpu, DEFAULT_OVERLAY_METRIC_ORDERS.gpu),
    ram: normalizeKeyList(orders?.ram, DEFAULT_OVERLAY_METRIC_ORDERS.ram),
    disk: normalizeKeyList(orders?.disk, DEFAULT_OVERLAY_METRIC_ORDERS.disk),
    network: normalizeKeyList(orders?.network, DEFAULT_OVERLAY_METRIC_ORDERS.network),
    fps: normalizeKeyList(orders?.fps, DEFAULT_OVERLAY_METRIC_ORDERS.fps),
    bottleneck: normalizeKeyList(orders?.bottleneck, DEFAULT_OVERLAY_METRIC_ORDERS.bottleneck),
    lsfg: normalizeKeyList(orders?.lsfg, DEFAULT_OVERLAY_METRIC_ORDERS.lsfg),
  };
}

export interface OverlayConfig {
  enabled: boolean;
  position: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  offsetX: number;
  offsetY: number;
  fontSize: number;
  fontFamily: string;
  opacity: number;
  showBackground: boolean;
  showFrametimeGraph: boolean;
  playtimeMode: "both" | "today" | "all_time" | "off";
  playtimeScope: "game" | "all";
  customGpuLabel: string;
  customCpuLabel: string;
  showGpu: boolean;
  showGpuUsage: boolean;
  showGpuTemp: boolean;
  showGpuVram: boolean;
  showGpuClock: boolean;
  showGpuPower: boolean;
  showCpu: boolean;
  showCpuUsage: boolean;
  showCpuTemp: boolean;
  showCpuClock: boolean;
  showCpuPower: boolean;
  showCpuCores: boolean;
  showRam: boolean;
  showRamGame: boolean;
  showRamSystem: boolean;
  showDisk: boolean;
  showDiskSpeed: boolean;
  showDiskActive: boolean;
  showDiskResponse: boolean;
  showDiskTemp: boolean;
  showNetwork: boolean;
  showNetDown: boolean;
  showNetUp: boolean;
  rowOrder: OverlayRowKey[];
  verticalRowOrder?: OverlayRowKey[];
  layout: OverlayLayout;
  metricOrders: OverlayMetricOrders;
  verticalGroups: OverlayVerticalGroups;
  showFps: boolean;
  showFpsFramegen: boolean;
  showFpsAvg: boolean;
  showFpsLow1: boolean;
  showFpsLow01: boolean;
  showFpsFrametime: boolean;
  showFpsLatency: boolean;
  showBottleneck: boolean;
  showBottleneckBusy: boolean;
  showBottleneckFrametime: boolean;
  showLsfg: boolean;
  showLsfgFps: boolean;
  showLsfgRes: boolean;
  benchmarkDurationS: number;
  hideOverlayDuringBenchmark: boolean;
  recordBenchmarkVideo: boolean;
  benchmarkVideoCodec: "h264" | "h265";
  benchmarkVideoBitrateMbps: number;
  benchmarkVideoFps: 30 | 60;
  benchmarkVideoDir: string;
}

export const DEFAULT_OVERLAY_CONFIG: OverlayConfig = {
  enabled: true,
  position: "top-left",
  offsetX: 16,
  offsetY: 16,
  fontSize: 13,
  fontFamily: "Segoe UI",
  opacity: 100,
  showBackground: true,
  showFrametimeGraph: true,
  playtimeMode: "both",
  playtimeScope: "game",
  customGpuLabel: "",
  customCpuLabel: "",
  showGpu: true,
  showGpuUsage: true,
  showGpuTemp: true,
  showGpuVram: true,
  showGpuClock: true,
  showGpuPower: true,
  showCpu: true,
  showCpuUsage: true,
  showCpuTemp: true,
  showCpuClock: true,
  showCpuPower: true,
  showCpuCores: false,
  showRam: true,
  showRamGame: true,
  showRamSystem: true,
  showDisk: false,
  showDiskSpeed: true,
  showDiskActive: true,
  showDiskResponse: false,
  showDiskTemp: true,
  showNetwork: false,
  showNetDown: true,
  showNetUp: true,
  rowOrder: [...DEFAULT_OVERLAY_ROW_ORDER],
  verticalRowOrder: [...DEFAULT_OVERLAY_ROW_ORDER],
  layout: "horizontal",
  metricOrders: {
    cpu: [...DEFAULT_OVERLAY_METRIC_ORDERS.cpu],
    gpu: [...DEFAULT_OVERLAY_METRIC_ORDERS.gpu],
    ram: [...DEFAULT_OVERLAY_METRIC_ORDERS.ram],
    disk: [...DEFAULT_OVERLAY_METRIC_ORDERS.disk],
    network: [...DEFAULT_OVERLAY_METRIC_ORDERS.network],
    fps: [...DEFAULT_OVERLAY_METRIC_ORDERS.fps],
    bottleneck: [...DEFAULT_OVERLAY_METRIC_ORDERS.bottleneck],
    lsfg: [...DEFAULT_OVERLAY_METRIC_ORDERS.lsfg],
  },
  verticalGroups: {
    cpu: DEFAULT_OVERLAY_VERTICAL_GROUPS.cpu.map((r) => [...r]),
    gpu: DEFAULT_OVERLAY_VERTICAL_GROUPS.gpu.map((r) => [...r]),
    ram: DEFAULT_OVERLAY_VERTICAL_GROUPS.ram.map((r) => [...r]),
    disk: DEFAULT_OVERLAY_VERTICAL_GROUPS.disk.map((r) => [...r]),
    network: DEFAULT_OVERLAY_VERTICAL_GROUPS.network.map((r) => [...r]),
    fps: DEFAULT_OVERLAY_VERTICAL_GROUPS.fps.map((r) => [...r]),
    bottleneck: DEFAULT_OVERLAY_VERTICAL_GROUPS.bottleneck.map((r) => [...r]),
    lsfg: DEFAULT_OVERLAY_VERTICAL_GROUPS.lsfg.map((r) => [...r]),
  },
  showFps: true,
  showFpsFramegen: true,
  showFpsAvg: true,
  showFpsLow1: true,
  showFpsLow01: true,
  showFpsFrametime: true,
  showFpsLatency: false,
  showBottleneck: false,
  showBottleneckBusy: true,
  showBottleneckFrametime: true,
  showLsfg: true,
  showLsfgFps: true,
  showLsfgRes: true,
  benchmarkDurationS: 60,
  hideOverlayDuringBenchmark: false,
  recordBenchmarkVideo: false,
  benchmarkVideoCodec: "h264",
  benchmarkVideoBitrateMbps: 24,
  benchmarkVideoFps: 60,
  benchmarkVideoDir: "",
};

export const DEFAULT_SETTINGS: AppSettings = {
  language: "auto",
  theme: "system",
  afkThresholdMinutes: 5,
  sampleRetentionDays: 14,
  telemetryFlushIntervalS: 60,
  startMinimized: true,
  activePlaytimePrimary: true,
};

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx >= 3 ? 2 : idx >= 2 ? 1 : 0)} ${units[idx]}`;
}

export function formatPlaytime(seconds: number): string {
  if (!seconds || seconds <= 0) return "0S";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const parts: string[] = [];
  if (d > 0) parts.push(`${d}D`);
  if (d > 0 || h > 0) parts.push(`${h}H`);
  if (d > 0 || h > 0 || m > 0) parts.push(`${String(m).padStart(parts.length > 0 ? 2 : 1, "0")}M`);
  parts.push(`${String(s).padStart(parts.length > 0 ? 2 : 1, "0")}S`);
  return parts.join(" ");
}

export async function getAppInfo(): Promise<AppInfo> {
  if (!isTauriRuntime()) {
    return { name: "IGT: In Game Tracker", version: "0.1.0", phase: "Phase 1 (Browser Preview)" };
  }
  return invoke<AppInfo>("get_app_info");
}

export async function getSettings(): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    const raw = localStorage.getItem("igt_settings");
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : DEFAULT_SETTINGS;
  }
  return invoke<AppSettings>("get_settings");
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (!isTauriRuntime()) {
    localStorage.setItem("igt_settings", JSON.stringify(settings));
    return;
  }
  return invoke<void>("save_settings", { settings });
}

export async function getDbStatus(): Promise<DbStatus> {
  if (!isTauriRuntime()) {
    return {
      dbPath: "%APPDATA%\\IGT\\igt.db (preview)",
      schemaVersion: 1,
      gamesCount: 0,
      sessionsCount: 0,
      samplesCount: 0,
    };
  }
  return invoke<DbStatus>("get_db_status");
}

export async function getAutostartEnabled(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return isEnabled();
}

export async function setAutostartEnabled(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  if (enabled) {
    await enable();
  } else {
    await disable();
  }
}

export async function scanLibraries(): Promise<ScanSummary> {
  if (!isTauriRuntime()) {
    return { totalFound: 0, added: 0, updated: 0, markedUninstalled: 0 };
  }
  return invoke<ScanSummary>("scan_libraries");
}

export async function listGames(includeHidden: boolean): Promise<GameRecord[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GameRecord[]>("list_games", { includeHidden });
}

export async function addManualGame(name: string, exePath: string): Promise<string> {
  if (!isTauriRuntime()) return "preview-id";
  return invoke<string>("add_manual_game", { name, exePath });
}

export async function toggleGameFlag(
  gameId: string,
  flag: "favorite" | "hidden" | "excluded",
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("toggle_game_flag", { gameId, flag });
}

export async function deleteGame(gameId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("delete_game", { gameId });
}

export async function getDashboardStats(includeHidden: boolean): Promise<DashboardStats> {
  if (!isTauriRuntime()) {
    return {
      totalGames: 0,
      installedGames: 0,
      notInstalledGames: 0,
      hiddenGames: 0,
      favoriteGames: 0,
      playedGames: 0,
      notPlayedGames: 0,
      totalInstallSize: 0,
      totalPlaytimeS: 0,
      avgPlaytimeS: 0,
      byStore: [],
      topPlaytime: [],
      totalSessions: 0,
      avgSessionS: 0,
      longestSessionS: 0,
      longestSessionGame: null,
      avgFps: null,
      avgFpsLow1: null,
      peakGpuTemp: null,
      peakCpuTemp: null,
      dailyActivity: [],
    };
  }
  return invoke<DashboardStats>("get_dashboard_stats", { includeHidden });
}

export async function detectHardware(): Promise<HardwareSnapshot | null> {
  if (!isTauriRuntime()) return null;
  return invoke<HardwareSnapshot>("detect_hardware");
}

export async function pickExecutableFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    filters: [{ name: "Executable", extensions: ["exe"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function getActiveSession(): Promise<ActiveSessionSnapshot | null> {
  if (!isTauriRuntime()) return null;
  return invoke<ActiveSessionSnapshot | null>("get_active_session");
}

export async function listRecentSessions(limit = 15): Promise<SessionRecord[]> {
  if (!isTauriRuntime()) return [];
  return invoke<SessionRecord[]>("list_recent_sessions", { limit });
}

export async function listGameSessions(gameId: string, limit = 50): Promise<SessionRecord[]> {
  if (!isTauriRuntime()) return [];
  return invoke<SessionRecord[]>("list_game_sessions", { gameId, limit });
}

export async function onSessionUpdate(
  cb: (snap: ActiveSessionSnapshot) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => { };
  return listen<ActiveSessionSnapshot>("session-update", (e) => cb(e.payload));
}

export async function onSessionEnded(cb: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => { };
  return listen("session-ended", () => cb());
}

export async function getSessionSamples(sessionId: string): Promise<SampleRecord[]> {
  if (!isTauriRuntime()) return [];
  return invoke<SampleRecord[]>("get_session_samples", { sessionId });
}

export async function getLiveSensors(): Promise<SensorReading | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SensorReading>("get_live_sensors");
}

export async function getRecorderCapabilities(): Promise<RecorderCapabilities | null> {
  if (!isTauriRuntime()) return null;
  return invoke<RecorderCapabilities>("get_recorder_capabilities");
}

export async function getSyncStatus(): Promise<SyncStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SyncStatus>("get_sync_status");
}

export async function setSupabaseUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("set_supabase_url", { url });
}

export async function enableCloudSync(): Promise<SyncStatus> {
  return invoke<SyncStatus>("enable_cloud_sync");
}

export async function restoreWithCode(syncCode: string): Promise<SyncResult> {
  return invoke<SyncResult>("restore_with_code", { syncCode });
}

export async function syncNow(): Promise<SyncResult> {
  return invoke<SyncResult>("sync_now");
}

export async function rotateSyncCode(): Promise<string> {
  return invoke<string>("rotate_sync_code");
}

export async function deleteCloudData(): Promise<void> {
  return invoke<void>("delete_cloud_data");
}

export async function pickBackupSavePath(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const dest = await save({
    defaultPath: `igt_backup_${new Date().toISOString().slice(0, 10)}.igtbackup`,
    filters: [{ name: "IGT Backup", extensions: ["igtbackup"] }],
  });
  return typeof dest === "string" ? dest : null;
}

export async function pickBackupOpenPath(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const src = await open({
    multiple: false,
    filters: [{ name: "IGT Backup", extensions: ["igtbackup"] }],
  });
  return typeof src === "string" ? src : null;
}

export async function exportLocalBackup(destPath: string): Promise<number> {
  return invoke<number>("export_local_backup", { destPath });
}

export async function importLocalBackup(srcPath: string): Promise<MergeSummary> {
  return invoke<MergeSummary>("import_local_backup", { srcPath });
}

export async function checkPermissions(): Promise<PermissionStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<PermissionStatus>("check_permissions");
}

export async function setupPermissions(): Promise<void> {
  return invoke<void>("setup_permissions");
}

export async function enableCpuTempService(): Promise<PermissionStatus> {
  return invoke<PermissionStatus>("enable_cpu_temp_service");
}

export async function disableCpuTempService(): Promise<PermissionStatus> {
  return invoke<PermissionStatus>("disable_cpu_temp_service");
}

export interface LatestReleaseInfo {
  tagName: string;
  name: string;
  body: string;
  publishedAt?: string | null;
  currentVersion: string;
}

export async function getLatestReleaseInfo(): Promise<LatestReleaseInfo | null> {
  if (!isTauriRuntime()) return null;
  return invoke<LatestReleaseInfo>("get_latest_release_info");
}

export interface PendingAppUpdate {
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  install: (onProgress?: (pct: number | null) => void) => Promise<void>;
  close: () => Promise<void>;
}

export async function checkAppUpdate(): Promise<PendingAppUpdate | null> {
  if (!isTauriRuntime()) return null;
  const update = await check();
  if (!update) return null;
  return {
    currentVersion: update.currentVersion,
    version: update.version,
    date: update.date,
    body: update.body,
    install: async (onProgress) => {
      let total = 0;
      let downloaded = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
          downloaded = 0;
          onProgress?.(total > 0 ? 0 : null);
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (total > 0) {
            onProgress?.(Math.min(100, Math.round((downloaded / total) * 100)));
          }
        } else if (event.event === "Finished") {
          onProgress?.(100);
        }
      });
    },
    close: async () => {
      try {
        await update.close();
      } catch {
        // Ignore already-consumed updater resource
      }
    },
  };
}

export async function getOverlayConfig(): Promise<OverlayConfig> {
  if (!isTauriRuntime()) return DEFAULT_OVERLAY_CONFIG;
  return invoke<OverlayConfig>("get_overlay_config");
}

export async function saveOverlayConfig(config: OverlayConfig): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("save_overlay_config", { config });
}

export async function getCompareOsdConfigRaw(): Promise<string | null> {
  if (!isTauriRuntime()) {
    try {
      return localStorage.getItem("igt_compare_osd_config");
    } catch {
      return null;
    }
  }
  return invoke<string | null>("get_compare_osd_config");
}

export async function saveCompareOsdConfigRaw(json: string): Promise<void> {
  if (!isTauriRuntime()) {
    try {
      localStorage.setItem("igt_compare_osd_config", json);
    } catch {
      // ignore storage quota errors
    }
    return;
  }
  return invoke<void>("save_compare_osd_config", { json });
}

export async function resolveDiskLabels(paths: string[]): Promise<Record<string, string>> {
  const clean = Array.from(new Set(paths.map((p) => p.trim()).filter(Boolean)));
  if (clean.length === 0 || !isTauriRuntime()) return {};
  return invoke<Record<string, string>>("resolve_disk_labels", { paths: clean });
}

export async function setOverlayPreview(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("set_overlay_preview", { enabled });
}

export async function setGameCompleted(
  gameId: string,
  completed: boolean,
): Promise<CompletionInfo | null> {
  if (!isTauriRuntime()) return null;
  return invoke<CompletionInfo>("set_game_completed", { gameId, completed });
}

export async function showGameCelebration(gameId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("show_game_celebration", { gameId });
}

export async function setCelebrationPreview(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("set_celebration_preview", { enabled });
}

export async function listBenchmarks(limit = 100): Promise<BenchmarkRecord[]> {
  if (!isTauriRuntime()) return [];
  return invoke<BenchmarkRecord[]>("list_benchmarks", { limit });
}

export async function deleteBenchmark(id: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("delete_benchmark", { id });
}

export async function updateBenchmarkLabel(
  id: string,
  label: string | null,
): Promise<string | null> {
  const trimmed = label?.trim().slice(0, 80) || null;
  if (!isTauriRuntime()) return trimmed;
  return invoke<string | null>("update_benchmark_label", { id, label: trimmed });
}

export async function exportCsvFile(
  defaultFilename: string,
  content: string,
): Promise<string | null> {
  if (!isTauriRuntime()) {
    const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = defaultFilename;
    a.click();
    URL.revokeObjectURL(url);
    return defaultFilename;
  }
  const destPath = await save({
    defaultPath: defaultFilename,
    filters: [{ name: "CSV File", extensions: ["csv"] }],
  });
  if (!destPath) return null;
  const finalPath = destPath.toLowerCase().endsWith(".csv") ? destPath : `${destPath}.csv`;
  await invoke<number>("save_csv_file", { destPath: finalPath, content });
  return finalPath;
}

export async function exportPngFile(
  defaultFilename: string,
  base64Png: string,
): Promise<string | null> {
  if (!isTauriRuntime()) {
    const a = document.createElement("a");
    a.href = base64Png;
    a.download = defaultFilename;
    a.click();
    return defaultFilename;
  }
  const destPath = await save({
    defaultPath: defaultFilename,
    filters: [{ name: "PNG Image", extensions: ["png"] }],
  });
  if (!destPath) return null;
  const finalPath = destPath.toLowerCase().endsWith(".png") ? destPath : `${destPath}.png`;
  await invoke<number>("save_png_file", { destPath: finalPath, base64Png });
  return finalPath;
}

export async function pickVideoExportPath(
  defaultFilename: string,
  ext: "mp4" | "webm",
): Promise<string | null> {
  if (!isTauriRuntime()) return defaultFilename;
  const destPath = await save({
    defaultPath: defaultFilename,
    filters: [
      {
        name: ext === "mp4" ? "MP4 Video (YouTube)" : "WebM Video (YouTube)",
        extensions: [ext],
      },
    ],
  });
  if (!destPath) return null;
  const suffix = `.${ext}`;
  return destPath.toLowerCase().endsWith(suffix) ? destPath : `${destPath}${suffix}`;
}

export async function saveVideoExportChunk(
  destPath: string,
  chunkBase64: string,
  append: boolean,
): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return invoke<number>("save_video_export_chunk", {
    destPath,
    chunkBase64,
    append,
  });
}

export async function revealExportedVideo(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("reveal_exported_video", { path });
}

export async function exportBenchmarkPack(
  benchmarkId: string,
  defaultFilename: string,
  includeVideo: boolean,
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const destPath = await save({
    defaultPath: defaultFilename.endsWith(".igtbench")
      ? defaultFilename
      : `${defaultFilename}.igtbench`,
    filters: [{ name: "IGT Benchmark Pack", extensions: ["igtbench"] }],
  });
  if (!destPath) return null;
  const finalPath = destPath.toLowerCase().endsWith(".igtbench")
    ? destPath
    : `${destPath}.igtbench`;
  await invoke<number>("export_benchmark_pack", {
    benchmarkId,
    destPath: finalPath,
    includeVideo,
  });
  return finalPath;
}

export async function importBenchmarkPack(): Promise<BenchmarkRecord | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    filters: [{ name: "IGT Benchmark Pack", extensions: ["igtbench"] }],
  });
  if (typeof selected !== "string" || !selected) return null;
  return invoke<BenchmarkRecord>("import_benchmark_pack", { srcPath: selected });
}

export async function attachBenchmarkVideo(benchmarkId: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    filters: [{ name: "MP4 Video", extensions: ["mp4"] }],
  });
  if (typeof selected !== "string" || !selected) return null;
  return invoke<string>("attach_benchmark_video", {
    benchmarkId,
    videoPath: selected,
  });
}

export async function fetchImageDataUrl(url: string): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith("data:")) return url;
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string>("fetch_image_data_url", { url });
  } catch {
    return null;
  }
}

export async function openBenchmarkVideo(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("open_benchmark_video", { path });
}

export async function revealBenchmarkVideo(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("reveal_benchmark_video", { path });
}

export function getBenchmarkVideoUrl(benchmarkId: string): string {
  return `http://igtvideo.localhost/${encodeURIComponent(benchmarkId)}`;
}

export async function pickVideoSaveDir(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    directory: true,
    multiple: false,
  });
  return typeof selected === "string" ? selected : null;
}

export async function onBenchmarkCompleted(
  cb: (rec: BenchmarkRecord) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<BenchmarkRecord>("benchmark-completed", (e) => cb(e.payload));
}

export async function onOverlayConfigUpdated(
  cb: (cfg: OverlayConfig) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<OverlayConfig>("overlay-config-updated", (e) => cb(e.payload));
}

export async function getGlobalPlaytime(): Promise<[number, number]> {
  if (!isTauriRuntime()) return [0, 0];
  return invoke<[number, number]>("get_global_playtime");
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  return invoke<void>("open_external_url", { url });
}

export async function launchGame(gameId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("launch_game", { gameId });
}

export async function stopGame(gameId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("stop_game", { gameId });
}

export async function onOverlayConfigUpdate(
  cb: (cfg: OverlayConfig) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<OverlayConfig>("overlay-config-update", (e) => cb(e.payload));
}
