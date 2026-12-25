import {
  BenchmarkRecord,
  BenchmarkSamplePoint,
  DEFAULT_OVERLAY_CONFIG,
  getActiveOverlayRowOrder,
  HardwareInfo,
  normalizeOverlayLayout,
  normalizeOverlayMetricOrders,
  normalizeOverlayRowOrder,
  normalizeOverlayVerticalGroups,
  OverlayConfig,
  pickVideoExportPath,
  saveVideoExportChunk,
} from "./tauri";

export type VideoCompareLayout = "side-by-side" | "wipe" | "grid";
export type AudioSource = "mute" | number; // "mute" or run index 0..3
export type ExportVideoPreset = "1080p60" | "1080p30" | "720p60";

export const RUN_ACCENT_COLORS = ["#10b981", "#38bdf8", "#f59e0b", "#c084fc"] as const;
export const RUN_BADGES = ["A", "B", "C", "D"] as const;

export interface CompareOsdState {
  enabled: boolean;
  showRunBadge: boolean;
  showAbPrefix: boolean;
  overlay: OverlayConfig;
}

export interface CompareBannerConfig {
  enabled: boolean;
  title: string;
  subtitle: string;
}

export interface HudPosition {
  xPct: number; // 0..95
  yPct: number; // 0..90
}

export interface VideoFraming {
  zoom: number; // 1.0..3.0
  panX: number; // -1.0..1.0
  panY: number; // -1.0..1.0
}

export const DEFAULT_FRAMING: VideoFraming = { zoom: 1, panX: 0, panY: 0 };

export function createCompareOsdState(overlayCfg?: OverlayConfig | null): CompareOsdState {
  const base = overlayCfg ?? DEFAULT_OVERLAY_CONFIG;
  const hOrder = normalizeOverlayRowOrder(base.rowOrder);
  const vOrder = normalizeOverlayRowOrder(
    base.verticalRowOrder && base.verticalRowOrder.length > 0
      ? base.verticalRowOrder
      : hOrder,
  );
  return {
    enabled: true,
    showRunBadge: true,
    showAbPrefix: false,
    overlay: {
      ...DEFAULT_OVERLAY_CONFIG,
      ...base,
      layout: normalizeOverlayLayout(base.layout),
      rowOrder: hOrder,
      verticalRowOrder: vOrder,
      metricOrders: normalizeOverlayMetricOrders(base.metricOrders),
      verticalGroups: normalizeOverlayVerticalGroups(base.verticalGroups),
    },
  };
}

export interface AvailableOsdMetrics {
  cpuUsage: boolean;
  cpuTemp: boolean;
  cpuClock: boolean;
  cpuPower: boolean;
  cpuCores: boolean;
  gpuUsage: boolean;
  gpuTemp: boolean;
  gpuVram: boolean;
  gpuClock: boolean;
  gpuPower: boolean;
  ramGame: boolean;
  ramSystem: boolean;
  diskSpeed: boolean;
  diskTemp: boolean;
  diskActive: boolean;
  diskResponse: boolean;
  netDown: boolean;
  netUp: boolean;
  fps: boolean;
  fpsAvg: boolean;
  fpsLow1: boolean;
  fpsLow01: boolean;
  fpsFrametime: boolean;
  fpsLatency: boolean;
  fpsFramegen: boolean;
  bottleneckBusy: boolean;
  bottleneckFrametime: boolean;
  lsfgFps: boolean;
  lsfgRes: boolean;
  graph: boolean;
}

export function detectAvailableOsdMetrics(
  runs: BenchmarkRecord[],
  samplesList: BenchmarkSamplePoint[][],
): AvailableOsdMetrics {
  const all = samplesList.flat();
  const anySample = (pred: (s: BenchmarkSamplePoint) => unknown) =>
    all.some((s) => pred(s) != null);
  const hasLsfgTech = runs.some((r) => Boolean(r.framegenTech?.startsWith("LSFG")));
  const hasInGameFg = runs.some((r) => Boolean(r.framegenTech && !r.framegenTech.startsWith("LSFG")));
  return {
    cpuUsage: anySample((s) => s.cpuUsage),
    cpuTemp: anySample((s) => s.cpuTemp),
    cpuClock: anySample((s) => s.cpuClockMhz),
    cpuPower: anySample((s) => s.cpuPowerW),
    cpuCores: all.some((s) => Array.isArray(s.cpuPerCoreUsage) && s.cpuPerCoreUsage.length > 0),
    gpuUsage: anySample((s) => s.gpuUsage),
    gpuTemp: anySample((s) => s.gpuTemp),
    gpuVram: anySample((s) => s.vramMb),
    gpuClock: anySample((s) => s.gpuClockMhz),
    gpuPower: anySample((s) => s.gpuPowerW),
    ramGame: anySample((s) => s.gameRamMb),
    ramSystem: anySample((s) => s.sysRamMb),
    diskSpeed: anySample((s) => s.diskReadMbS ?? s.diskWriteMbS),
    diskTemp: anySample((s) => s.diskTemp),
    diskActive: anySample((s) => s.diskActivePct),
    diskResponse: anySample((s) => s.diskResponseMs),
    netDown: anySample((s) => s.netDownKbS),
    netUp: anySample((s) => s.netUpKbS),
    fps: anySample((s) => s.fps),
    fpsAvg: runs.some((r) => r.fpsAvg != null),
    fpsLow1: runs.some((r) => r.fpsLow1 != null),
    fpsLow01: runs.some((r) => r.fpsLow01 != null),
    fpsFrametime: anySample((s) => s.frametimeMs),
    fpsLatency: anySample((s) => s.displayLatencyMs),
    fpsFramegen: hasInGameFg || anySample((s) => s.baseFps),
    bottleneckBusy: anySample((s) => s.gpuBusyMs),
    bottleneckFrametime: anySample((s) => s.frametimeMs),
    lsfgFps: hasLsfgTech || anySample((s) => s.lsfgOutputFps),
    lsfgRes: runs.some((r) => Boolean(r.lsfgResolution)),
    graph: all.filter((s) => s.frametimeMs != null).length >= 2,
  };
}

export interface OsdToken {
  text: string;
  color: string;
  bold?: boolean;
}

export type OsdLine =
  | {
      kind: "metric";
      label: string;
      labelColor: string;
      tokens: OsdToken[];
      isCoreGrid?: boolean;
      coreCols?: number;
    }
  | {
      kind: "graph";
      points: number[];
    };

