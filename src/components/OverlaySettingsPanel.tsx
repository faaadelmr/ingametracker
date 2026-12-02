import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, FolderOpen, RotateCcw, Trophy } from "lucide-react";
import {
  DEFAULT_OVERLAY_CONFIG,
  detectHardware,
  enableCpuTempService,
  getOverlayConfig,
  HardwareInfo,
  onOverlayConfigUpdated,
  OverlayConfig,
  PermissionStatus,
  pickVideoSaveDir,
  saveOverlayConfig,
  SensorReading,
  setCelebrationPreview,
  setOverlayPreview,
} from "../lib/tauri";
import ShortcutText from "./ShortcutText";

const INLINE_WAVE_MS = [
  11.1, 10.9, 11.2, 11.4, 10.8, 11.0, 11.3, 12.1,
  11.2, 10.9, 10.7, 11.1, 11.5, 11.2, 10.8, 11.0,
  11.6, 13.8, 11.9, 11.0, 10.9, 11.2, 11.1, 10.8,
  11.3, 11.5, 11.0, 10.9, 11.1, 11.4, 10.7, 10.9,
  11.2, 12.4, 17.6, 13.2, 11.3, 11.0, 10.8, 11.1,
  11.4, 11.0, 10.9, 11.2, 11.1, 10.8, 11.3, 11.0,
];

export interface OverlaySettingsPanelProps {
  perms: PermissionStatus | null;
  liveSensors: SensorReading | null;
  onPermsChange: (next: PermissionStatus) => void;
}

