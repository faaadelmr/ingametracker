import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, FolderOpen, Layers, RotateCcw, Trophy } from "lucide-react";
import {
  DEFAULT_OVERLAY_CONFIG,
  getOverlayConfig,
  OverlayConfig,
  pickVideoSaveDir,
  saveOverlayConfig,
  setCelebrationPreview,
  setOverlayPreview,
} from "../lib/tauri";

export default function OverlaySettingsPanel() {
  const { t } = useTranslation();
  const [config, setConfig] = useState<OverlayConfig>(DEFAULT_OVERLAY_CONFIG);
  const [durationDraft, setDurationDraft] = useState<string>(
    String(DEFAULT_OVERLAY_CONFIG.benchmarkDurationS),
  );
  const [bitrateDraft, setBitrateDraft] = useState<string>(
    String(DEFAULT_OVERLAY_CONFIG.benchmarkVideoBitrateMbps),
  );
  const [previewing, setPreviewing] = useState(false);
  const [celebrating, setCelebrating] = useState(false);

  useEffect(() => {
    getOverlayConfig().then((cfg) => {
      setConfig(cfg);
      setDurationDraft(String(cfg.benchmarkDurationS || 60));
      setBitrateDraft(String(cfg.benchmarkVideoBitrateMbps || 24));
    });
    return () => {
      setOverlayPreview(false);
      setCelebrationPreview(false);
    };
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

  return (
    <section className="igt-panel space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Layers className="h-4 w-4 text-[var(--accent-ink)]" />
          {t("overlay.title")}
        </div>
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
          <div className="font-mono text-[11px] text-[var(--ink-muted)]">
            {t("overlay.hotkeyHint")}
          </div>
        </div>
        <input
          type="checkbox"
          checked={config.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
          className="h-4 w-4 accent-emerald-500"
        />
      </div>

      {/* Position, typography, playtime & benchmark duration */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
            {t("overlay.playtimeMode")}
          </label>
          <select
            value={config.playtimeMode}
            onChange={(e) =>
              update({ playtimeMode: e.target.value as OverlayConfig["playtimeMode"] })
            }
            className="igt-select w-full px-3 py-1.5 text-xs"
          >
            <option value="both">{t("overlay.ptBoth")}</option>
            <option value="today">{t("overlay.ptToday")}</option>
            <option value="all_time">{t("overlay.ptAllTime")}</option>
            <option value="off">{t("overlay.ptOff")}</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.playtimeScope")}
          </label>
          <select
            value={config.playtimeScope}
            onChange={(e) =>
              update({ playtimeScope: e.target.value as OverlayConfig["playtimeScope"] })
            }
            className="igt-select w-full px-3 py-1.5 text-xs"
          >
            <option value="game">{t("overlay.scopeGame")}</option>
            <option value="all">{t("overlay.scopeAll")}</option>
          </select>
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

      {/* Granular per-row metric checkboxes */}
      <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3 text-xs">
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
    </section>
  );
}