function formatPhysicalCoreEntries(
  usage: number[],
  topology: number[][] | null | undefined,
  fallbackCores: number,
): { text: string; maxPct: number }[] {
  if (!usage || usage.length === 0) return [];
  const validTopology =
    Array.isArray(topology) &&
    topology.length > 0 &&
    topology.every(
      (core) =>
        Array.isArray(core) &&
        core.length > 0 &&
        core.every((idx) => Number.isInteger(idx) && idx >= 0 && idx < usage.length),
    );
  if (validTopology && topology) {
    return topology.map((threads, coreIdx) => {
      const vals = threads.map((idx) => Math.round(usage[idx] ?? 0));
      const maxPct = Math.max(...vals);
      return { text: `C${coreIdx + 1}: ${vals.join("/")}%`, maxPct };
    });
  }
  if (fallbackCores > 0 && usage.length === fallbackCores * 2) {
    const out: { text: string; maxPct: number }[] = [];
    for (let i = 0; i < fallbackCores; i += 1) {
      const a = Math.round(usage[i * 2] ?? 0);
      const b = Math.round(usage[i * 2 + 1] ?? 0);
      out.push({ text: `C${i + 1}: ${a}/${b}%`, maxPct: Math.max(a, b) });
    }
    return out;
  }
  return usage.map((pct, i) => {
    const v = Math.round(pct);
    return { text: `C${i + 1}: ${v}%`, maxPct: v };
  });
}

function fmtNetRate(kbPerSec: number): string {
  if (kbPerSec >= 1024) return `${(kbPerSec / 1024).toFixed(1)}MB/s`;
  return `${Math.round(kbPerSec)}KB/s`;
}

function fmtDiskSpeed(mbPerSec: number): string {
  const mb = Math.max(0, mbPerSec);
  if (mb >= 100) return `${Math.round(mb)}MB/s`;
  if (mb >= 1) return `${mb.toFixed(1)}MB/s`;
  return `${Math.round(mb * 1024)}KB/s`;
}

function shortLabel(raw: string | null | undefined, fallback: string, maxLen = 20): string {
  const clean = (raw ?? "").trim();
  if (!clean) return fallback;
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function classifyBottleneck(
  gpuBusyMs: number | null | undefined,
  frametimeMs: number | null | undefined,
): { label: "GPU Bound" | "Balanced" | "CPU Bound"; color: string } | null {
  if (gpuBusyMs == null || frametimeMs == null || frametimeMs <= 0.1 || gpuBusyMs < 0) {
    return null;
  }
  const ratio = gpuBusyMs / frametimeMs;
  if (ratio >= 0.9) return { label: "GPU Bound", color: "#34d399" };
  if (ratio >= 0.78) return { label: "Balanced", color: "#fbbf24" };
  return { label: "CPU Bound", color: "#f87171" };
}

interface OsdEntry {
  key: string;
  shortLabel: string;
  tokens: OsdToken[];
  soloTokens?: OsdToken[];
}

function pushVerticalSubRows(
  lines: OsdLine[],
  primaryLabel: string | null,
  primaryKey: string | null,
  labelColor: string,
  subRows: OsdEntry[][],
  defaultLabelForMulti?: string,
) {
  const hasPrimaryKeyRow =
    primaryKey !== null && subRows.some((g) => g.some((e) => e.key === primaryKey));
  let rowIdx = 0;
  for (const entries of subRows) {
    if (entries.length === 0) continue;
    const first = entries[0];
    const isPrimary =
      primaryLabel !== null &&
      (primaryKey !== null && hasPrimaryKeyRow
        ? entries.some((e) => e.key === primaryKey)
        : rowIdx === 0);
    const useMultiFallback =
      !isPrimary && entries.length > 1 && defaultLabelForMulti !== undefined;
    const label = isPrimary
      ? primaryLabel
      : useMultiFallback
        ? defaultLabelForMulti
        : first.shortLabel;
    const tokens: OsdToken[] = [];
    const firstToks = isPrimary || useMultiFallback ? first.tokens : (first.soloTokens ?? first.tokens);
    tokens.push(...firstToks);
    for (let i = 1; i < entries.length; i += 1) {
      tokens.push(...entries[i].tokens);
    }
    lines.push({ kind: "metric", label, labelColor, tokens });
    rowIdx += 1;
  }
}

export function sampleAtTime(
  samples: BenchmarkSamplePoint[],
  sec: number,
): BenchmarkSamplePoint | null {
  if (samples.length === 0) return null;
  const target = Math.max(0, Math.floor(sec));
  let best = samples[0];
  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i].t <= target) best = samples[i];
    else break;
  }
  return best;
}

export function recentFrametimes(
  samples: BenchmarkSamplePoint[],
  sec: number,
  maxPoints = 32,
): number[] {
  if (samples.length === 0) return [];
  const target = Math.max(0, Math.floor(sec));
  const out: number[] = [];
  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i].t > target) break;
    if (samples[i].frametimeMs != null) out.push(samples[i].frametimeMs as number);
  }
  return out.slice(-maxPoints);
}