export default function OverlaySettingsPanel({
  perms,
  liveSensors,
  onPermsChange,
}: OverlaySettingsPanelProps) {
  const { t } = useTranslation();
  const [config, setConfig] = useState<OverlayConfig>(DEFAULT_OVERLAY_CONFIG);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [durationDraft, setDurationDraft] = useState<string>(
    String(DEFAULT_OVERLAY_CONFIG.benchmarkDurationS),
  );
  const [bitrateDraft, setBitrateDraft] = useState<string>(
    String(DEFAULT_OVERLAY_CONFIG.benchmarkVideoBitrateMbps),
  );
  const [previewing, setPreviewing] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  const [waveTick, setWaveTick] = useState(0);
  const [enablingCpu, setEnablingCpu] = useState(false);
  const [cpuEnableError, setCpuEnableError] = useState<string | null>(null);

  useEffect(() => {
    getOverlayConfig().then((cfg) => {
      setConfig(cfg);
      setDurationDraft(String(cfg.benchmarkDurationS || 60));
      setBitrateDraft(String(cfg.benchmarkVideoBitrateMbps || 24));
    });
    detectHardware()
      .then((snap) => setHardware(snap?.live ?? null))
      .catch(() => { });
    let unlistenCfg: (() => void) | undefined;
    onOverlayConfigUpdated((updated) => {
      setConfig(updated);
      setDurationDraft(String(updated.benchmarkDurationS || 60));
      setBitrateDraft(String(updated.benchmarkVideoBitrateMbps || 24));
    }).then((fn) => {
      unlistenCfg = fn;
    });
    return () => {
      unlistenCfg?.();
      setOverlayPreview(false);
      setCelebrationPreview(false);
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setWaveTick((n) => (n + 1) % INLINE_WAVE_MS.length);
    }, 800);
    return () => clearInterval(timer);
  }, []);

  async function update(patch: Partial<OverlayConfig>) {
    const next = { ...config, ...patch };
    setConfig(next);
    if (patch.benchmarkDurationS !== undefined) {
      setDurationDraft(String(patch.benchmarkDurationS));
    }
    if (patch.benchmarkVideoBitrateMbps !== undefined) {
      setBitrateDraft(String(patch.benchmarkVideoBitrateMbps));
    }
    await saveOverlayConfig(next);
  }

  function commitBenchmarkDuration(raw: string) {
    const parsed = parseInt(raw, 10);
    const clamped = Number.isFinite(parsed)
      ? Math.min(3600, Math.max(5, parsed))
      : config.benchmarkDurationS || 60;
    setDurationDraft(String(clamped));
    if (clamped !== config.benchmarkDurationS) {
      update({ benchmarkDurationS: clamped });
    }
  }

  function commitVideoBitrate(raw: string) {
    const parsed = parseInt(raw, 10);
    const clamped = Number.isFinite(parsed)
      ? Math.min(120, Math.max(4, parsed))
      : config.benchmarkVideoBitrateMbps || 24;
    setBitrateDraft(String(clamped));
    if (clamped !== config.benchmarkVideoBitrateMbps) {
      update({ benchmarkVideoBitrateMbps: clamped });
    }
  }

  async function togglePreview() {
    const next = !previewing;
    setPreviewing(next);
    await setOverlayPreview(next);
  }

  async function toggleCelebratePreview() {
    const next = !celebrating;
    setCelebrating(next);
    await setCelebrationPreview(next);
  }

  const cpuHelperOff = Boolean(
    perms !== null &&
    (!perms.cpuSensorEnabled || (!perms.isElevated && !perms.sensorPipeActive)),
  );
  const cpuTempUnavailable = Boolean(
    cpuHelperOff || (liveSensors !== null && liveSensors.cpuTemp == null),
  );
  const showCpuHelperBanner = Boolean(config.showCpu && config.showCpuTemp && cpuHelperOff);

  async function handleEnableCpuTemp() {
    setEnablingCpu(true);
    setCpuEnableError(null);
    try {
      const updated = await enableCpuTempService();
      onPermsChange(updated);
    } catch (err) {
      setCpuEnableError(String(err));
    } finally {
      setEnablingCpu(false);
    }
  }

  return (
    <section className="igt-panel space-y-5 p-5">
      {/* Header + Action Preview Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-sm font-semibold">{t("overlay.title")}</h2>
          <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
            {t("overlay.subtitle")}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleCelebratePreview}
            className={
              celebrating
                ? "inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-[var(--signal-gpu)]"
                : "igt-btn-secondary"
            }
          >
            <Trophy className="h-3.5 w-3.5" />
            {celebrating ? t("overlay.stopCelebrate") : t("overlay.previewCelebrate")}
          </button>
          <button
            type="button"
            onClick={togglePreview}
            className={
              previewing
                ? "inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)]"
                : "igt-btn-secondary"
            }
          >
            <Eye className="h-3.5 w-3.5" />
            {previewing ? t("overlay.stopPreview") : t("overlay.preview")}
          </button>
        </div>
      </div>

      {/* Block 1: Master Activation, Shortcuts & Quick Presets */}
      <div className="igt-well divide-y divide-[var(--border-subtle)] overflow-hidden">
        <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-[var(--surface-elevated)]/35">
          <div className="min-w-0">
            <div className="text-xs font-semibold">{t("overlay.enable")}</div>
            <div className="mt-1 flex flex-wrap items-center gap-y-1 text-[11px] text-[var(--ink-secondary)]">
              <ShortcutText text={t("overlay.hotkeyHint")} />
            </div>
          </div>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => update({ enabled: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-emerald-500"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2.5 bg-[var(--surface-elevated)]/25 px-4 py-2.5">
          <span className="text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.presetsLabel")}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                update({
                  playtimeMode: "both",
                  showCpu: true,
                  showCpuUsage: true,
                  showCpuTemp: true,
                  showCpuClock: true,
                  showCpuPower: true,
                  showCpuCores: false,
                  showGpu: true,
                  showGpuUsage: true,
                  showGpuTemp: true,
                  showGpuVram: true,
                  showGpuClock: true,
                  showGpuPower: true,
                  showRam: true,
                  showRamGame: true,
                  showRamSystem: true,
                  showFps: true,
                  showFpsLow1: true,
                  showFpsLow01: false,
                  showFpsFrametime: true,
                  showFrametimeGraph: true,
                })
              }
              className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${config.playtimeMode !== "off"
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
            >
              {t("overlay.presetGamer")}
            </button>
            <button
              type="button"
              onClick={() =>
                update({
                  playtimeMode: "off",
                  showCpu: true,
                  showCpuUsage: true,
                  showCpuTemp: true,
                  showCpuClock: true,
                  showCpuPower: true,
                  showCpuCores: false,
                  showGpu: true,
                  showGpuUsage: true,
                  showGpuTemp: true,
                  showGpuVram: true,
                  showGpuClock: true,
                  showGpuPower: true,
                  showRam: true,
                  showRamGame: true,
                  showRamSystem: true,
                  showFps: true,
                  showFpsLow1: true,
                  showFpsLow01: true,
                  showFpsFrametime: true,
                  showFrametimeGraph: true,
                })
              }
              className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${config.playtimeMode === "off"
                ? "border-sky-500/40 bg-sky-500/15 text-[var(--signal-cpu)]"
                : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
            >
              {t("overlay.presetReviewer")}
            </button>
          </div>
        </div>
      </div>

      {/* Block 2: Benchmark Duration & Gameplay Video Recorder */}
      <div className="igt-well divide-y divide-[var(--border-subtle)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <label
            htmlFor="overlay-benchmark-duration"
            className="text-xs font-semibold"
          >
            {t("overlay.benchmarkDuration")}
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative w-24">
              <input
                id="overlay-benchmark-duration"
                type="number"
                min={5}
                max={3600}
                step={5}
                value={durationDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setDurationDraft(raw);
                  const n = parseInt(raw, 10);
                  if (Number.isFinite(n) && n >= 5 && n <= 3600) {
                    const next = { ...config, benchmarkDurationS: n };
                    setConfig(next);
                    saveOverlayConfig(next);
                  }
                }}
                onBlur={() => commitBenchmarkDuration(durationDraft)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    commitBenchmarkDuration(durationDraft);
                  }
                }}
                className="igt-input w-full py-1.5 pl-2.5 pr-9 text-right font-mono text-xs"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--ink-muted)]">
                sec
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {[30, 60, 120, 300].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => update({ benchmarkDurationS: preset })}
                  className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-semibold transition-colors ${config.benchmarkDurationS === preset
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                    : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                >
                  {preset}s
                </button>
              ))}
            </div>
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-[var(--surface-elevated)]/35">
          <div className="min-w-0">
            <div className="text-xs font-semibold">{t("overlay.recordVideo")}</div>
            <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
              {t("overlay.recordVideoHint")}
            </div>
          </div>
          <input
            type="checkbox"
            checked={Boolean(config.recordBenchmarkVideo)}
            onChange={(e) => update({ recordBenchmarkVideo: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-emerald-500"
          />
        </label>

        {Boolean(config.recordBenchmarkVideo) && (
          <div className="space-y-3 bg-[var(--surface-elevated)]/20 px-4 py-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t("overlay.videoCodec")}
                </label>
                <select
                  value={config.benchmarkVideoCodec || "h264"}
                  onChange={(e) =>
                    update({ benchmarkVideoCodec: e.target.value as "h264" | "h265" })
                  }
                  className="igt-select w-full min-w-0 px-3 py-1.5 text-xs"
                >
                  <option value="h264">{t("overlay.videoCodecH264")}</option>
                  <option value="h265">{t("overlay.videoCodecH265")}</option>
                </select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t("overlay.videoFps")}
                </label>
                <select
                  value={config.benchmarkVideoFps || 60}
                  onChange={(e) =>
                    update({ benchmarkVideoFps: (Number(e.target.value) === 30 ? 30 : 60) as 30 | 60 })
                  }
                  className="igt-select w-full min-w-0 px-3 py-1.5 text-xs"
                >
                  <option value={60}>60 FPS</option>
                  <option value={30}>30 FPS</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                {t("overlay.videoBitrate")}
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="relative min-w-[116px] flex-1">
                  <input
                    type="number"
                    min={4}
                    max={120}
                    step={2}
                    value={bitrateDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setBitrateDraft(raw);
                      const n = parseInt(raw, 10);
                      if (Number.isFinite(n) && n >= 4 && n <= 120) {
                        const next = { ...config, benchmarkVideoBitrateMbps: n };
                        setConfig(next);
                        saveOverlayConfig(next);
                      }
                    }}
                    onBlur={() => commitVideoBitrate(bitrateDraft)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        commitVideoBitrate(bitrateDraft);
                      }
                    }}
                    className="igt-input w-full py-1.5 pl-3 pr-12 font-mono text-xs"
                  />
                  <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--ink-muted)]">
                    Mbps
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {[12, 20, 30, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => update({ benchmarkVideoBitrateMbps: preset })}
                      className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-semibold transition-colors ${(config.benchmarkVideoBitrateMbps || 24) === preset
                        ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                        : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                    >
                      {preset}M
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                {t("overlay.videoDir")}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={config.benchmarkVideoDir || ""}
                  onChange={(e) => update({ benchmarkVideoDir: e.target.value })}
                  placeholder={t("overlay.videoDirDefault")}
                  className="igt-input min-w-0 flex-1 px-3 py-1.5 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await pickVideoSaveDir();
                    if (picked) {
                      update({ benchmarkVideoDir: picked });
                    }
                  }}
                  className="igt-btn-secondary shrink-0"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  {t("library.browse")}
                </button>
                {config.benchmarkVideoDir && (
                  <button
                    type="button"
                    onClick={() => update({ benchmarkVideoDir: "" })}
                    className="igt-btn-secondary shrink-0"
                    title={t("overlay.videoDirReset")}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t("overlay.videoDirReset")}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Block 3: Custom hardware display labels */}
      <div className="igt-well grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label
            htmlFor="overlay-custom-gpu"
            className="block text-xs font-medium text-[var(--ink-secondary)]"
          >
            {t("overlay.customGpuLabel")}
          </label>
          <input
            id="overlay-custom-gpu"
            type="text"
            value={config.customGpuLabel}
            onChange={(e) => update({ customGpuLabel: e.target.value })}
            placeholder={t("overlay.autoPlaceholder")}
            className="igt-input w-full px-3 py-1.5 font-mono text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <label
            htmlFor="overlay-custom-cpu"
            className="block text-xs font-medium text-[var(--ink-secondary)]"
          >
            {t("overlay.customCpuLabel")}
          </label>
          <input
            id="overlay-custom-cpu"
            type="text"
            value={config.customCpuLabel}
            onChange={(e) => update({ customCpuLabel: e.target.value })}
            placeholder={t("overlay.autoPlaceholder")}
            className="igt-input w-full px-3 py-1.5 font-mono text-xs"
          />
        </div>
      </div>

      {/* Granular per-row metric checkboxes + Full-width Live Preview below */}
      <div className="space-y-5 border-t border-[var(--border-subtle)] pt-4">
        <div className="flex flex-col gap-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="igt-label">{t("overlay.metricsTitle")}</span>
            <div className="flex items-center gap-2">
              <label
                htmlFor="overlay-opacity-slider"
                className="text-[11px] font-medium text-[var(--ink-secondary)]"
              >
                {t("overlay.opacity")}
              </label>
              <input
                id="overlay-opacity-slider"
                type="range"
                min={15}
                max={100}
                step={1}
                value={Math.min(100, Math.max(15, config.opacity ?? 100))}
                onChange={(e) => update({ opacity: Number(e.target.value) })}
                className="h-1.5 w-24 cursor-pointer accent-emerald-500 sm:w-28"
              />
              <span className="w-8 text-right font-mono text-[11px] font-semibold tabular-nums text-[var(--ink-primary)]">
                {Math.min(100, Math.max(15, config.opacity ?? 100))}%
              </span>
            </div>
          </div>

          <div className="igt-well divide-y divide-[var(--border-subtle)] overflow-hidden">
            {(
              [
                {
                  id: "cpu",
                  label: "CPU",
                  color: "var(--signal-cpu)",
                  enabled: config.showCpu,
                  onToggle: (v: boolean) => update({ showCpu: v }),
                  chips: [
                    {
                      label: "Usage %",
                      checked: config.showCpuUsage,
                      unavailable: liveSensors !== null && liveSensors.cpuUsage == null,
                      onChange: (v: boolean) => update({ showCpuUsage: v }),
                    },
                    {
                      label: "Temp °C",
                      checked: config.showCpuTemp,
                      unavailable: cpuTempUnavailable,
                      title: cpuHelperOff ? t("overlay.cpuTempMissingService") : undefined,
                      onChange: (v: boolean) => update({ showCpuTemp: v }),
                    },
                    {
                      label: "Clock MHz",
                      checked: config.showCpuClock,
                      unavailable: liveSensors !== null && liveSensors.cpuClockMhz == null,
                      onChange: (v: boolean) => update({ showCpuClock: v }),
                    },
                    {
                      label: "Power W",
                      checked: config.showCpuPower,
                      unavailable: liveSensors !== null && liveSensors.cpuPowerW == null,
                      onChange: (v: boolean) => update({ showCpuPower: v }),
                    },
                    {
                      label: "Cores / Threads",
                      checked: config.showCpuCores,
                      unavailable:
                        liveSensors !== null &&
                        (!liveSensors.cpuPerCoreUsage || liveSensors.cpuPerCoreUsage.length === 0),
                      onChange: (v: boolean) => update({ showCpuCores: v }),
                    },
                  ],
                },
                {
                  id: "gpu",
                  label: "GPU",
                  color: "var(--signal-gpu)",
                  enabled: config.showGpu,
                  onToggle: (v: boolean) => update({ showGpu: v }),
                  chips: [
                    {
                      label: "Usage %",
                      checked: config.showGpuUsage,
                      unavailable: liveSensors !== null && liveSensors.gpuUsage == null,
                      onChange: (v: boolean) => update({ showGpuUsage: v }),
                    },
                    {
                      label: "Temp °C",
                      checked: config.showGpuTemp,
                      unavailable: liveSensors !== null && liveSensors.gpuTemp == null,
                      onChange: (v: boolean) => update({ showGpuTemp: v }),
                    },
                    {
                      label: "VRAM",
                      checked: config.showGpuVram,
                      unavailable: liveSensors !== null && liveSensors.vramUsedMb == null,
                      onChange: (v: boolean) => update({ showGpuVram: v }),
                    },
                    {
                      label: "Clock MHz",
                      checked: config.showGpuClock,
                      unavailable: liveSensors !== null && liveSensors.gpuClockMhz == null,
                      onChange: (v: boolean) => update({ showGpuClock: v }),
                    },
                    {
                      label: "Power W",
                      checked: config.showGpuPower,
                      unavailable: liveSensors !== null && liveSensors.gpuPowerW == null,
                      onChange: (v: boolean) => update({ showGpuPower: v }),
                    },
                  ],
                },
                {
                  id: "ram",
                  label: "RAM",
                  color: "var(--signal-ram)",
                  enabled: config.showRam,
                  onToggle: (v: boolean) => update({ showRam: v }),
                  chips: [
                    { label: "Game RAM", checked: config.showRamGame, onChange: (v: boolean) => update({ showRamGame: v }) },
                    {
                      label: "System RAM",
                      checked: config.showRamSystem,
                      unavailable: liveSensors !== null && liveSensors.ramUsedMb == null,
                      onChange: (v: boolean) => update({ showRamSystem: v }),
                    },
                  ],
                },
                {
                  id: "fps",
                  label: "FPS",
                  color: "var(--accent-ink)",
                  enabled: config.showFps,
                  onToggle: (v: boolean) => update({ showFps: v }),
                  chips: [
                    { label: "1% Low", checked: config.showFpsLow1, onChange: (v: boolean) => update({ showFpsLow1: v }) },
                    { label: "0.1% Low", checked: config.showFpsLow01, onChange: (v: boolean) => update({ showFpsLow01: v }) },
                    { label: "Frametime ms", checked: config.showFpsFrametime, onChange: (v: boolean) => update({ showFpsFrametime: v }) },
                  ],
                },
              ] as const
            ).map((row) => (
              <div
                key={row.id}
                className="grid grid-cols-1 gap-1.5 px-3 py-1.5 sm:grid-cols-[72px_minmax(0,1fr)] sm:items-center"
              >
                <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold select-none">
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    onChange={(e) => row.onToggle(e.target.checked)}
                    className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
                  />
                  <span
                    className="inline-flex items-center gap-1.5"
                    style={{ color: row.color }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: row.color }}
                      aria-hidden="true"
                    />
                    {row.label}
                  </span>
                </label>

                <div
                  className={`flex flex-wrap gap-1.5 transition-opacity ${!row.enabled ? "pointer-events-none opacity-40" : ""
                    }`}
                >
                  {row.chips.map((chip) => {
                    const chipUnavailable = Boolean("unavailable" in chip && chip.unavailable);
                    const chipTitle = "title" in chip ? chip.title : undefined;
                    return (
                      <MetricChip
                        key={chip.label}
                        label={chip.label}
                        checked={chip.checked && !chipUnavailable}
                        disabled={!row.enabled || chipUnavailable}
                        title={
                          chipUnavailable ? (chipTitle ?? t("overlay.sensorNotDetected")) : undefined
                        }
                        onChange={chip.onChange}
                      />
                    );
                  })}
                </div>
              </div>
            ))}

            {/* Playtime display & Visual extras compactly in bottom row */}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--surface-elevated)]/25 px-3 py-1.5">
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[72px_minmax(0,1fr)] sm:items-center">
                <span className="font-semibold text-[var(--ink-secondary)]">
                  {t("overlay.playtimeRow")}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    aria-label={t("overlay.playtimeMode")}
                    value={config.playtimeMode}
                    onChange={(e) =>
                      update({ playtimeMode: e.target.value as OverlayConfig["playtimeMode"] })
                    }
                    className="igt-select px-2 py-0.5 text-[11px]"
                  >
                    <option value="both">{t("overlay.ptBoth")}</option>
                    <option value="today">{t("overlay.ptToday")}</option>
                    <option value="all_time">{t("overlay.ptAllTime")}</option>
                    <option value="off">{t("overlay.ptOff")}</option>
                  </select>
                  <select
                    aria-label={t("overlay.playtimeScope")}
                    value={config.playtimeScope}
                    disabled={config.playtimeMode === "off"}
                    onChange={(e) =>
                      update({ playtimeScope: e.target.value as OverlayConfig["playtimeScope"] })
                    }
                    className={`igt-select px-2 py-0.5 text-[11px] ${
                      config.playtimeMode === "off" ? "pointer-events-none opacity-40" : ""
                    }`}
                  >
                    <option value="game">{t("overlay.scopeGame")}</option>
                    <option value="all">{t("overlay.scopeAll")}</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <MetricChip
                  label={t("overlay.background")}
                  checked={config.showBackground}
                  onChange={(v) => update({ showBackground: v })}
                />
                <MetricChip
                  label={t("overlay.miniGraph")}
                  checked={config.showFrametimeGraph}
                  onChange={(v) => update({ showFrametimeGraph: v })}
                />
              </div>
            </div>
          </div>

          {showCpuHelperBanner && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-[var(--signal-gpu)]">
                  {perms?.isElevated || perms?.canInstallSensorService
                    ? t("overlay.cpuTempMissingService")
                    : t("overlay.cpuTempMissingPortable")}
                </p>
                {cpuEnableError && (
                  <p className="text-[11px] text-[var(--signal-danger)]">{cpuEnableError}</p>
                )}
              </div>
              {(perms?.isElevated || perms?.canInstallSensorService) && (
                <button
                  type="button"
                  disabled={enablingCpu}
                  onClick={handleEnableCpuTemp}
                  className="igt-btn-primary shrink-0"
                >
                  {perms?.isElevated
                    ? t("systemPerms.enableCpuSimple")
                    : t("systemPerms.enableCpuService")}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Inline Live Preview & Drag Positioning */}
        <InlineOverlayPreview
          config={config}
          hardware={hardware}
          waveTick={waveTick}
          cpuTempUnavailable={cpuTempUnavailable}
          onFontFamilyChange={(fontFamily) => update({ fontFamily })}
          onHudSizeChange={(fontSize) => update({ fontSize })}
          onPositionCommit={(position, offsetX, offsetY) =>
            update({ position, offsetX, offsetY })
          }
          onOffsetChange={(offsetX, offsetY) => update({ offsetX, offsetY })}
        />
      </div>
    </section>
  );
}

