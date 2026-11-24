import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, Layers, Trophy } from "lucide-react";
import {
  DEFAULT_OVERLAY_CONFIG,
  getOverlayConfig,
  OverlayConfig,
  saveOverlayConfig,
  setCelebrationPreview,
  setOverlayPreview,
} from "../lib/tauri";

export default function OverlaySettingsPanel() {
  const { t } = useTranslation();
  const [config, setConfig] = useState<OverlayConfig>(DEFAULT_OVERLAY_CONFIG);
  const [previewing, setPreviewing] = useState(false);
  const [celebrating, setCelebrating] = useState(false);

  useEffect(() => {
    getOverlayConfig().then(setConfig);
    return () => {
      setOverlayPreview(false);
      setCelebrationPreview(false);
    };
  }, []);

  async function update(patch: Partial<OverlayConfig>) {
    const next = { ...config, ...patch };
    setConfig(next);
    await saveOverlayConfig(next);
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
    <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-800 dark:text-zinc-200">
          <Layers className="h-4 w-4 text-emerald-500" />
          {t("overlay.title")}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleCelebratePreview}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
              celebrating
                ? "border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400"
                : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            }`}
          >
            <Trophy className="h-3.5 w-3.5" />
            {celebrating ? t("overlay.stopCelebrate") : t("overlay.previewCelebrate")}
          </button>
          <button
            type="button"
            onClick={togglePreview}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
              previewing
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            {previewing ? t("overlay.stopPreview") : t("overlay.preview")}
          </button>
        </div>
      </div>

      <p className="text-xs text-zinc-500 dark:text-zinc-400">{t("overlay.subtitle")}</p>

      {/* Enable toggle */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-sm">{t("overlay.enable")}</div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400">{t("overlay.hotkeyHint")}</div>
        </div>
        <input
          type="checkbox"
          checked={config.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
          className="h-4 w-4 accent-emerald-500"
        />
      </div>

      {/* Position + Font family + Font size */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs text-zinc-600 dark:text-zinc-400">{t("overlay.position")}</label>
          <select
            value={config.position}
            onChange={(e) => update({ position: e.target.value as OverlayConfig["position"] })}
            className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-800"
          >
            <option value="top-left">{t("overlay.posTopLeft")}</option>
            <option value="top-right">{t("overlay.posTopRight")}</option>
            <option value="bottom-left">{t("overlay.posBottomLeft")}</option>
            <option value="bottom-right">{t("overlay.posBottomRight")}</option>
          </select>
        </div>

        <div className="flex items-center justify-between gap-2">
          <label className="text-xs text-zinc-600 dark:text-zinc-400">{t("overlay.fontFamily")}</label>
          <select
            value={config.fontFamily || "Segoe UI"}
            onChange={(e) => update({ fontFamily: e.target.value })}
            className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-800"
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

        <div className="flex items-center justify-between gap-2">
          <label className="text-xs text-zinc-600 dark:text-zinc-400">{t("overlay.fontSize")}</label>
          <input
            type="number"
            min={10}
            max={20}
            value={config.fontSize}
            onChange={(e) => update({ fontSize: Math.min(20, Math.max(10, Number(e.target.value) || 13)) })}
            className="w-20 rounded-lg border border-zinc-300 bg-white px-2 py-1 text-right text-xs dark:border-zinc-700 dark:bg-zinc-800"
          />
        </div>
      </div>

      {/* Playtime mode & scope */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs text-zinc-600 dark:text-zinc-400">{t("overlay.playtimeMode")}</label>
          <select
            value={config.playtimeMode}
            onChange={(e) =>
              update({ playtimeMode: e.target.value as OverlayConfig["playtimeMode"] })
            }
            className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-800"
          >
            <option value="both">{t("overlay.ptBoth")}</option>
            <option value="today">{t("overlay.ptToday")}</option>
            <option value="all_time">{t("overlay.ptAllTime")}</option>
            <option value="off">{t("overlay.ptOff")}</option>
          </select>
        </div>

        <div className="flex items-center justify-between gap-2">
          <label className="text-xs text-zinc-600 dark:text-zinc-400">{t("overlay.playtimeScope")}</label>
          <select
            value={config.playtimeScope}
            onChange={(e) =>
              update({ playtimeScope: e.target.value as OverlayConfig["playtimeScope"] })
            }
            className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-800"
          >
            <option value="game">{t("overlay.scopeGame")}</option>
            <option value="all">{t("overlay.scopeAll")}</option>
          </select>
        </div>
      </div>

      {/* Custom hardware labels */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="block text-xs text-zinc-600 dark:text-zinc-400">
            {t("overlay.customGpuLabel")}
          </label>
          <input
            type="text"
            value={config.customGpuLabel}
            onChange={(e) => update({ customGpuLabel: e.target.value })}
            placeholder={t("overlay.autoPlaceholder")}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-800"
          />
        </div>
        <div>
          <label className="block text-xs text-zinc-600 dark:text-zinc-400">
            {t("overlay.customCpuLabel")}
          </label>
          <input
            type="text"
            value={config.customCpuLabel}
            onChange={(e) => update({ customCpuLabel: e.target.value })}
            placeholder={t("overlay.autoPlaceholder")}
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-800"
          />
        </div>
      </div>

      {/* Granular per-row metric checkboxes */}
      <div className="space-y-2.5 border-t border-zinc-200 pt-3 text-xs dark:border-zinc-800">
        <div className="font-semibold text-zinc-700 dark:text-zinc-300">
          {t("overlay.metricsTitle")}
        </div>

        {/* CPU */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <label className="flex w-16 items-center gap-1.5 font-semibold text-sky-500">
            <input
              type="checkbox"
              checked={config.showCpu}
              onChange={(e) => update({ showCpu: e.target.checked })}
              className="accent-emerald-500"
            />
            CPU
          </label>
          <div className={`flex flex-wrap gap-3 ${!config.showCpu ? "opacity-40 pointer-events-none" : ""}`}>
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
          <label className="flex w-16 items-center gap-1.5 font-semibold text-amber-500">
            <input
              type="checkbox"
              checked={config.showGpu}
              onChange={(e) => update({ showGpu: e.target.checked })}
              className="accent-emerald-500"
            />
            GPU
          </label>
          <div className={`flex flex-wrap gap-3 ${!config.showGpu ? "opacity-40 pointer-events-none" : ""}`}>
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
          </div>
        </div>

        {/* RAM */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <label className="flex w-16 items-center gap-1.5 font-semibold text-cyan-500">
            <input
              type="checkbox"
              checked={config.showRam}
              onChange={(e) => update({ showRam: e.target.checked })}
              className="accent-emerald-500"
            />
            RAM
          </label>
          <div className={`flex flex-wrap gap-3 ${!config.showRam ? "opacity-40 pointer-events-none" : ""}`}>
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
          <label className="flex w-16 items-center gap-1.5 font-semibold text-emerald-500">
            <input
              type="checkbox"
              checked={config.showFps}
              onChange={(e) => update({ showFps: e.target.checked })}
              className="accent-emerald-500"
            />
            FPS
          </label>
          <div className={`flex flex-wrap gap-3 ${!config.showFps ? "opacity-40 pointer-events-none" : ""}`}>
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
                checked={config.showFpsFrametime}
                onChange={(e) => update({ showFpsFrametime: e.target.checked })}
                className="accent-emerald-500"
              />
              Frametime ms
            </label>
          </div>
        </div>

        {/* Visual extras */}
        <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-zinc-100 pt-2.5 dark:border-zinc-800/80">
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