export function buildOsdLines(
  run: BenchmarkRecord,
  samples: BenchmarkSamplePoint[],
  currentTime: number,
  cfg: OverlayConfig,
  hardware?: HardwareInfo | null,
  fallbackDiskLabel?: string | null,
): OsdLine[] {
  const sample = sampleAtTime(samples, currentTime);
  const lines: OsdLine[] = [];
  const isVertical = cfg.layout === "vertical";

  const cpuLabel = shortLabel(cfg.customCpuLabel || run.cpuName, "CPU", 20);
  const gpuLabel = shortLabel(cfg.customGpuLabel || run.gpuName, "GPU", 20);
  const fpsRowLabel = (run.graphicsApi ?? "").trim() || "FPS";

  const vramTotalMb = hardware?.primaryGpuVramMb ?? 0;
  const sameGpuAsHost =
    !run.gpuName ||
    !hardware?.primaryGpuShortName ||
    run.gpuName.toLowerCase().includes(hardware.primaryGpuShortName.toLowerCase()) ||
    hardware.primaryGpuName.toLowerCase().includes(run.gpuName.toLowerCase());
  const sameCpuAsHost =
    !run.cpuName ||
    !hardware?.cpuShortName ||
    run.cpuName.toLowerCase().includes(hardware.cpuShortName.toLowerCase()) ||
    hardware.cpuName.toLowerCase().includes(run.cpuName.toLowerCase());
  const sameHostPc = sameGpuAsHost && sameCpuAsHost;
  const ramTotalGb =
    sameHostPc && hardware?.ramTotalMb && hardware.ramTotalMb > 0
      ? Math.round(hardware.ramTotalMb / 1024)
      : 0;
  const embeddedRamLabel = samples.find((s) => s.ramLabel)?.ramLabel?.trim() || null;
  const ramSpecLabel = shortLabel(
    embeddedRamLabel ?? (sameHostPc ? hardware?.ramShortLabel : null),
    "RAM",
    20,
  );
  const embeddedDiskLabel = samples.find((s) => s.diskLabel)?.diskLabel?.trim() || null;
  const diskSpecLabel = shortLabel(
    embeddedDiskLabel ?? (sameHostPc ? fallbackDiskLabel : null),
    "Disk",
    20,
  );
  const embeddedTopology =
    samples.find((s) => Array.isArray(s.cpuCoreTopology) && s.cpuCoreTopology.length > 0)
      ?.cpuCoreTopology ?? null;
  const cpuTopology = embeddedTopology ?? (sameHostPc ? hardware?.cpuCoreTopology : null) ?? null;
  const fallbackCpuCores = sameHostPc ? (hardware?.cpuCores ?? 0) : 0;

  const buildCpuEntry = (key: string): OsdEntry | null => {
    if (key === "usage" && cfg.showCpuUsage && sample?.cpuUsage != null) {
      return {
        key,
        shortLabel: "CPU Usage",
        tokens: [{ text: `${Math.round(sample.cpuUsage)}%`, color: "#f1f5f9", bold: true }],
      };
    }
    if (key === "temp" && cfg.showCpuTemp && sample?.cpuTemp != null) {
      return {
        key,
        shortLabel: "CPU Temp",
        tokens: [
          {
            text: `${Math.round(sample.cpuTemp)}°C`,
            color:
              sample.cpuTemp >= 85 ? "#f87171" : sample.cpuTemp >= 75 ? "#fbbf24" : "#f1f5f9",
          },
        ],
      };
    }
    if (key === "clock" && cfg.showCpuClock && sample?.cpuClockMhz != null) {
      return {
        key,
        shortLabel: "CPU Clock",
        tokens: [{ text: `${Math.round(sample.cpuClockMhz)}MHz`, color: "#cbd5e1" }],
      };
    }
    if (key === "power" && cfg.showCpuPower && sample?.cpuPowerW != null) {
      return {
        key,
        shortLabel: "CPU Power",
        tokens: [{ text: `${Math.round(sample.cpuPowerW)}W`, color: "#fbbf24" }],
      };
    }
    return null;
  };

  const buildGpuEntry = (key: string): OsdEntry | null => {
    if (key === "usage" && cfg.showGpuUsage && sample?.gpuUsage != null) {
      return {
        key,
        shortLabel: "GPU Usage",
        tokens: [{ text: `${Math.round(sample.gpuUsage)}%`, color: "#f1f5f9", bold: true }],
      };
    }
    if (key === "temp" && cfg.showGpuTemp && sample?.gpuTemp != null) {
      return {
        key,
        shortLabel: "GPU Temp",
        tokens: [
          {
            text: `${Math.round(sample.gpuTemp)}°C`,
            color:
              sample.gpuTemp >= 83 ? "#f87171" : sample.gpuTemp >= 75 ? "#fbbf24" : "#f1f5f9",
          },
        ],
      };
    }
    if (key === "vram" && cfg.showGpuVram && sample?.vramMb != null) {
      const used = Math.round(sample.vramMb);
      const txt =
        sameGpuAsHost && vramTotalMb >= 512 && used <= vramTotalMb * 1.15
          ? `${used}/${vramTotalMb}MB`
          : `${used}MB`;
      return {
        key,
        shortLabel: "VRAM",
        tokens: [{ text: txt, color: "#f1f5f9" }],
      };
    }
    if (key === "clock" && cfg.showGpuClock && sample?.gpuClockMhz != null) {
      return {
        key,
        shortLabel: "GPU Clock",
        tokens: [{ text: `${Math.round(sample.gpuClockMhz)}MHz`, color: "#cbd5e1" }],
      };
    }
    if (key === "power" && cfg.showGpuPower && sample?.gpuPowerW != null) {
      return {
        key,
        shortLabel: "GPU Power",
        tokens: [{ text: `${Math.round(sample.gpuPowerW)}W`, color: "#fbbf24" }],
      };
    }
    return null;
  };

  const hasGameRam = cfg.showRamGame && sample?.gameRamMb != null;
  const buildRamEntry = (key: string): OsdEntry | null => {
    if (key === "game" && cfg.showRamGame && sample?.gameRamMb != null) {
      return {
        key,
        shortLabel: "Game RAM",
        tokens: [{ text: `${Math.round(sample.gameRamMb)}MB`, color: "#f1f5f9", bold: true }],
      };
    }
    if (key === "system" && cfg.showRamSystem && sample?.sysRamMb != null) {
      const gb = sample.sysRamMb / 1024;
      const baseText =
        ramTotalGb > 0 && gb <= ramTotalGb * 1.15
          ? `${gb.toFixed(1)}/${ramTotalGb}GB`
          : `${gb.toFixed(1)}GB`;
      return {
        key,
        shortLabel: "Sys RAM",
        tokens: [
          {
            text: hasGameRam ? `(${baseText})` : baseText,
            color: hasGameRam ? "#cbd5e1" : "#f1f5f9",
          },
        ],
        soloTokens: [{ text: baseText, color: "#f1f5f9" }],
      };
    }
    return null;
  };

  const buildDiskEntry = (key: string): OsdEntry | null => {
    if (
      key === "speed" &&
      cfg.showDiskSpeed &&
      (sample?.diskReadMbS != null || sample?.diskWriteMbS != null)
    ) {
      const toks: OsdToken[] = [];
      if (sample?.diskReadMbS != null) {
        toks.push({ text: `R ${fmtDiskSpeed(sample.diskReadMbS)}`, color: "#f1f5f9" });
      }
      if (sample?.diskWriteMbS != null) {
        toks.push({ text: `W ${fmtDiskSpeed(sample.diskWriteMbS)}`, color: "#f1f5f9" });
      }
      if (toks.length === 0) return null;
      return {
        key,
        shortLabel: "Disk I/O",
        tokens: toks,
      };
    }
    if (key === "temp" && cfg.showDiskTemp && sample?.diskTemp != null) {
      return {
        key,
        shortLabel: "Disk Temp",
        tokens: [
          {
            text: `${Math.round(sample.diskTemp)}°C`,
            color:
              sample.diskTemp >= 70 ? "#f87171" : sample.diskTemp >= 58 ? "#fbbf24" : "#f1f5f9",
          },
        ],
      };
    }
    if (key === "active" && cfg.showDiskActive && sample?.diskActivePct != null) {
      return {
        key,
        shortLabel: "Disk Active",
        tokens: [{ text: `${Math.round(sample.diskActivePct)}%`, color: "#cbd5e1" }],
      };
    }
    if (key === "response" && cfg.showDiskResponse && sample?.diskResponseMs != null) {
      return {
        key,
        shortLabel: "Disk Lat",
        tokens: [{ text: `${Math.round(sample.diskResponseMs)}ms`, color: "#cbd5e1" }],
      };
    }
    return null;
  };

  const buildNetEntry = (key: string): OsdEntry | null => {
    if (key === "down" && cfg.showNetDown && sample?.netDownKbS != null) {
      return {
        key,
        shortLabel: "Download",
        tokens: [{ text: `↓ ${fmtNetRate(sample.netDownKbS)}`, color: "#f1f5f9" }],
      };
    }
    if (key === "up" && cfg.showNetUp && sample?.netUpKbS != null) {
      return {
        key,
        shortLabel: "Upload",
        tokens: [{ text: `↑ ${fmtNetRate(sample.netUpKbS)}`, color: "#cbd5e1" }],
      };
    }
    return null;
  };

  const buildFpsEntry = (key: string): OsdEntry | null => {
    if (key === "fps" && sample?.fps != null) {
      return {
        key,
        shortLabel: "FPS",
        tokens: [{ text: `${Math.round(sample.fps)} FPS`, color: "#34d399", bold: true }],
      };
    }
    if (key === "avg" && cfg.showFpsAvg && run.fpsAvg != null) {
      const val = Math.round(run.fpsAvg);
      return {
        key,
        shortLabel: "Avg FPS",
        tokens: [{ text: `${val}(Avg)`, color: "#6ee7b7" }],
        soloTokens: [{ text: `${val} FPS`, color: "#6ee7b7", bold: true }],
      };
    }
    if (key === "low1" && cfg.showFpsLow1 && run.fpsLow1 != null) {
      const val = Math.round(run.fpsLow1);
      return {
        key,
        shortLabel: "1% Low",
        tokens: [{ text: `${val}(1%)`, color: "#fbbf24" }],
        soloTokens: [{ text: `${val} FPS`, color: "#fbbf24" }],
      };
    }
    if (key === "low01" && cfg.showFpsLow01 && run.fpsLow01 != null) {
      const val = Math.round(run.fpsLow01);
      return {
        key,
        shortLabel: "0.1% Low",
        tokens: [{ text: `${val}(0.1%)`, color: "#fb923c" }],
        soloTokens: [{ text: `${val} FPS`, color: "#fb923c" }],
      };
    }
    if (key === "frametime" && cfg.showFpsFrametime && sample?.frametimeMs != null) {
      return {
        key,
        shortLabel: "Frametime",
        tokens: [{ text: `${sample.frametimeMs.toFixed(1)}ms`, color: "#e2e8f0" }],
      };
    }
    if (key === "latency" && cfg.showFpsLatency && sample?.displayLatencyMs != null) {
      const txt = `${sample.displayLatencyMs.toFixed(1)}ms`;
      return {
        key,
        shortLabel: "Latency",
        tokens: [{ text: `${txt}(Lat)`, color: "#38bdf8" }],
        soloTokens: [{ text: txt, color: "#38bdf8" }],
      };
    }
    if (
      key === "framegen" &&
      cfg.showFpsFramegen &&
      run.framegenTech &&
      !run.framegenTech.startsWith("LSFG")
    ) {
      const base = sample?.baseFps ?? run.baseFpsAvg;
      const cur = sample?.fps ?? run.fpsAvg;
      const text =
        base != null && cur != null
          ? `${run.framegenTech} ${Math.round(base)}→${Math.round(cur)}`
          : run.framegenTech;
      const soloText =
        base != null && cur != null
          ? `${run.framegenTech} ${Math.round(base)}→${Math.round(cur)} FPS`
          : run.framegenTech;
      return {
        key,
        shortLabel: "FrameGen",
        tokens: [{ text, color: "#22d3ee", bold: true }],
        soloTokens: [{ text: soloText, color: "#22d3ee", bold: true }],
      };
    }
    return null;
  };

  const bnStatus = classifyBottleneck(sample?.gpuBusyMs, sample?.frametimeMs);
  const makeBnPairTokens = (busy: number, ft: number): OsdToken[] => {
    const out: OsdToken[] = [];
    if (bnStatus) out.push({ text: bnStatus.label, color: bnStatus.color, bold: true });
    out.push({ text: `${busy.toFixed(1)}/${ft.toFixed(1)}ms`, color: "#f1f5f9" });
    return out;
  };
  const makeBnBusyTokens = (busy: number): OsdToken[] => {
    if (bnStatus) {
      return [
        { text: bnStatus.label, color: bnStatus.color, bold: true },
        { text: `${busy.toFixed(1)}ms`, color: "#f1f5f9" },
      ];
    }
    return [{ text: `${busy.toFixed(1)}ms`, color: "#fbbf24" }];
  };
  const makeBnFtTokens = (ft: number): OsdToken[] => [
    { text: `${ft.toFixed(1)}ms`, color: "#f1f5f9" },
  ];

  const buildLsfgEntry = (key: string): OsdEntry | null => {
    const isLsfgRun = Boolean(
      run.framegenTech?.startsWith("LSFG") || sample?.lsfgOutputFps != null || run.lsfgResolution,
    );
    if (!isLsfgRun) return null;
    if (key === "fps" && cfg.showLsfgFps) {
      const base = sample?.fps ?? run.fpsAvg;
      const out = sample?.lsfgOutputFps;
      if (base != null && out != null) {
        return {
          key,
          shortLabel: "LSFG FPS",
          tokens: [{ text: `${Math.round(base)}→${Math.round(out)} FPS`, color: "#34d399", bold: true }],
        };
      }
      if (run.framegenTech?.startsWith("LSFG")) {
        return {
          key,
          shortLabel: "LSFG FPS",
          tokens: [{ text: run.framegenTech, color: "#f472b6", bold: true }],
        };
      }
    }
    if (key === "res" && cfg.showLsfgRes && run.lsfgResolution) {
      return {
        key,
        shortLabel: "LSFG Res",
        tokens: [{ text: run.lsfgResolution, color: "#f1f5f9", bold: true }],
      };
    }
    return null;
  };

  for (const rowKey of getActiveOverlayRowOrder(cfg)) {
    if (rowKey === "playtime") continue;

    if (rowKey === "graph") {
      if (cfg.showFrametimeGraph) {
        const pts = recentFrametimes(samples, currentTime, 32);
        if (pts.length >= 2) {
          lines.push({ kind: "graph", points: pts });
        }
      }
      continue;
    }

    if (rowKey === "cpu" && cfg.showCpu) {
      const pushCoreRows = () => {
        if (
          !cfg.showCpuCores ||
          !sample?.cpuPerCoreUsage ||
          sample.cpuPerCoreUsage.length === 0
        ) {
          return;
        }
        const entries = formatPhysicalCoreEntries(
          sample.cpuPerCoreUsage,
          cpuTopology,
          fallbackCpuCores,
        );
        if (entries.length === 0) return;
        const hasSmt = entries.some((e) => e.text.includes("/"));
        const perRow = isVertical ? 2 : hasSmt && entries.length > 4 ? 3 : 4;
        const coresLabel = isVertical
          ? "CPU Cores"
          : `Cores (${entries.length}C/${sample.cpuPerCoreUsage.length}T)`;
        for (let idx = 0; idx < entries.length; idx += perRow) {
          const chunk = entries.slice(idx, idx + perRow);
          lines.push({
            kind: "metric",
            label: idx === 0 ? coresLabel : "",
            labelColor: "#38bdf8",
            isCoreGrid: true,
            coreCols: perRow,
            tokens: chunk.map((c) => ({
              text: c.text,
              color: c.maxPct >= 90 ? "#f87171" : c.maxPct >= 70 ? "#fbbf24" : "#f1f5f9",
            })),
          });
        }
      };

      if (isVertical) {
        const hasUsageRow =
          cfg.showCpuUsage &&
          cfg.verticalGroups.cpu.some((r) =>
            r.some((k) => k === "usage" && buildCpuEntry(k) !== null),
          );
        let cpuRowIdx = 0;
        for (const r of cfg.verticalGroups.cpu) {
          const hasCores = r.includes("cores");
          const entries = r
            .filter((k) => k !== "cores")
            .map(buildCpuEntry)
            .filter((x): x is OsdEntry => x !== null);
          if (entries.length > 0) {
            const first = entries[0];
            const isPrimary = hasUsageRow
              ? entries.some((e) => e.key === "usage")
              : cpuRowIdx === 0;
            const rowLabel = isPrimary ? cpuLabel : first.shortLabel;
            const toks: OsdToken[] = [];
            for (const e of entries) toks.push(...e.tokens);
            lines.push({ kind: "metric", label: rowLabel, labelColor: "#38bdf8", tokens: toks });
            cpuRowIdx += 1;
          }
          if (hasCores) {
            pushCoreRows();
          }
        }
      } else {
        const toks = cfg.metricOrders.cpu
          .map(buildCpuEntry)
          .filter((x): x is OsdEntry => x !== null)
          .flatMap((e) => e.tokens);
        if (toks.length > 0) {
          lines.push({ kind: "metric", label: cpuLabel, labelColor: "#38bdf8", tokens: toks });
        }
        pushCoreRows();
      }
    } else if (rowKey === "gpu" && cfg.showGpu) {
      if (isVertical) {
        const subRows = cfg.verticalGroups.gpu.map((r) =>
          r.map(buildGpuEntry).filter((x): x is OsdEntry => x !== null),
        );
        pushVerticalSubRows(lines, gpuLabel, "usage", "#f59e0b", subRows);
      } else {
        const toks = cfg.metricOrders.gpu
          .map(buildGpuEntry)
          .filter((x): x is OsdEntry => x !== null)
          .flatMap((e) => e.tokens);
        if (toks.length > 0) {
          lines.push({ kind: "metric", label: gpuLabel, labelColor: "#f59e0b", tokens: toks });
        }
      }
    } else if (rowKey === "ram" && cfg.showRam) {
      if (isVertical) {
        const subRows = cfg.verticalGroups.ram.map((r) =>
          r.map(buildRamEntry).filter((x): x is OsdEntry => x !== null),
        );
        // Show full RAM spec (e.g. "RAM DDR3 1866MHz") when combined on one line; "Game RAM" / "Sys RAM" when split
        pushVerticalSubRows(lines, null, null, "#a78bfa", subRows, ramSpecLabel);
      } else {
        const toks = cfg.metricOrders.ram
          .map(buildRamEntry)
          .filter((x): x is OsdEntry => x !== null)
          .flatMap((e) => e.tokens);
        if (toks.length > 0) {
          lines.push({ kind: "metric", label: ramSpecLabel, labelColor: "#a78bfa", tokens: toks });
        }
      }
    } else if (rowKey === "disk" && cfg.showDisk) {
      if (isVertical) {
        const subRows = cfg.verticalGroups.disk.map((r) =>
          r.map(buildDiskEntry).filter((x): x is OsdEntry => x !== null),
        );
        pushVerticalSubRows(lines, diskSpecLabel, "speed", "#2dd4bf", subRows);
      } else {
        const toks = cfg.metricOrders.disk
          .map(buildDiskEntry)
          .filter((x): x is OsdEntry => x !== null)
          .flatMap((e) => e.tokens);
        if (toks.length > 0) {
          lines.push({ kind: "metric", label: diskSpecLabel, labelColor: "#2dd4bf", tokens: toks });
        }
      }
    } else if (rowKey === "network" && cfg.showNetwork) {
      if (isVertical) {
        const subRows = cfg.verticalGroups.network.map((r) =>
          r.map(buildNetEntry).filter((x): x is OsdEntry => x !== null),
        );
        pushVerticalSubRows(lines, null, null, "#60a5fa", subRows, "Network");
      } else {
        const toks = cfg.metricOrders.network
          .map(buildNetEntry)
          .filter((x): x is OsdEntry => x !== null)
          .flatMap((e) => e.tokens);
        if (toks.length > 0) {
          lines.push({ kind: "metric", label: "Network", labelColor: "#60a5fa", tokens: toks });
        }
      }
    } else if (rowKey === "fps" && cfg.showFps) {
      if (isVertical) {
        const subRows = cfg.verticalGroups.fps.map((r) =>
          r.map(buildFpsEntry).filter((x): x is OsdEntry => x !== null),
        );
        pushVerticalSubRows(lines, fpsRowLabel, "fps", "#34d399", subRows);
      } else {
        const entries = ["fps", ...cfg.metricOrders.fps]
          .map(buildFpsEntry)
          .filter((x): x is OsdEntry => x !== null);
        const toks = entries.flatMap((e) => e.tokens);
        if (toks.length > 0) {
          lines.push({ kind: "metric", label: fpsRowLabel, labelColor: "#34d399", tokens: toks });
        }
      }
    } else if (rowKey === "bottleneck" && cfg.showBottleneck) {
      const busyVal = cfg.showBottleneckBusy ? (sample?.gpuBusyMs ?? null) : null;
      const ftVal = cfg.showBottleneckFrametime ? (sample?.frametimeMs ?? null) : null;
      if (isVertical) {
        for (const r of cfg.verticalGroups.bottleneck) {
          const rowBusy = r.includes("busy") ? busyVal : null;
          const rowFt = r.includes("frametime") ? ftVal : null;
          if (rowBusy != null && rowFt != null) {
            lines.push({
              kind: "metric",
              label: "Bottleneck",
              labelColor: "#fb923c",
              tokens: makeBnPairTokens(rowBusy, rowFt),
            });
          } else if (rowBusy != null) {
            lines.push({
              kind: "metric",
              label: "GPU Busy",
              labelColor: "#fb923c",
              tokens: makeBnBusyTokens(rowBusy),
            });
          } else if (rowFt != null) {
            lines.push({
              kind: "metric",
              label: "Frametime",
              labelColor: "#fb923c",
              tokens: makeBnFtTokens(rowFt),
            });
          }
        }
      } else {
        const toks =
          busyVal != null && ftVal != null
            ? makeBnPairTokens(busyVal, ftVal)
            : busyVal != null
              ? makeBnBusyTokens(busyVal)
              : ftVal != null
                ? makeBnFtTokens(ftVal)
                : [];
        if (toks.length > 0) {
          lines.push({ kind: "metric", label: "Bottleneck", labelColor: "#fb923c", tokens: toks });
        }
      }
    } else if (rowKey === "lsfg" && cfg.showLsfg) {
      if (isVertical) {
        const subRows = cfg.verticalGroups.lsfg.map((r) =>
          r.map(buildLsfgEntry).filter((x): x is OsdEntry => x !== null),
        );
        pushVerticalSubRows(lines, "LSFG", "fps", "#f472b6", subRows);
      } else {
        const toks = cfg.metricOrders.lsfg
          .map(buildLsfgEntry)
          .filter((x): x is OsdEntry => x !== null)
          .flatMap((e) => e.tokens);
        if (toks.length > 0) {
          lines.push({ kind: "metric", label: "LSFG", labelColor: "#f472b6", tokens: toks });
        }
      }
    }
  }

  return lines;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawFramedVideo(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  paneX: number,
  paneY: number,
  paneW: number,
  paneH: number,
  framing: VideoFraming,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(paneX, paneY, paneW, paneH);
  ctx.clip();

  ctx.fillStyle = "#080b10";
  ctx.fillRect(paneX, paneY, paneW, paneH);

  if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const coverScale = Math.max(paneW / vw, paneH / vh);
    const zoom = Math.max(1, Math.min(3, framing.zoom));
    const scaledW = vw * coverScale * zoom;
    const scaledH = vh * coverScale * zoom;
    const maxShiftX = Math.max(0, (scaledW - paneW) / 2);
    const maxShiftY = Math.max(0, (scaledH - paneH) / 2);
    const dx = (paneW - scaledW) / 2 - framing.panX * maxShiftX;
    const dy = (paneH - scaledH) / 2 - framing.panY * maxShiftY;
    ctx.drawImage(video, paneX + dx, paneY + dy, scaledW, scaledH);
  }
  ctx.restore();
}