function parseVirtualResolution(res?: string): { vw: number; vh: number } {
  if (res) {
    const m = res.match(/(\d+)\s*[x×]\s*(\d+)/i);
    if (m) {
      const w = parseInt(m[1], 10);
      const h = parseInt(m[2], 10);
      if (w >= 800 && h >= 600) return { vw: w, vh: h };
    }
  }
  return { vw: 1920, vh: 1080 };
}

let measureCanvasCtx: CanvasRenderingContext2D | null = null;
function measureCharWidthPx(fontName: string, fontPx: number): number {
  if (typeof document === "undefined") return Math.max(7, Math.round(fontPx * 0.56));
  if (!measureCanvasCtx) {
    measureCanvasCtx = document.createElement("canvas").getContext("2d");
  }
  if (!measureCanvasCtx) return Math.max(7, Math.round(fontPx * 0.56));
  measureCanvasCtx.font = `600 ${fontPx}px "${fontName}", "Segoe UI", sans-serif`;
  return Math.max(7, Math.round(measureCanvasCtx.measureText("0").width));
}

function snapBoxToCorner(
  areaW: number,
  areaH: number,
  x: number,
  y: number,
  boxW: number,
  boxH: number,
): {
  position: OverlayConfig["position"];
  cx: number;
  cy: number;
} {
  const maxX = Math.max(0, areaW - boxW);
  const maxY = Math.max(0, areaH - boxH);
  const cx = Math.max(0, Math.min(maxX, x));
  const cy = Math.max(0, Math.min(maxY, y));
  const rightHalf = cx + boxW / 2 > areaW / 2;
  const bottomHalf = cy + boxH / 2 > areaH / 2;
  const position: OverlayConfig["position"] =
    !rightHalf && !bottomHalf
      ? "top-left"
      : rightHalf && !bottomHalf
        ? "top-right"
        : !rightHalf && bottomHalf
          ? "bottom-left"
          : "bottom-right";
  return { position, cx, cy };
}

