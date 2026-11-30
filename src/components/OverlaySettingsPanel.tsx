import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, FolderOpen, RotateCcw, Trophy } from "lucide-react";
import {
  DEFAULT_OVERLAY_CONFIG,
  detectHardware,
  getOverlayConfig,
  HardwareInfo,
  onOverlayConfigUpdated,
  OverlayConfig,
  pickVideoSaveDir,
  saveOverlayConfig,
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

export default function OverlaySettingsPanel() {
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
  const [showInlinePreview, setShowInlinePreview] = useState(true);
  const [waveTick, setWaveTick] = useState(0);

  useEffect(() => {
    getOverlayConfig().then((cfg) => {
      setConfig(cfg);
      setDurationDraft(String(cfg.benchmarkDurationS || 60));
      setBitrateDraft(String(cfg.benchmarkVideoBitrateMbps || 24));
    });
    detectHardware()
      .then((snap) => setHardware(snap?.live ?? null))
      .catch(() => {});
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
    if (!showInlinePreview) return;
    const timer = setInterval(() => {
      setWaveTick((n) => (n + 1) % INLINE_WAVE_MS.length);
    }, 800);
    return () => clearInterval(timer);
  }, [showInlinePreview]);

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

  return (
    <section className="igt-panel space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("overlay.title")}</h2>
        <div className="flex flex-wrap items-center gap-2">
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

      <p className="text-xs text-[var(--ink-secondary)]">{t("overlay.subtitle")}</p>

      {/* Quick Presets */}
      <div className="igt-well flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <span className="text-xs font-medium text-[var(--ink-secondary)]">
          {t("overlay.presetsLabel")}
        </span>
        <div className="flex flex-wrap items-center gap-2">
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
            className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              config.playtimeMode !== "off"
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
            className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              config.playtimeMode === "off"
                ? "border-sky-500/40 bg-sky-500/15 text-[var(--signal-cpu)]"
                : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            }`}
          >
            {t("overlay.presetReviewer")}
          </button>
        </div>
      </div>

      {/* Enable toggle */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium">{t("overlay.enable")}</div>
          <div className="mt-1 flex flex-wrap items-center gap-y-1 text-[11px] text-[var(--ink-secondary)]">
            <ShortcutText text={t("overlay.hotkeyHint")} />
          </div>
        </div>
        <input
          type="checkbox"
          checked={config.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
          className="h-4 w-4 accent-emerald-500"
        />
      </div>

      {/* Position, typography & benchmark duration */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.position")}
          </label>
          <select
            value={config.position}
            onChange={(e) => update({ position: e.target.value as OverlayConfig["position"] })}
            className="igt-select w-full px-3 py-1.5 text-xs"
          >
            <option value="top-left">{t("overlay.posTopLeft")}</option>
            <option value="top-right">{t("overlay.posTopRight")}</option>
            <option value="bottom-left">{t("overlay.posBottomLeft")}</option>
            <option value="bottom-right">{t("overlay.posBottomRight")}</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.fontFamily")}
          </label>
          <select
            value={config.fontFamily || "Segoe UI"}
            onChange={(e) => update({ fontFamily: e.target.value })}
            className="igt-select w-full px-3 py-1.5 text-xs"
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

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.fontSize")}
          </label>
          <input
            type="number"
            min={10}
            max={20}
            value={config.fontSize}
            onChange={(e) =>
              update({ fontSize: Math.min(20, Math.max(10, Number(e.target.value) || 13)) })
            }
            className="igt-input w-full px-3 py-1.5 font-mono text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.benchmarkDuration")}
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative min-w-[96px] flex-1">
              <input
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
                className="igt-input w-full py-1.5 pl-3 pr-9 font-mono text-xs"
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
                  className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-semibold transition-colors ${
                    config.benchmarkDurationS === preset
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
      </div>

      {/* Benchmark hardware video recorder */}
      <div className="igt-well space-y-3 p-4">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs font-semibold">{t("overlay.recordVideo")}</div>
            <div className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
              {t("overlay.recordVideoHint")}
            </div>
          </div>
          <input
            type="checkbox"
            checked={Boolean(config.recordBenchmarkVideo)}
            onChange={(e) => update({ recordBenchmarkVideo: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-emerald-500"
          />
        </div>

        <div
          className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${
            !config.recordBenchmarkVideo ? "pointer-events-none opacity-45" : ""
          }`}
        >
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

        {/* Manual target bitrate input (same pattern as Benchmark duration) */}
        <div
          className={`space-y-1.5 ${
            !config.recordBenchmarkVideo ? "pointer-events-none opacity-45" : ""
          }`}
        >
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
                  className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-semibold transition-colors ${
                    (config.benchmarkVideoBitrateMbps || 24) === preset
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

        {/* Custom video output folder */}
        <div
          className={`space-y-1.5 ${
            !config.recordBenchmarkVideo ? "pointer-events-none opacity-45" : ""
          }`}
        >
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

      {/* Custom hardware labels */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.customGpuLabel")}
          </label>
          <input
            type="text"
            value={config.customGpuLabel}
            onChange={(e) => update({ customGpuLabel: e.target.value })}
            placeholder={t("overlay.autoPlaceholder")}
            className="igt-input w-full px-3 py-1.5 font-mono text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.customCpuLabel")}
          </label>
          <input
            type="text"
            value={config.customCpuLabel}
            onChange={(e) => update({ customCpuLabel: e.target.value })}
            placeholder={t("overlay.autoPlaceholder")}
            className="igt-input w-full px-3 py-1.5 font-mono text-xs"
          />
        </div>
      </div>

      {/* Granular per-row metric checkboxes + Inline Live Preview */}
      <div className="grid grid-cols-1 gap-5 border-t border-[var(--border-subtle)] pt-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(340px,0.85fr)]">
        <div className="space-y-2.5 text-xs">
          <div className="igt-label">{t("overlay.metricsTitle")}</div>

          {/* CPU */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <label className="flex w-16 items-center gap-1.5 font-semibold text-[var(--signal-cpu)]">
              <input
                type="checkbox"
                checked={config.showCpu}
                onChange={(e) => update({ showCpu: e.target.checked })}
                className="accent-emerald-500"
              />
              CPU
            </label>
            <div className={`flex flex-wrap gap-3 ${!config.showCpu ? "pointer-events-none opacity-40" : ""}`}>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showCpuUsage}
                  onChange={(e) => update({ showCpuUsage: e.target.checked })}
                  className="accent-emerald-500"
                />
                Usage %
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showCpuTemp}
                  onChange={(e) => update({ showCpuTemp: e.target.checked })}
                  className="accent-emerald-500"
                />
                Temp °C
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showCpuClock}
                  onChange={(e) => update({ showCpuClock: e.target.checked })}
                  className="accent-emerald-500"
                />
                Clock MHz
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showCpuPower}
                  onChange={(e) => update({ showCpuPower: e.target.checked })}
                  className="accent-emerald-500"
                />
                Power W
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showCpuCores}
                  onChange={(e) => update({ showCpuCores: e.target.checked })}
                  className="accent-emerald-500"
                />
                Cores / Threads
              </label>
            </div>
          </div>

          {/* GPU */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <label className="flex w-16 items-center gap-1.5 font-semibold text-[var(--signal-gpu)]">
              <input
                type="checkbox"
                checked={config.showGpu}
                onChange={(e) => update({ showGpu: e.target.checked })}
                className="accent-emerald-500"
              />
              GPU
            </label>
            <div className={`flex flex-wrap gap-3 ${!config.showGpu ? "pointer-events-none opacity-40" : ""}`}>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showGpuUsage}
                  onChange={(e) => update({ showGpuUsage: e.target.checked })}
                  className="accent-emerald-500"
                />
                Usage %
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showGpuTemp}
                  onChange={(e) => update({ showGpuTemp: e.target.checked })}
                  className="accent-emerald-500"
                />
                Temp °C
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showGpuVram}
                  onChange={(e) => update({ showGpuVram: e.target.checked })}
                  className="accent-emerald-500"
                />
                VRAM
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showGpuClock}
                  onChange={(e) => update({ showGpuClock: e.target.checked })}
                  className="accent-emerald-500"
                />
                Clock MHz
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showGpuPower}
                  onChange={(e) => update({ showGpuPower: e.target.checked })}
                  className="accent-emerald-500"
                />
                Power W
              </label>
            </div>
          </div>

          {/* RAM */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <label className="flex w-16 items-center gap-1.5 font-semibold text-[var(--signal-ram)]">
              <input
                type="checkbox"
                checked={config.showRam}
                onChange={(e) => update({ showRam: e.target.checked })}
                className="accent-emerald-500"
              />
              RAM
            </label>
            <div className={`flex flex-wrap gap-3 ${!config.showRam ? "pointer-events-none opacity-40" : ""}`}>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showRamGame}
                  onChange={(e) => update({ showRamGame: e.target.checked })}
                  className="accent-emerald-500"
                />
                Game RAM
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showRamSystem}
                  onChange={(e) => update({ showRamSystem: e.target.checked })}
                  className="accent-emerald-500"
                />
                System RAM
              </label>
            </div>
          </div>

          {/* FPS */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <label className="flex w-16 items-center gap-1.5 font-semibold text-[var(--accent-ink)]">
              <input
                type="checkbox"
                checked={config.showFps}
                onChange={(e) => update({ showFps: e.target.checked })}
                className="accent-emerald-500"
              />
              FPS
            </label>
            <div className={`flex flex-wrap gap-3 ${!config.showFps ? "pointer-events-none opacity-40" : ""}`}>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showFpsLow1}
                  onChange={(e) => update({ showFpsLow1: e.target.checked })}
                  className="accent-emerald-500"
                />
                1% Low
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showFpsLow01}
                  onChange={(e) => update({ showFpsLow01: e.target.checked })}
                  className="accent-emerald-500"
                />
                0.1% Low
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={config.showFpsFrametime}
                  onChange={(e) => update({ showFpsFrametime: e.target.checked })}
                  className="accent-emerald-500"
                />
                Frametime ms
              </label>
            </div>
          </div>

          {/* Playtime display & scope */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-0.5">
            <span className="w-16 font-semibold text-[var(--ink-secondary)]">
              {t("overlay.playtimeRow")}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t("overlay.playtimeMode")}
                value={config.playtimeMode}
                onChange={(e) =>
                  update({ playtimeMode: e.target.value as OverlayConfig["playtimeMode"] })
                }
                className="igt-select px-2.5 py-1 text-xs"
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
                className={`igt-select px-2.5 py-1 text-xs ${
                  config.playtimeMode === "off" ? "pointer-events-none opacity-40" : ""
                }`}
              >
                <option value="game">{t("overlay.scopeGame")}</option>
                <option value="all">{t("overlay.scopeAll")}</option>
              </select>
            </div>
          </div>

          {/* Visual extras */}
          <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-[var(--border-subtle)] pt-2.5">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.showBackground}
                onChange={(e) => update({ showBackground: e.target.checked })}
                className="accent-emerald-500"
              />
              {t("overlay.background")}
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={config.showFrametimeGraph}
                onChange={(e) => update({ showFrametimeGraph: e.target.checked })}
                className="accent-emerald-500"
              />
              {t("overlay.miniGraph")}
            </label>
          </div>
        </div>

        {/* Inline Live Preview & Drag Positioning */}
        <InlineOverlayPreview
          config={config}
          hardware={hardware}
          enabled={showInlinePreview}
          onToggleEnabled={setShowInlinePreview}
          waveTick={waveTick}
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