function drawOsdBox(
  ctx: CanvasRenderingContext2D,
  paneX: number,
  paneY: number,
  paneW: number,
  paneH: number,
  pos: HudPosition,
  badge: string,
  accentColor: string,
  runLabel: string,
  run: BenchmarkRecord,
  samples: BenchmarkSamplePoint[],
  currentTime: number,
  osd: CompareOsdState,
  scaleFactor: number,
  hardware?: HardwareInfo | null,
  diskLabel?: string | null,
) {
  if (!osd.enabled) return;
  const cfg = osd.overlay;
  const lines = buildOsdLines(run, samples, currentTime, cfg, hardware, diskLabel);
  if (lines.length === 0 && !osd.showRunBadge) return;

  const isVertical = cfg.layout === "vertical";
  const fontPx = Math.max(10, Math.round(cfg.fontSize * scaleFactor));
  const lineH = Math.round(fontPx * 1.38);
  const padX = Math.round(fontPx * 0.72);
  const padY = Math.round(fontPx * 0.52);
  const fontStack = `"${cfg.fontFamily}", Consolas, monospace`;

  ctx.save();
  ctx.font = `700 ${fontPx}px ${fontStack}`;

  let labelColW = Math.round(fontPx * 4.2);
  for (const ln of lines) {
    if (ln.kind === "metric") {
      const w = ctx.measureText(ln.label).width;
      if (w + fontPx * 0.7 > labelColW) labelColW = w + fontPx * 0.7;
    }
  }
  const colonW = isVertical ? ctx.measureText(": ").width : Math.round(fontPx * 0.45);

  let maxRowW = 0;
  const badgePrefix = osd.showAbPrefix ? `${badge}  ` : "";
  if (osd.showRunBadge) {
    maxRowW = Math.max(
      maxRowW,
      ctx.measureText(`${badgePrefix}${runLabel}`).width + fontPx * 1.1,
    );
  }

  let totalContentH = osd.showRunBadge ? lineH + 4 : 0;
  const graphH = Math.round(fontPx * 2.0);
  const coreColGap = Math.max(8, Math.round(fontPx * 0.65));
  let maxCoreCellW = 0;
  for (const ln of lines) {
    if (ln.kind === "metric" && ln.isCoreGrid) {
      ctx.font = `500 ${fontPx}px ${fontStack}`;
      for (const tok of ln.tokens) {
        maxCoreCellW = Math.max(maxCoreCellW, ctx.measureText(tok.text).width);
      }
    }
  }

  for (const ln of lines) {
    if (ln.kind === "graph") {
      totalContentH += graphH + 6;
    } else if (ln.isCoreGrid && ln.tokens.length > 0) {
      const n = ln.tokens.length;
      const w = labelColW + colonW + n * maxCoreCellW + Math.max(0, n - 1) * coreColGap;
      maxRowW = Math.max(maxRowW, w);
      totalContentH += lineH;
    } else {
      let w = labelColW + colonW;
      for (const tok of ln.tokens) {
        ctx.font = `${tok.bold ? "700" : "500"} ${fontPx}px ${fontStack}`;
        w += ctx.measureText(`${tok.text} `).width;
      }
      maxRowW = Math.max(maxRowW, w);
      totalContentH += lineH;
    }
  }

  const boxW = Math.min(
    paneW - 10,
    Math.max(Math.round(fontPx * 11), Math.ceil(maxRowW + padX * 2)),
  );
  const boxH = padY * 2 + totalContentH;

  const bx = paneX + Math.max(5, Math.min(paneW - boxW - 5, (pos.xPct / 100) * paneW));
  const by = paneY + Math.max(5, Math.min(paneH - boxH - 5, (pos.yPct / 100) * paneH));

  ctx.globalAlpha = Math.max(0.15, Math.min(1, cfg.opacity / 100));

  if (cfg.showBackground) {
    roundRectPath(ctx, bx, by, boxW, boxH, Math.round(7 * scaleFactor));
    ctx.fillStyle = "rgba(8, 12, 18, 0.78)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = Math.max(1, scaleFactor);
    ctx.stroke();
  }

  ctx.textBaseline = "top";
  const drawOutlinedText = (text: string, x: number, y: number, color: string) => {
    if (!cfg.showBackground) {
      ctx.save();
      ctx.strokeStyle = "rgba(0, 0, 0, 0.94)";
      ctx.lineWidth = Math.max(2.6, Math.round(fontPx * 0.22));
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.strokeText(text, x, y);
      ctx.restore();
    }
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  };

  let cy = by + padY;

  if (osd.showRunBadge) {
    ctx.font = `700 ${Math.round(fontPx * 0.96)}px ${fontStack}`;
    let tx = bx + padX;
    if (!cfg.showBackground) {
      ctx.fillStyle = "rgba(0,0,0,0.85)";
      ctx.fillRect(
        tx - 1,
        cy + Math.round(fontPx * 0.12) - 1,
        Math.max(3, Math.round(3 * scaleFactor)) + 2,
        Math.round(fontPx * 0.9) + 2,
      );
    }
    ctx.fillStyle = accentColor;
    ctx.fillRect(
      tx,
      cy + Math.round(fontPx * 0.12),
      Math.max(3, Math.round(3 * scaleFactor)),
      Math.round(fontPx * 0.9),
    );
    tx += Math.round(fontPx * 0.55);
    if (osd.showAbPrefix) {
      drawOutlinedText(badge, tx, cy, accentColor);
      tx += fontPx * 1.1;
    }
    const maxTitleW = Math.max(40, bx + boxW - padX - tx);
    let title = runLabel;
    while (title.length > 4 && ctx.measureText(title).width > maxTitleW) {
      title = `${title.slice(0, -2)}…`;
    }
    drawOutlinedText(title, tx, cy, "#f1f5f9");
    cy += lineH + 4;
  }

  for (const ln of lines) {
    if (ln.kind === "graph") {
      const gx = bx + padX;
      const gy = cy + 3;
      const gw = boxW - padX * 2;
      ctx.fillStyle = "rgba(15, 23, 42, 0.55)";
      ctx.fillRect(gx, gy, gw, graphH);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = 1;
      ctx.strokeRect(gx, gy, gw, graphH);

      const maxFt = Math.max(33.3, ...ln.points);
      ctx.beginPath();
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = Math.max(1.5, 1.5 * scaleFactor);
      ln.points.forEach((ft, idx) => {
        const px = gx + (idx / Math.max(1, ln.points.length - 1)) * gw;
        const py = gy + graphH - Math.min(1, ft / maxFt) * (graphH - 4) - 2;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      cy += graphH + 6;
    } else {
      let cx = bx + padX;
      ctx.font = `700 ${fontPx}px ${fontStack}`;
      if (ln.label.length > 0) {
        drawOutlinedText(ln.label, cx, cy, ln.labelColor);
      }
      cx += labelColW;

      if (isVertical && ln.label.length > 0) {
        drawOutlinedText(":", cx, cy, "rgba(203, 213, 225, 0.9)");
      }
      cx += colonW;

      if (ln.isCoreGrid) {
        const valX = cx;
        ln.tokens.forEach((tok, idx) => {
          ctx.font = `${tok.bold ? "700" : "500"} ${fontPx}px ${fontStack}`;
          drawOutlinedText(tok.text, valX + idx * (maxCoreCellW + coreColGap), cy, tok.color);
        });
      } else {
        for (const tok of ln.tokens) {
          ctx.font = `${tok.bold ? "700" : "500"} ${fontPx}px ${fontStack}`;
          drawOutlinedText(tok.text, cx, cy, tok.color);
          cx += ctx.measureText(`${tok.text} `).width;
        }
      }
      cy += lineH;
    }
  }

  ctx.restore();
}

function drawBottomBanner(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  banner: CompareBannerConfig,
  scaleFactor: number,
) {
  if (!banner.enabled) return;
  const title = banner.title.trim();
  const subtitle = banner.subtitle.trim();
  if (!title && !subtitle) return;

  ctx.save();
  const titlePx = Math.round(24 * scaleFactor);
  const subPx = Math.round(14 * scaleFactor);
  const padX = Math.round(28 * scaleFactor);
  const padY = Math.round(10 * scaleFactor);
  const accentW = Math.max(4, Math.round(5 * scaleFactor));

  ctx.font = `700 ${titlePx}px "Segoe UI", Inter, sans-serif`;
  const titleW = title ? ctx.measureText(title).width : 0;
  ctx.font = `500 ${subPx}px "Segoe UI", Inter, sans-serif`;
  const subW = subtitle ? ctx.measureText(subtitle).width : 0;

  const boxW = Math.min(
    width - Math.round(48 * scaleFactor),
    Math.max(titleW, subW) + padX * 2 + accentW * 2,
  );
  const boxH =
    padY * 2 +
    (title ? Math.round(titlePx * 1.18) : 0) +
    (subtitle ? Math.round(subPx * 1.25) : 0) +
    (title && subtitle ? Math.round(3 * scaleFactor) : 0);

  const bx = Math.round((width - boxW) / 2);
  const by = height - boxH - Math.round(14 * scaleFactor);

  // Dark translucent plate with crisp red/rose side bars (YouTube benchmark style)
  ctx.fillStyle = "rgba(8, 10, 14, 0.86)";
  ctx.fillRect(bx, by, boxW, boxH);
  ctx.fillStyle = "#ef4444";
  ctx.fillRect(bx, by, accentW, boxH);
  ctx.fillRect(bx + boxW - accentW, by, accentW, boxH);

  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  let cy = by + padY;
  if (title) {
    ctx.font = `700 ${titlePx}px "Segoe UI", Inter, sans-serif`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(title, width / 2, cy, boxW - padX * 2);
    cy += Math.round(titlePx * 1.18) + Math.round(3 * scaleFactor);
  }
  if (subtitle) {
    ctx.font = `500 ${subPx}px "Segoe UI", Inter, sans-serif`;
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(subtitle, width / 2, cy, boxW - padX * 2);
  }
  ctx.restore();
}

export interface ComposeRunFrame {
  video: HTMLVideoElement | null;
  run: BenchmarkRecord;
  samples: BenchmarkSamplePoint[];
  label: string;
  framing: VideoFraming;
  hudPos: HudPosition;
  sampleTime: number;
  diskLabel?: string | null;
}

export interface ComposeFrameParams {
  items: ComposeRunFrame[];
  layout: VideoCompareLayout;
  wipePct: number;
  osdState: CompareOsdState;
  banner: CompareBannerConfig;
  hardware?: HardwareInfo | null;
}

export function drawComparisonFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  p: ComposeFrameParams,
) {
  const n = p.items.length;
  if (n === 0) return;
  const scaleFactor = height / 720;
  const osdScale = n >= 3 && p.layout === "side-by-side" ? scaleFactor * 0.86 : scaleFactor;
  ctx.clearRect(0, 0, width, height);

  if (p.layout === "wipe" && n === 2) {
    const wipeX = Math.round((p.wipePct / 100) * width);
    drawFramedVideo(ctx, p.items[1].video, 0, 0, width, height, p.items[1].framing);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, wipeX, height);
    ctx.clip();
    drawFramedVideo(ctx, p.items[0].video, 0, 0, width, height, p.items[0].framing);
    ctx.restore();

    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fillRect(wipeX - 1, 0, 2, height);

    for (let i = 0; i < 2; i += 1) {
      const it = p.items[i];
      drawOsdBox(
        ctx,
        0,
        0,
        width,
        height,
        it.hudPos,
        RUN_BADGES[i] ?? `${i + 1}`,
        RUN_ACCENT_COLORS[i] ?? "#10b981",
        it.label,
        it.run,
        it.samples,
        it.sampleTime,
        p.osdState,
        scaleFactor,
        p.hardware,
        it.diskLabel,
      );
    }
  } else if (p.layout === "grid" && n === 4) {
    const halfW = Math.floor(width / 2);
    const halfH = Math.floor(height / 2);
    const rects = [
      [0, 0, halfW, halfH],
      [halfW, 0, width - halfW, halfH],
      [0, halfH, halfW, height - halfH],
      [halfW, halfH, width - halfW, height - halfH],
    ];
    for (let i = 0; i < 4; i += 1) {
      const [rx, ry, rw, rh] = rects[i];
      const it = p.items[i];
      drawFramedVideo(ctx, it.video, rx, ry, rw, rh, it.framing);
      drawOsdBox(
        ctx,
        rx,
        ry,
        rw,
        rh,
        it.hudPos,
        RUN_BADGES[i] ?? `${i + 1}`,
        RUN_ACCENT_COLORS[i] ?? "#10b981",
        it.label,
        it.run,
        it.samples,
        it.sampleTime,
        p.osdState,
        scaleFactor * 0.72,
        p.hardware,
        it.diskLabel,
      );
    }
    ctx.fillStyle = "rgba(255,255,255,0.28)";
    ctx.fillRect(halfW - 1, 0, 2, height);
    ctx.fillRect(0, halfH - 1, width, 2);
  } else {
    // N-column vertical split (2, 3, or 4 columns)
    const colW = Math.floor(width / n);
    for (let i = 0; i < n; i += 1) {
      const rx = i * colW;
      const rw = i === n - 1 ? width - rx : colW;
      const it = p.items[i];
      drawFramedVideo(ctx, it.video, rx, 0, rw, height, it.framing);
      drawOsdBox(
        ctx,
        rx,
        0,
        rw,
        height,
        it.hudPos,
        RUN_BADGES[i] ?? `${i + 1}`,
        RUN_ACCENT_COLORS[i] ?? "#10b981",
        it.label,
        it.run,
        it.samples,
        it.sampleTime,
        p.osdState,
        osdScale,
        p.hardware,
        it.diskLabel,
      );
      if (i > 0) {
        ctx.fillStyle = "rgba(255,255,255,0.32)";
        ctx.fillRect(rx - 1, 0, 2, height);
      }
    }
  }

  drawBottomBanner(ctx, width, height, p.banner, scaleFactor);

  ctx.save();
  ctx.font = `600 ${Math.round(11 * scaleFactor)}px "IBM Plex Mono", Consolas, monospace`;
  ctx.fillStyle = "rgba(255,255,255,0.42)";
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillText(
    "In Game Tracker",
    width - Math.round(12 * scaleFactor),
    height - Math.round(8 * scaleFactor),
  );
  ctx.restore();
}