function MetricChip({
  label,
  checked,
  disabled = false,
  title,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  title?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors select-none focus-within:ring-1 focus-within:ring-[var(--accent)] ${
        disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
      } ${
        checked
          ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--ink-primary)]"
          : "border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
        }`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="h-3 w-3 shrink-0 accent-emerald-500"
      />
      <span>{label}</span>
    </label>
  );
}

function cornerLabelKey(position: OverlayConfig["position"]): string {
  switch (position) {
    case "top-right":
      return "overlay.posTopRight";
    case "bottom-left":
      return "overlay.posBottomLeft";
    case "bottom-right":
      return "overlay.posBottomRight";
    default:
      return "overlay.posTopLeft";
  }
}

function InlineOverlayPreview({
  config,
  hardware,
  waveTick,
  cpuTempUnavailable,
  onFontFamilyChange,
  onHudSizeChange,
  onPositionCommit,
  onOffsetChange,
}: {
  config: OverlayConfig;
  hardware: HardwareInfo | null;
  waveTick: number;
  cpuTempUnavailable: boolean;
  onFontFamilyChange: (fontFamily: string) => void;
  onHudSizeChange: (fontSize: number) => void;
  onPositionCommit: (
    position: OverlayConfig["position"],
    offsetX: number,
    offsetY: number,
  ) => void;
  onOffsetChange: (offsetX: number, offsetY: number) => void;
}) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const hudRef = useRef<HTMLDivElement | null>(null);
  const { vw: virtualW, vh: virtualH } = parseVirtualResolution(hardware?.resolution);
  const [canvasSize, setCanvasSize] = useState({ w: 720, h: Math.round((720 * virtualH) / virtualW) });
  const [nativeHudSize, setNativeHudSize] = useState({ w: 320, h: 140 });
  const [dragPos, setDragPos] = useState<{
    x: number;
    y: number;
    position: OverlayConfig["position"];
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const dragOrigin = useRef<{
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
  } | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      if (canvasRef.current) {
        setCanvasSize({
          w: Math.max(240, canvasRef.current.clientWidth),
          h: Math.max(120, canvasRef.current.clientHeight),
        });
      }
      if (hudRef.current) {
        setNativeHudSize({
          w: Math.max(120, hudRef.current.offsetWidth),
          h: Math.max(36, hudRef.current.offsetHeight),
        });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (canvasRef.current) ro.observe(canvasRef.current);
    if (hudRef.current) ro.observe(hudRef.current);
    return () => ro.disconnect();
  }, [config, hardware]);

  const scaleX = canvasSize.w / virtualW;
  const scaleY = canvasSize.h / virtualH;
  const hudScale = scaleX;
  const scaledHudW = nativeHudSize.w * hudScale;
  const scaledHudH = nativeHudSize.h * hudScale;

  const rawLeft =
    config.position === "top-right" || config.position === "bottom-right"
      ? canvasSize.w - scaledHudW - config.offsetX * scaleX
      : config.offsetX * scaleX;
  const rawTop =
    config.position === "bottom-left" || config.position === "bottom-right"
      ? canvasSize.h - scaledHudH - config.offsetY * scaleY
      : config.offsetY * scaleY;

  const clampedX = Math.max(0, Math.min(Math.max(0, canvasSize.w - scaledHudW), rawLeft));
  const clampedY = Math.max(0, Math.min(Math.max(0, canvasSize.h - scaledHudH), rawTop));

  const renderX = dragPos ? dragPos.x : clampedX;
  const renderY = dragPos ? dragPos.y : clampedY;

  function computeOffsetsFromCanvas(x: number, y: number) {
    const snapped = snapBoxToCorner(canvasSize.w, canvasSize.h, x, y, scaledHudW, scaledHudH);
    const ox =
      snapped.position === "top-right" || snapped.position === "bottom-right"
        ? Math.round((canvasSize.w - (snapped.cx + scaledHudW)) / scaleX)
        : Math.round(snapped.cx / scaleX);
    const oy =
      snapped.position === "bottom-left" || snapped.position === "bottom-right"
        ? Math.round((canvasSize.h - (snapped.cy + scaledHudH)) / scaleY)
        : Math.round(snapped.cy / scaleY);
    return {
      x: snapped.cx,
      y: snapped.cy,
      position: snapped.position,
      offsetX: Math.max(0, ox),
      offsetY: Math.max(0, oy),
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragOrigin.current = {
      startX: e.clientX,
      startY: e.clientY,
      baseX: clampedX,
      baseY: clampedY,
    };
    setDragPos(computeOffsetsFromCanvas(clampedX, clampedY));
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragOrigin.current) return;
    const nextX = dragOrigin.current.baseX + (e.clientX - dragOrigin.current.startX);
    const nextY = dragOrigin.current.baseY + (e.clientY - dragOrigin.current.startY);
    setDragPos(computeOffsetsFromCanvas(nextX, nextY));
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragOrigin.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const final = computeOffsetsFromCanvas(
      dragOrigin.current.baseX + (e.clientX - dragOrigin.current.startX),
      dragOrigin.current.baseY + (e.clientY - dragOrigin.current.startY),
    );
    dragOrigin.current = null;
    setDragPos(null);
    onPositionCommit(final.position, final.offsetX, final.offsetY);
  }

  const cpuLabel =
    config.customCpuLabel.trim() || hardware?.cpuShortName || "CPU";
  const gpuLabel =
    config.customGpuLabel.trim() || hardware?.primaryGpuShortName || "GPU";
  const ramLabel = hardware?.ramShortLabel?.trim() || "RAM";
  const gpuVramText =
    hardware?.primaryGpuVramMb && hardware.primaryGpuVramMb >= 512
      ? `2089/${hardware.primaryGpuVramMb}MB`
      : "4820MB";
  const ramTotalGb =
    hardware?.ramTotalMb && hardware.ramTotalMb > 0
      ? Math.round(hardware.ramTotalMb / 1024)
      : 32;
  const cpuCoresLabel =
    hardware?.cpuCores && hardware?.cpuThreads
      ? `Cores (${hardware.cpuCores}C/${hardware.cpuThreads}T)`
      : "Cores";

  const waveWindow = 28;
  const samples = Array.from({ length: waveWindow }, (_, i) =>
    INLINE_WAVE_MS[(waveTick + i) % INLINE_WAVE_MS.length],
  );
  const curFt = samples[samples.length - 1] ?? 11.1;
  const curFps = Math.round(1000 / curFt);
  const peakFt = Math.max(...samples);
  const low1 = peakFt > 16 ? 73 : 76;
  const low01 = peakFt > 16 ? 59 : 63;

  // Match native Win32 renderer (native_overlay.rs) 1:1 physical pixel geometry:
  // font_px = clamp(10, 24) + 2, line_h = font_px * 1.42, span_gap = max(7, font_px / 2),
  // min_content_w = char_w * 40, plus 13px horizontal padding each side.
  const activeFontName = config.fontFamily || "Segoe UI";
  const nativeFontPx = Math.min(24, Math.max(10, Math.round(config.fontSize || 13))) + 2;
  const nativeLineH = Math.round(nativeFontPx * 1.42);
  const spanGapPx = Math.max(7, Math.floor(nativeFontPx / 2));
  const charW = measureCharWidthPx(activeFontName, nativeFontPx);
  const minCardWidthPx = Math.max(268, charW * 40 + 26);
  const fontFamily = `"${activeFontName}", "Segoe UI", sans-serif`;

  const showTodayRow = config.playtimeMode === "both" || config.playtimeMode === "today";
  const showAllRow = config.playtimeMode === "both" || config.playtimeMode === "all_time";
  const hasHwRows = config.showCpu || config.showGpu || config.showRam;

  const hasAnyRow =
    hasHwRows ||
    config.showFps ||
    showTodayRow ||
    showAllRow ||
    config.showFrametimeGraph;

  const svgW = 242;
  const svgH = 34;
  const pts = samples
    .map((ms, idx) => {
      const x = (idx / (samples.length - 1)) * svgW;
      const y = svgH - Math.min(1, Math.max(0.05, ms / 24)) * (svgH - 6) - 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const target60Y = (svgH - (16.67 / 24) * (svgH - 6) - 3).toFixed(1);

  const activePosition = dragPos ? dragPos.position : config.position;
  const activeOffsetX = dragPos ? dragPos.offsetX : config.offsetX;
  const activeOffsetY = dragPos ? dragPos.offsetY : config.offsetY;
  const cornerLabel = t(cornerLabelKey(activePosition));
  const dragBadgePos =
    activePosition === "bottom-right" ? "bottom-2.5 left-2.5" : "bottom-2.5 right-2.5";
  const stageMaxWidthPx = Math.round(440 * (virtualW / virtualH));
  const clampedFontSize = Math.min(24, Math.max(10, Math.round(config.fontSize || 13)));

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.deltaY === 0) return;
      e.preventDefault();
      const next = Math.min(24, Math.max(10, clampedFontSize + (e.deltaY < 0 ? 1 : -1)));
      if (next !== clampedFontSize) {
        onHudSizeChange(next);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [clampedFontSize, onHudSizeChange]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="igt-label">{t("overlay.inlinePreview")}</span>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="overlay-font-family"
              className="text-[11px] font-medium text-[var(--ink-secondary)]"
            >
              {t("overlay.fontFamily")}
            </label>
            <select
              id="overlay-font-family"
              value={config.fontFamily || "Segoe UI"}
              onChange={(e) => onFontFamilyChange(e.target.value)}
              className="igt-select px-2 py-0.5 text-[11px]"
            >
              <option value="Segoe UI">Segoe UI</option>
              <option value="Bahnschrift">Bahnschrift</option>
              <option value="Consolas">Consolas</option>
              <option value="Cascadia Mono">Cascadia Mono</option>
              <option value="Arial">Arial</option>
              <option value="Calibri">Calibri</option>
              <option value="Tahoma">Tahoma</option>
              <option value="Verdana">Verdana</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label
              htmlFor="overlay-hud-size-slider"
              className="text-[11px] font-medium text-[var(--ink-secondary)]"
            >
              {t("overlay.fontSize")}
            </label>
            <input
              id="overlay-hud-size-slider"
              type="range"
              min={10}
              max={24}
              step={1}
              value={clampedFontSize}
              onChange={(e) => onHudSizeChange(Number(e.target.value))}
              className="h-1.5 w-24 cursor-pointer accent-emerald-500 sm:w-28"
            />
            <span className="w-8 text-right font-mono text-[11px] font-semibold tabular-nums text-[var(--ink-primary)]">
              {clampedFontSize}px
            </span>
          </div>
        </div>
      </div>

      <div className="igt-well overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] bg-[#06090f] p-2.5 sm:p-3.5">
          <div
            ref={canvasRef}
            className="relative mx-auto w-full overflow-hidden rounded border border-white/10 bg-[#090d14] select-none shadow-inner"
            style={{
              aspectRatio: `${virtualW} / ${virtualH}`,
              maxWidth: `${stageMaxWidthPx}px`,
              backgroundImage:
                "linear-gradient(to right, rgba(148,163,184,0.055) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.055) 1px, transparent 1px)",
              backgroundSize: "25% 25%",
            }}
          >
            {/* Center crosshair guide while dragging */}
            {dragPos && (
              <>
                <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-emerald-400/25" />
                <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-emerald-400/25" />
              </>
            )}

            <div
              ref={hudRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{
                left: `${renderX}px`,
                top: `${renderY}px`,
                transform: `scale(${hudScale})`,
                transformOrigin: "top left",
                fontFamily,
                fontSize: `${nativeFontPx}px`,
                lineHeight: `${nativeLineH}px`,
                minWidth: `${minCardWidthPx}px`,
                padding: "10px 13px",
                borderRadius: "10px",
                opacity: Math.min(1, Math.max(0.15, (config.opacity ?? 100) / 100)),
              }}
              className={`absolute whitespace-nowrap cursor-grab transition-shadow active:cursor-grabbing ${config.showBackground
                ? "border border-white/15 bg-[#0d1117]/92 shadow-lg"
                : "border border-dashed border-white/25 bg-transparent"
                } ${dragPos ? "ring-2 ring-emerald-400/70" : "hover:ring-1 hover:ring-white/35"}`}
            >
              {!hasAnyRow ? (
                <span className="text-[13px] text-slate-400">
                  {t("overlay.noMetricsSelected")}
                </span>
              ) : (
                <div className="grid grid-cols-[minmax(70px,auto)_1fr] items-baseline gap-x-[15px] tabular-nums">
                  {config.showCpu && (
                    <>
                      <span className="font-bold text-[#38bdf8]">{cpuLabel}</span>
                      <span
                        className="inline-flex items-baseline font-semibold text-slate-100"
                        style={{ columnGap: `${spanGapPx}px` }}
                      >
                        {config.showCpuUsage && <span>38%</span>}
                        {config.showCpuTemp &&
                          (cpuTempUnavailable ? (
                            <span className="text-slate-400">--°C</span>
                          ) : (
                            <span>54°C</span>
                          ))}
                        {config.showCpuClock && (
                          <span className="text-slate-400">4250MHz</span>
                        )}
                        {config.showCpuPower && (
                          <span className="text-[#fbbf24]">58W</span>
                        )}
                      </span>
                      {config.showCpuCores && (
                        <>
                          <span className="font-bold text-[#38bdf8]/85">
                            {cpuCoresLabel}
                          </span>
                          <span
                            className="inline-flex items-baseline font-semibold text-slate-300"
                            style={{ columnGap: `${spanGapPx}px` }}
                          >
                            <span>C1:42/36%</span>
                            <span>C2:51/44%</span>
                            <span>C3:39/33%</span>
                          </span>
                        </>
                      )}
                    </>
                  )}

                  {config.showGpu && (
                    <>
                      <span className="font-bold text-[#f59e0b]">{gpuLabel}</span>
                      <span
                        className="inline-flex items-baseline font-semibold text-slate-100"
                        style={{ columnGap: `${spanGapPx}px` }}
                      >
                        {config.showGpuUsage && <span>96%</span>}
                        {config.showGpuTemp && <span>66°C</span>}
                        {config.showGpuVram && <span>{gpuVramText}</span>}
                        {config.showGpuClock && (
                          <span className="text-slate-400">1890MHz</span>
                        )}
                        {config.showGpuPower && (
                          <span className="text-[#fbbf24]">114W</span>
                        )}
                      </span>
                    </>
                  )}

                  {config.showRam && (
                    <>
                      <span className="font-bold text-[#a78bfa]">{ramLabel}</span>
                      <span
                        className="inline-flex items-baseline font-semibold text-slate-100"
                        style={{ columnGap: `${spanGapPx}px` }}
                      >
                        {config.showRamGame && <span>1086MB</span>}
                        {config.showRamSystem && (
                          <span className="text-slate-400">
                            {config.showRamGame
                              ? `(11.8/${ramTotalGb}GB)`
                              : `11.8/${ramTotalGb}GB`}
                          </span>
                        )}
                      </span>
                    </>
                  )}

                  {hasHwRows && (config.showFps || showTodayRow || showAllRow) && (
                    <div className="col-span-2 my-[4px] h-px bg-white/10" aria-hidden="true" />
                  )}

                  {config.showFps && (
                    <>
                      <span className="font-bold text-slate-100">
                        {config.playtimeScope === "all" ? "All Games" : "Sample Game"}
                      </span>
                      <span
                        className="inline-flex items-baseline"
                        style={{ columnGap: `${spanGapPx}px` }}
                      >
                        <span className="font-bold text-[#38bdf8]">D3D12</span>
                        <span className="font-bold text-[#34d399]">{curFps} FPS</span>
                        {config.showFpsLow1 && (
                          <span className="font-semibold text-[#fbbf24]">{low1}(1%)</span>
                        )}
                        {config.showFpsLow01 && (
                          <span className="font-semibold text-[#fb923c]">{low01}(0.1%)</span>
                        )}
                        {config.showFpsFrametime && (
                          <span className="font-semibold text-slate-400">
                            {curFt.toFixed(1)}ms
                          </span>
                        )}
                      </span>
                    </>
                  )}

                  {showTodayRow && (
                    <>
                      <span className="font-bold text-slate-400">Today</span>
                      <span className="font-semibold text-slate-100">10M 41S</span>
                    </>
                  )}

                  {showAllRow && (
                    <>
                      <span className="font-bold text-slate-400">All Time</span>
                      <span className="font-semibold text-slate-100">1H 39M 53S</span>
                    </>
                  )}

                  {config.showFrametimeGraph && (
                    <div className="col-span-2 pt-[8px]">
                      <svg
                        viewBox={`0 0 ${svgW} ${svgH}`}
                        className="h-[34px] w-full rounded border border-white/10 bg-[#070a10]/80"
                        preserveAspectRatio="none"
                        aria-hidden="true"
                      >
                        <line
                          x1="0"
                          y1={target60Y}
                          x2={svgW}
                          y2={target60Y}
                          stroke="rgba(148,163,184,0.28)"
                          strokeDasharray="4 4"
                          strokeWidth="1"
                        />
                        <polyline
                          fill="none"
                          stroke="#34d399"
                          strokeWidth="1.5"
                          strokeLinejoin="round"
                          points={pts}
                        />
                      </svg>
                    </div>
                  )}
                </div>
              )}
            </div>

            {dragPos && (
              <div
                className={`pointer-events-none absolute ${dragBadgePos} rounded border border-emerald-400/35 bg-black/80 px-2 py-0.5 font-mono text-[10px] text-emerald-300`}
              >
                {cornerLabel} · X {dragPos.offsetX}px · Y {dragPos.offsetY}px
              </div>
            )}
          </div>
        </div>

        <div className="space-y-2 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1 text-[11px]">
              <span className="font-medium text-[var(--ink-primary)]">{cornerLabel}</span>
              <span className="text-[var(--ink-muted)]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono text-[10.5px] text-[var(--ink-secondary)]">
                {virtualW}×{virtualH}
              </span>
              <span className="text-[var(--ink-muted)]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono text-[10.5px] text-[var(--ink-secondary)]">
                HUD {Math.round(nativeHudSize.w)}×{Math.round(nativeHudSize.h)}px
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-[var(--ink-secondary)]">
              <label className="flex items-center gap-1">
                <span className="font-mono text-[10.5px] font-semibold">X</span>
                <input
                  type="number"
                  min={0}
                  max={virtualW}
                  value={activeOffsetX}
                  onChange={(e) =>
                    onOffsetChange(
                      Math.max(0, Math.round(Number(e.target.value) || 0)),
                      config.offsetY,
                    )
                  }
                  className="igt-input w-14 px-1.5 py-0.5 text-right font-mono text-[11px]"
                />
              </label>
              <label className="flex items-center gap-1">
                <span className="font-mono text-[10.5px] font-semibold">Y</span>
                <input
                  type="number"
                  min={0}
                  max={virtualH}
                  value={activeOffsetY}
                  onChange={(e) =>
                    onOffsetChange(
                      config.offsetX,
                      Math.max(0, Math.round(Number(e.target.value) || 0)),
                    )
                  }
                  className="igt-input w-14 px-1.5 py-0.5 text-right font-mono text-[11px]"
                />
              </label>
              <button
                type="button"
                onClick={() => onOffsetChange(16, 16)}
                className="igt-btn-secondary !px-2 !py-1 text-[11px]"
                title={`${t("overlay.resetPosition")} (16, 16)`}
              >
                <RotateCcw className="h-3 w-3" />
                {t("overlay.resetPosition")}
              </button>
            </div>
          </div>

          <div className="border-t border-[var(--border-subtle)] pt-2 text-[11px] leading-snug text-[var(--ink-secondary)]">
            <ShortcutText text={t("overlay.inlineDragHint")} />
          </div>
        </div>
      </div>
    </div>
  );
}