function InlineOverlayPreview({
  config,
  hardware,
  enabled,
  onToggleEnabled,
  waveTick,
  onPositionCommit,
  onOffsetChange,
}: {
  config: OverlayConfig;
  hardware: HardwareInfo | null;
  enabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  waveTick: number;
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
  const [canvasSize, setCanvasSize] = useState({ w: 460, h: 258 });
  const [hudSize, setHudSize] = useState({ w: 220, h: 96 });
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

  const { vw: virtualW, vh: virtualH } = parseVirtualResolution(hardware?.resolution);

  useLayoutEffect(() => {
    if (!enabled) return;
    const measure = () => {
      if (canvasRef.current) {
        setCanvasSize({
          w: Math.max(240, canvasRef.current.clientWidth),
          h: Math.max(150, canvasRef.current.clientHeight),
        });
      }
      if (hudRef.current) {
        setHudSize({
          w: Math.max(80, hudRef.current.offsetWidth),
          h: Math.max(32, hudRef.current.offsetHeight),
        });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (canvasRef.current) ro.observe(canvasRef.current);
    if (hudRef.current) ro.observe(hudRef.current);
    return () => ro.disconnect();
  }, [enabled, config]);

  const scaleX = canvasSize.w / virtualW;
  const scaleY = canvasSize.h / virtualH;

  const rawLeft =
    config.position === "top-right" || config.position === "bottom-right"
      ? canvasSize.w - hudSize.w - config.offsetX * scaleX
      : config.offsetX * scaleX;
  const rawTop =
    config.position === "bottom-left" || config.position === "bottom-right"
      ? canvasSize.h - hudSize.h - config.offsetY * scaleY
      : config.offsetY * scaleY;

  const clampedX = Math.max(0, Math.min(Math.max(0, canvasSize.w - hudSize.w), rawLeft));
  const clampedY = Math.max(0, Math.min(Math.max(0, canvasSize.h - hudSize.h), rawTop));

  const renderX = dragPos ? dragPos.x : clampedX;
  const renderY = dragPos ? dragPos.y : clampedY;

  function computeOffsetsFromCanvas(x: number, y: number) {
    const snapped = snapBoxToCorner(canvasSize.w, canvasSize.h, x, y, hudSize.w, hudSize.h);
    const ox =
      snapped.position === "top-right" || snapped.position === "bottom-right"
        ? Math.round((canvasSize.w - (snapped.cx + hudSize.w)) / scaleX)
        : Math.round(snapped.cx / scaleX);
    const oy =
      snapped.position === "bottom-left" || snapped.position === "bottom-right"
        ? Math.round((canvasSize.h - (snapped.cy + hudSize.h)) / scaleY)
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

  const waveWindow = 28;
  const samples = Array.from({ length: waveWindow }, (_, i) =>
    INLINE_WAVE_MS[(waveTick + i) % INLINE_WAVE_MS.length],
  );
  const curFt = samples[samples.length - 1] ?? 11.1;
  const curFps = Math.round(1000 / curFt);
  const peakFt = Math.max(...samples);
  const low1 = peakFt > 16 ? 73 : 76;
  const low01 = peakFt > 16 ? 59 : 63;

  const fontPx = Math.max(9, Math.min(13, Math.round((config.fontSize || 13) * 0.78)));
  const fontFamily = `"${config.fontFamily || "Segoe UI"}", "Segoe UI", sans-serif`;

  const hasAnyRow =
    config.showCpu ||
    config.showGpu ||
    config.showRam ||
    config.showFps ||
    config.playtimeMode !== "off" ||
    config.showFrametimeGraph;

  const svgW = 190;
  const svgH = 22;
  const pts = samples
    .map((ms, idx) => {
      const x = (idx / (samples.length - 1)) * svgW;
      const y = svgH - Math.min(1, Math.max(0.05, ms / 24)) * (svgH - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const target60Y = (svgH - (16.67 / 24) * (svgH - 4) - 2).toFixed(1);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="igt-label">{t("overlay.inlinePreview")}</span>
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--ink-secondary)]">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => onToggleEnabled(e.target.checked)}
            className="h-3.5 w-3.5 accent-emerald-500"
          />
          {t("overlay.inlinePreviewShow")}
        </label>
      </div>

      {enabled && (
        <>
          <div
            ref={canvasRef}
            className="relative aspect-[16/9] min-h-[210px] w-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#0b0f17] select-none"
            style={{
              backgroundImage:
                "linear-gradient(to right, rgba(148,163,184,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.06) 1px, transparent 1px)",
              backgroundSize: "25% 25%",
            }}
          >
            {/* Subtle center crosshair guide while dragging */}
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
                fontFamily,
                fontSize: `${fontPx}px`,
              }}
              className={`absolute max-w-[92%] cursor-grab rounded px-2.5 py-1.5 leading-tight transition-shadow active:cursor-grabbing ${
                config.showBackground
                  ? "border border-white/15 bg-[#0d1117]/90 shadow-lg"
                  : "border border-dashed border-white/20 bg-transparent"
              } ${dragPos ? "ring-2 ring-emerald-400/70" : "hover:ring-1 hover:ring-white/30"}`}
            >
              {!hasAnyRow ? (
                <span className="text-[11px] text-slate-400">
                  {t("overlay.noMetricsSelected")}
                </span>
              ) : (
                <div className="space-y-0.5 tabular-nums">
                  {config.showCpu && (
                    <>
                      <div className="flex flex-wrap items-baseline gap-x-1.5">
                        <span className="min-w-[64px] font-semibold text-[#38bdf8]">
                          {cpuLabel}
                        </span>
                        <span className="text-slate-100">
                          {config.showCpuUsage && "38% "}
                          {config.showCpuTemp && "54°C "}
                          {config.showCpuClock && (
                            <span className="text-slate-400">4250MHz </span>
                          )}
                          {config.showCpuPower && (
                            <span className="text-[#fbbf24]">58W</span>
                          )}
                        </span>
                      </div>
                      {config.showCpuCores && (
                        <div className="flex flex-wrap items-baseline gap-x-1.5 text-[0.88em]">
                          <span className="min-w-[64px] text-[#38bdf8]/85">
                            Cores
                          </span>
                          <span className="text-slate-300">
                            C1:42% C2:36% C3:51%
                          </span>
                        </div>
                      )}
                    </>
                  )}

                  {config.showGpu && (
                    <div className="flex flex-wrap items-baseline gap-x-1.5">
                      <span className="min-w-[64px] font-semibold text-[#f59e0b]">
                        {gpuLabel}
                      </span>
                      <span className="text-slate-100">
                        {config.showGpuUsage && "96% "}
                        {config.showGpuTemp && "66°C "}
                        {config.showGpuVram && "4820MB "}
                        {config.showGpuClock && (
                          <span className="text-slate-400">1890MHz </span>
                        )}
                        {config.showGpuPower && (
                          <span className="text-[#fbbf24]">114W</span>
                        )}
                      </span>
                    </div>
                  )}

                  {config.showRam && (
                    <div className="flex flex-wrap items-baseline gap-x-1.5">
                      <span className="min-w-[64px] font-semibold text-[#a78bfa]">
                        RAM
                      </span>
                      <span className="text-slate-100">
                        {config.showRamGame && "5420MB "}
                        {config.showRamSystem && (
                          <span className="text-slate-400">(13.8/32GB)</span>
                        )}
                      </span>
                    </div>
                  )}

                  {config.showFps && (
                    <div className="flex flex-wrap items-baseline gap-x-1.5">
                      <span className="min-w-[64px] font-semibold text-[#34d399]">
                        D3D12
                      </span>
                      <span className="font-bold text-[#34d399]">{curFps} FPS</span>
                      {(config.showFpsLow1 ||
                        config.showFpsLow01 ||
                        config.showFpsFrametime) && (
                        <span className="text-[0.9em] text-slate-300">
                          {config.showFpsLow1 && (
                            <span className="mr-1 text-[#f59e0b]">1% {low1}</span>
                          )}
                          {config.showFpsLow01 && (
                            <span className="mr-1 text-[#fb923c]">0.1% {low01}</span>
                          )}
                          {config.showFpsFrametime && (
                            <span className="text-slate-400">{curFt.toFixed(1)}ms</span>
                          )}
                        </span>
                      )}
                    </div>
                  )}

                  {config.playtimeMode !== "off" && (
                    <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 border-t border-white/10 pt-0.5 text-[0.9em]">
                      <span className="min-w-[64px] text-slate-400">
                        {config.playtimeScope === "all" ? "All Games" : "Sample Game"}
                      </span>
                      <span className="text-slate-200">
                        {(config.playtimeMode === "both" ||
                          config.playtimeMode === "today") &&
                          "Today 42M 15S"}
                        {config.playtimeMode === "both" && " · "}
                        {(config.playtimeMode === "both" ||
                          config.playtimeMode === "all_time") && (
                          <span className="text-slate-400">All 18H 20M</span>
                        )}
                      </span>
                    </div>
                  )}

                  {config.showFrametimeGraph && (
                    <div className="pt-1">
                      <svg
                        viewBox={`0 0 ${svgW} ${svgH}`}
                        className="h-5 w-full max-w-[200px] overflow-visible"
                        aria-hidden="true"
                      >
                        <line
                          x1="0"
                          y1={target60Y}
                          x2={svgW}
                          y2={target60Y}
                          stroke="rgba(148,163,184,0.28)"
                          strokeDasharray="3 3"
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
              <div className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/75 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                {dragPos.position} · X {dragPos.offsetX}px · Y {dragPos.offsetY}px
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
            <span className="leading-relaxed">
              <ShortcutText text={t("overlay.inlineDragHint")} />
            </span>
            <div className="flex items-center gap-1.5">
              <label className="flex items-center gap-1">
                <span>X</span>
                <input
                  type="number"
                  min={0}
                  max={virtualW}
                  value={dragPos ? dragPos.offsetX : config.offsetX}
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
                <span>Y</span>
                <input
                  type="number"
                  min={0}
                  max={virtualH}
                  value={dragPos ? dragPos.offsetY : config.offsetY}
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
                className="igt-btn-secondary !px-2 !py-0.5 text-[11px]"
                title={`${t("overlay.resetPosition")} (16, 16)`}
              >
                <RotateCcw className="h-3 w-3" />
                {t("overlay.resetPosition")}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