export function pickSupportedVideoFormat(): { mimeType: string; ext: "mp4" | "webm" } {
  const candidates: { mimeType: string; ext: "mp4" | "webm" }[] = [
    { mimeType: "video/mp4;codecs=avc1.640028,mp4a.40.2", ext: "mp4" },
    { mimeType: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" },
    { mimeType: "video/mp4;codecs=avc1", ext: "mp4" },
    { mimeType: "video/mp4", ext: "mp4" },
    { mimeType: "video/webm;codecs=vp9,opus", ext: "webm" },
    { mimeType: "video/webm;codecs=vp9", ext: "webm" },
    { mimeType: "video/webm;codecs=vp8,opus", ext: "webm" },
    { mimeType: "video/webm", ext: "webm" },
  ];
  if (typeof MediaRecorder !== "undefined") {
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    }
  }
  return { mimeType: "video/webm", ext: "webm" };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read video chunk"));
    reader.readAsDataURL(blob);
  });
}

export interface ExportVideoOptions {
  preset: ExportVideoPreset;
  audioSource: AudioSource;
  exportStart: number;
  exportEnd: number;
  offsets: number[];
  defaultFilename: string;
  getFrameParams: (sampleTimes: number[]) => ComposeFrameParams;
  onProgress: (elapsedSec: number, totalSec: number) => void;
  abortSignal: AbortSignal;
}

export async function exportComparisonVideo(opts: ExportVideoOptions): Promise<string | null> {
  const { mimeType, ext } = pickSupportedVideoFormat();
  const destPath = await pickVideoExportPath(`${opts.defaultFilename}.${ext}`, ext);
  if (!destPath) return null;

  const width = opts.preset === "720p60" ? 1280 : 1920;
  const height = opts.preset === "720p60" ? 720 : 1080;
  const fps = opts.preset === "1080p30" ? 30 : 60;
  const bitrate = opts.preset === "1080p60" ? 16_000_000 : 10_000_000;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  const startT = Math.max(0, opts.exportStart);
  const endT = Math.max(startT + 0.5, opts.exportEnd);
  const clipDuration = endT - startT;

  const initialTimes = opts.offsets.map((off) => off + startT);
  const initial = opts.getFrameParams(initialTimes);
  const videos = initial.items.map((it) => it.video);
  const primaryIdx = videos.findIndex((v) => v !== null);
  if (primaryIdx === -1) throw new Error("No video available to export");
  const primary = videos[primaryIdx]!;
  const primaryOffset = opts.offsets[primaryIdx] ?? 0;

  const prevRates = videos.map((v) => v?.playbackRate ?? 1);
  const prevMuted = videos.map((v) => v?.muted ?? true);

  videos.forEach((v, i) => {
    if (!v) return;
    v.pause();
    v.playbackRate = 1;
    const t = (opts.offsets[i] ?? 0) + startT;
    v.currentTime = Math.min(t, Math.max(0, (v.duration || Infinity) - 0.05));
    v.muted = opts.audioSource !== i;
  });

  await new Promise((r) => setTimeout(r, 220));

  const stream = canvas.captureStream(fps);

  if (typeof opts.audioSource === "number") {
    const audioEl = videos[opts.audioSource];
    if (audioEl) {
      try {
        const captureStreamFn = (
          audioEl as HTMLVideoElement & { captureStream?: () => MediaStream }
        ).captureStream;
        if (typeof captureStreamFn === "function") {
          const mediaStream = captureStreamFn.call(audioEl);
          for (const track of mediaStream.getAudioTracks()) {
            stream.addTrack(track);
          }
        }
      } catch {
        // Proceed with video-only export
      }
    }
  }

  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: bitrate,
  });

  let writeChain = Promise.resolve();
  let chunkIndex = 0;
  let writeError: unknown = null;

  recorder.ondataavailable = (ev) => {
    if (!ev.data || ev.data.size === 0) return;
    const isAppend = chunkIndex > 0;
    chunkIndex += 1;
    const blob = ev.data;
    writeChain = writeChain.then(async () => {
      try {
        const b64 = await blobToBase64(blob);
        await saveVideoExportChunk(destPath, b64, isAppend);
      } catch (e) {
        writeError = e;
      }
    });
  };

  const stopPromise = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  recorder.start(1000);
  videos.forEach((v) => {
    if (v) void v.play().catch(() => {});
  });

  let rafId = 0;

  await new Promise<void>((resolve) => {
    const step = () => {
      if (opts.abortSignal.aborted || writeError) {
        resolve();
        return;
      }
      const timelineT = Math.max(startT, (primary.currentTime || 0) - primaryOffset);
      const targets = opts.offsets.map((off) => off + timelineT);

      videos.forEach((v, i) => {
        if (!v || i === primaryIdx) return;
        const tgt = targets[i];
        if (Math.abs(v.currentTime - tgt) > 0.14 && tgt < (v.duration || Infinity)) {
          v.currentTime = tgt;
        }
      });

      drawComparisonFrame(ctx, width, height, opts.getFrameParams(targets));
      const elapsed = Math.max(0, Math.min(clipDuration, timelineT - startT));
      opts.onProgress(elapsed, clipDuration);

      const reachedEnd = timelineT >= endT - 0.04;
      const allEnded = videos.every(
        (v, i) => !v || v.ended || targets[i] >= (v.duration || Infinity) - 0.05,
      );
      if (reachedEnd || allEnded) {
        resolve();
        return;
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  });

  cancelAnimationFrame(rafId);
  videos.forEach((v, i) => {
    if (!v) return;
    v.pause();
    v.playbackRate = prevRates[i];
    v.muted = prevMuted[i];
  });
  if (recorder.state !== "inactive") {
    recorder.stop();
  }
  await stopPromise;
  await writeChain;

  if (opts.abortSignal.aborted) {
    return null;
  }
  if (writeError) {
    throw writeError;
  }
  return destPath;
}
