import { useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { useTranslation } from "react-i18next";
import {
  Check,
  Cpu,
  Download,
  Film,
  FolderOpen,
  GitCompareArrows,
  ImageDown,
  Link2,
  MemoryStick,
  Monitor,
  Package,
  Pencil,
  Play,
  Smartphone,
  Tag,
  X,
} from "lucide-react";
import {
  attachBenchmarkVideo,
  BenchmarkRecord,
  BenchmarkSamplePoint,
  exportBenchmarkPack,
  exportCsvFile,
  exportPngFile,
  HardwareInfo,
  openBenchmarkVideo,
  revealBenchmarkVideo,
  updateBenchmarkLabel,
} from "../lib/tauri";
import GameCoverArt from "./GameCoverArt";
import {
  fmt0,
  fmt1,
  formatRamPeakDisplay,
  formatVramUsage,
  loadShareCardArtwork,
  renderDesktopShareCardPng,
  renderMobileShareCardPng,
  renderStoryShareCardPng,
  resolveSysRamMaxMb,
} from "../lib/shareCardRenderer";


type BenchChartMode = "fps" | "frametime" | "temp" | "power";

interface BenchmarkDetailModalProps {
  benchmark: BenchmarkRecord;
  coverUrl?: string | null;
  hardware?: HardwareInfo | null;
  isDark: boolean;
  allBenchmarks?: BenchmarkRecord[];
  onBenchmarkUpdated?: (updated: BenchmarkRecord) => void;
  onStartCompare?: (a: BenchmarkRecord, b: BenchmarkRecord) => void;
  onClose: () => void;
}

export default function BenchmarkDetailModal({
  benchmark,
  coverUrl,
  hardware,
  isDark,
  allBenchmarks,
  onBenchmarkUpdated,
  onStartCompare,
  onClose,
}: BenchmarkDetailModalProps) {
  const { t } = useTranslation();
  const [chartMode, setChartMode] = useState<BenchChartMode>("fps");
  const [includeVideoSlot, setIncludeVideoSlot] = useState(false);
  const [exportingMode, setExportingMode] = useState<"desktop" | "mobile45" | "mobile916" | null>(
    null,
  );
  const [exportingPack, setExportingPack] = useState(false);
  const [attachingVideo, setAttachingVideo] = useState(false);
  const [editingLabel, setEditingLabel] = useState(false);
  const [labelDraft, setLabelDraft] = useState(benchmark.label ?? "");
  const [savingLabel, setSavingLabel] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setLabelDraft(benchmark.label ?? "");
    setEditingLabel(false);
  }, [benchmark.id, benchmark.label]);

  async function handleSaveLabel() {
    if (savingLabel) return;
    setSavingLabel(true);
    setErrorMsg(null);
    try {
      const saved = await updateBenchmarkLabel(benchmark.id, labelDraft);
      onBenchmarkUpdated?.({ ...benchmark, label: saved });
      setEditingLabel(false);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setSavingLabel(false);
    }
  }

  const chartElRef = useRef<HTMLDivElement | null>(null);
  const chartInstRef = useRef<echarts.ECharts | null>(null);

  const otherBenchmarks = useMemo(
    () => (allBenchmarks ?? []).filter((b) => b.id !== benchmark.id),
    [allBenchmarks, benchmark.id],
  );

  const samples = useMemo<BenchmarkSamplePoint[]>(() => {
    if (!benchmark.samplesJson) return [];
    try {
      const parsed = JSON.parse(benchmark.samplesJson);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [benchmark.samplesJson]);

  const vramInfo = useMemo(
    () => formatVramUsage(benchmark.vramMaxMb, hardware),
    [benchmark.vramMaxMb, hardware],
  );
  const sysRamMaxMb = useMemo(
    () => resolveSysRamMaxMb(benchmark, samples),
    [benchmark, samples],
  );
  const ramPeakInfo = useMemo(
    () => formatRamPeakDisplay(benchmark.gameRamMaxMb, sysRamMaxMb, hardware),
    [benchmark.gameRamMaxMb, sysRamMaxMb, hardware],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !editingLabel) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, editingLabel]);

  useEffect(() => {
    if (!chartElRef.current || samples.length === 0) return;
    if (!chartInstRef.current) {
      chartInstRef.current = echarts.init(chartElRef.current);
    }
    const chart = chartInstRef.current;

    const textColor = isDark ? "#9aa7bd" : "#475569";
    const splitColor = isDark ? "rgba(226,232,240,0.07)" : "rgba(15,23,42,0.08)";
    const tooltipBg = isDark ? "#141922" : "#ffffff";
    const tooltipBorder = isDark ? "rgba(226,232,240,0.14)" : "rgba(15,23,42,0.12)";
    const labels = samples.map((s) => `${s.t}s`);

    let series: echarts.SeriesOption[] = [];
    let yAxisName = "";

    if (chartMode === "fps") {
      yAxisName = "FPS";
      series = [
        {
          name: "FPS",
          type: "line",
          showSymbol: false,
          smooth: 0.15,
          data: samples.map((s) => s.fps ?? null),
          lineStyle: { color: "#10b981", width: 2 },
          itemStyle: { color: "#10b981" },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: "rgba(16, 185, 129, 0.34)" },
              { offset: 1, color: "rgba(16, 185, 129, 0.02)" },
            ]),
          },
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { color: "#34d399", type: "dashed", opacity: 0.7 },
            label: {
              position: "insideEndTop",
              formatter: "Avg {c}",
              color: isDark ? "#34d399" : "#047857",
              fontSize: 11,
              fontFamily: "IBM Plex Mono, monospace",
            },
            data: [{ type: "average", name: "Avg" }],
          },
        },
      ];
    } else if (chartMode === "frametime") {
      yAxisName = "ms";
      series = [
        {
          name: "Frametime (ms)",
          type: "line",
          showSymbol: false,
          smooth: 0.15,
          data: samples.map((s) => s.frametimeMs ?? null),
          lineStyle: { color: "#f59e0b", width: 2 },
          itemStyle: { color: "#f59e0b" },
        },
      ];
    } else if (chartMode === "temp") {
      yAxisName = "°C";
      series = [
        {
          name: "GPU °C",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => s.gpuTemp ?? null),
          lineStyle: { color: "#f59e0b", width: 2 },
          itemStyle: { color: "#f59e0b" },
        },
        {
          name: "CPU °C",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => s.cpuTemp ?? null),
          lineStyle: { color: "#ef4444", width: 2 },
          itemStyle: { color: "#ef4444" },
        },
      ];
    } else {
      yAxisName = "W";
      series = [
        {
          name: "GPU W",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => s.gpuPowerW ?? null),
          lineStyle: { color: "#f59e0b", width: 2 },
          itemStyle: { color: "#f59e0b" },
        },
        {
          name: "CPU W",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => s.cpuPowerW ?? null),
          lineStyle: { color: "#38bdf8", width: 2 },
          itemStyle: { color: "#38bdf8" },
        },
      ];
    }

    chart.setOption(
      {
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          textStyle: { color: isDark ? "#f4f4f5" : "#18181b", fontSize: 12 },
        },
        legend: {
          show: series.length > 1,
          top: 0,
          right: 8,
          textStyle: { color: textColor, fontSize: 11 },
        },
        grid: { left: 50, right: 20, top: 30, bottom: 26 },
        xAxis: {
          type: "category",
          data: labels,
          boundaryGap: false,
          axisLine: { lineStyle: { color: splitColor } },
          axisLabel: { color: textColor, fontSize: 11, fontFamily: "IBM Plex Mono, monospace" },
        },
        yAxis: {
          type: "value",
          name: yAxisName,
          nameTextStyle: { color: textColor, fontSize: 11, fontFamily: "IBM Plex Mono, monospace" },
          splitLine: { lineStyle: { color: splitColor } },
          axisLabel: { color: textColor, fontSize: 11, fontFamily: "IBM Plex Mono, monospace" },
        },
        series,
      },
      true,
    );

    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [samples, chartMode, isDark]);

  useEffect(() => {
    return () => {
      chartInstRef.current?.dispose();
      chartInstRef.current = null;
    };
  }, []);

  function showToast(msg: string) {
    setErrorMsg(null);
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 3500);
  }

  async function handleSaveSharePng(layout: "desktop" | "mobile45" | "mobile916") {
    setExportingMode(layout);
    setErrorMsg(null);
    try {
      if (document.fonts?.ready) {
        await document.fonts.ready;
      }
      const { thumbImg, bannerImg } = await loadShareCardArtwork(coverUrl);
      const dataUrl =
        layout === "mobile916"
          ? renderStoryShareCardPng(benchmark, samples, hardware, thumbImg, bannerImg, includeVideoSlot)
          : layout === "mobile45"
            ? renderMobileShareCardPng(benchmark, samples, hardware, bannerImg ?? thumbImg)
            : renderDesktopShareCardPng(benchmark, samples, hardware, thumbImg, bannerImg, includeVideoSlot);
      if (!dataUrl) return;
      const safeName = benchmark.gameName.replace(/[^a-zA-Z0-9_-]/g, "_");
      const slotSuffix = includeVideoSlot && layout !== "mobile45" ? "_VideoSlot" : "";
      const tag =
        layout === "mobile916"
          ? `IG_Story_9x16_4K${slotSuffix}`
          : layout === "mobile45"
            ? "IG_Feed_4x5_2K"
            : `Desktop_4K${slotSuffix}`;
      const saved = await exportPngFile(
        `IGT_Benchmark_${safeName}_${tag}_${benchmark.startedAt.slice(0, 10)}.png`,
        dataUrl,
      );
      if (saved) {
        showToast(`${t("settings.saved")}: ${saved.split(/[\\/]/).pop() ?? saved}`);
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setExportingMode(null);
    }
  }

  async function handleExportRunCsv() {
    const safeName = benchmark.gameName.replace(/[^a-zA-Z0-9_-]/g, "_");
    let csv = "";
    if (samples.length > 0) {
      const hasThreads = samples.some(
        (s) => Array.isArray(s.cpuPerCoreUsage) && s.cpuPerCoreUsage.length > 0,
      );
      const header = hasThreads
        ? "elapsed_s,fps,frametime_ms,cpu_usage,gpu_usage,cpu_temp_c,gpu_temp_c,cpu_power_w,gpu_power_w,vram_mb,game_ram_mb,sys_ram_mb,cpu_threads_pct"
        : "elapsed_s,fps,frametime_ms,cpu_usage,gpu_usage,cpu_temp_c,gpu_temp_c,cpu_power_w,gpu_power_w,vram_mb,game_ram_mb,sys_ram_mb";
      const rows = samples.map((s) => {
        const base = [
          s.t,
          s.fps ?? "",
          s.frametimeMs ?? "",
          s.cpuUsage ?? "",
          s.gpuUsage ?? "",
          s.cpuTemp ?? "",
          s.gpuTemp ?? "",
          s.cpuPowerW ?? "",
          s.gpuPowerW ?? "",
          s.vramMb ?? "",
          s.gameRamMb ?? benchmark.gameRamMaxMb?.toFixed(0) ?? "",
          s.sysRamMb ?? sysRamMaxMb?.toFixed(0) ?? "",
        ];
        if (hasThreads) {
          base.push(s.cpuPerCoreUsage ? s.cpuPerCoreUsage.join("|") : "");
        }
        return base.join(",");
      });
      csv = [header, ...rows].join("\n");
    } else {
      const header =
        "game,started_at,duration_s,api,resolution,fps_avg,fps_min,fps_max,fps_low1,fps_low01,frametime_avg_ms,cpu_temp_max,cpu_power_avg,gpu_temp_max,gpu_power_avg,vram_max_mb,game_ram_max_mb,sys_ram_max_mb";
      const row = [
        `"${benchmark.gameName.replace(/"/g, '""')}"`,
        benchmark.startedAt,
        benchmark.durationS,
        benchmark.graphicsApi ?? "",
        benchmark.resolution ?? "",
        benchmark.fpsAvg?.toFixed(2) ?? "",
        benchmark.fpsMin?.toFixed(2) ?? "",
        benchmark.fpsMax?.toFixed(2) ?? "",
        benchmark.fpsLow1?.toFixed(2) ?? "",
        benchmark.fpsLow01?.toFixed(2) ?? "",
        benchmark.frametimeAvgMs?.toFixed(2) ?? "",
        benchmark.cpuTempMax?.toFixed(1) ?? "",
        benchmark.cpuPowerAvg?.toFixed(1) ?? "",
        benchmark.gpuTempMax?.toFixed(1) ?? "",
        benchmark.gpuPowerAvg?.toFixed(1) ?? "",
        benchmark.vramMaxMb?.toFixed(0) ?? "",
        benchmark.gameRamMaxMb?.toFixed(0) ?? "",
        sysRamMaxMb?.toFixed(0) ?? "",
      ].join(",");
      csv = `${header}\n${row}`;
    }

    const saved = await exportCsvFile(
      `IGT_Benchmark_${safeName}_${benchmark.startedAt.slice(0, 10)}.csv`,
      csv,
    );
    if (saved) {
      showToast(`${t("settings.saved")}: ${saved.split(/[\\/]/).pop() ?? saved}`);
    }
  }

  async function handleExportPack() {
    if (exportingPack) return;
    setExportingPack(true);
    setErrorMsg(null);
    try {
      const safeName = benchmark.gameName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 24);
      const safeGpu = (benchmark.gpuName ?? "PC").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 18);
      const saved = await exportBenchmarkPack(
        benchmark.id,
        `IGT_Pack_${safeName}_${safeGpu}_${benchmark.startedAt.slice(0, 10)}.igtbench`,
        Boolean(benchmark.videoPath),
      );
      if (saved) {
        showToast(`${t("settings.saved")}: ${saved.split(/[\\/]/).pop() ?? saved}`);
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setExportingPack(false);
    }
  }

  async function handleAttachVideo() {
    if (attachingVideo) return;
    setAttachingVideo(true);
    setErrorMsg(null);
    try {
      const linkedPath = await attachBenchmarkVideo(benchmark.id);
      if (linkedPath) {
        onBenchmarkUpdated?.({ ...benchmark, videoPath: linkedPath });
        showToast(`${t("benchmarks.videoAttached")}: ${linkedPath.split(/[\\/]/).pop() ?? linkedPath}`);
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setAttachingVideo(false);
    }
  }

  async function handlePlayVideo() {
    if (!benchmark.videoPath) return;
    try {
      setErrorMsg(null);
      await openBenchmarkVideo(benchmark.videoPath);
    } catch (e) {
      setErrorMsg(String(e));
    }
  }

  async function handleRevealVideo() {
    if (!benchmark.videoPath) return;
    try {
      setErrorMsg(null);
      await revealBenchmarkVideo(benchmark.videoPath);
    } catch (e) {
      setErrorMsg(String(e));
    }
  }

  const chartTabs: { id: BenchChartMode; label: string }[] = [
    { id: "fps", label: t("detail.chartFps") },
    { id: "frametime", label: t("benchmarks.chartFrametime") },
    { id: "temp", label: t("detail.chartTemp") },
    { id: "power", label: t("detail.chartPower") },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={benchmark.gameName}
        className="igt-panel max-h-[92vh] w-full max-w-4xl overflow-y-auto p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with Library Cover Art */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <GameCoverArt
              name={benchmark.gameName}
              coverUrl={coverUrl ?? null}
              compact
              className="h-16 w-32 shrink-0 rounded-xl border border-[var(--border-subtle)]"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
                  {benchmark.gameName}
                </h2>
                {editingLabel ? (
                  <div className="inline-flex items-center gap-1">
                    <input
                      type="text"
                      autoFocus
                      maxLength={80}
                      disabled={savingLabel}
                      value={labelDraft}
                      onChange={(e) => setLabelDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleSaveLabel();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setLabelDraft(benchmark.label ?? "");
                          setEditingLabel(false);
                        }
                      }}
                      placeholder={t("benchmarks.labelPlaceholder")}
                      className="w-52 rounded border border-[var(--accent-border)] bg-[var(--surface-well)] px-2 py-0.5 font-mono text-xs font-medium text-[var(--ink-primary)] outline-none"
                    />
                    <button
                      type="button"
                      disabled={savingLabel}
                      onClick={() => void handleSaveLabel()}
                      title={t("benchmarks.saveLabel")}
                      className="rounded bg-[var(--accent-soft)] p-1 text-[var(--accent-ink)] hover:brightness-110 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={savingLabel}
                      onClick={() => {
                        setLabelDraft(benchmark.label ?? "");
                        setEditingLabel(false);
                      }}
                      title={t("library.cancel")}
                      className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : benchmark.label ? (
                  <button
                    type="button"
                    onClick={() => setEditingLabel(true)}
                    title={t("benchmarks.editLabel")}
                    className="inline-flex items-center gap-1 rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-ink)] hover:brightness-110"
                  >
                    <Tag className="h-3 w-3" />
                    <span>{benchmark.label}</span>
                    <Pencil className="h-2.5 w-2.5 opacity-75" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditingLabel(true)}
                    className="inline-flex items-center gap-1 rounded border border-dashed border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[var(--ink-muted)] hover:border-[var(--accent-border)] hover:text-[var(--accent-ink)]"
                  >
                    <Pencil className="h-2.5 w-2.5" />
                    {t("benchmarks.addLabel")}
                  </button>
                )}
                {benchmark.graphicsApi && (
                  <span className="igt-well px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink-secondary)]">
                    {benchmark.graphicsApi}
                  </span>
                )}
                {benchmark.framegenTech && (
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                      benchmark.framegenTech.startsWith("LSFG")
                        ? "bg-pink-500/15 text-[var(--signal-lsfg)]"
                        : "bg-cyan-500/15 text-cyan-400"
                    }`}
                  >
                    {benchmark.framegenTech}
                    {benchmark.baseFpsAvg != null && benchmark.fpsAvg != null
                      ? ` · ${Math.round(benchmark.baseFpsAvg)}→${Math.round(benchmark.fpsAvg)} FPS`
                      : ""}
                  </span>
                )}
                {benchmark.lsfgResolution ? (
                  <span className="igt-well px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--signal-lsfg)]">
                    {benchmark.lsfgResolution}
                  </span>
                ) : (
                  benchmark.resolution && (
                    <span className="igt-well px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink-secondary)]">
                      {benchmark.resolution}
                    </span>
                  )
                )}
              </div>
              <p className="mt-1 font-mono text-xs text-[var(--ink-secondary)]">
                {new Date(benchmark.startedAt).toLocaleString()} · {benchmark.durationS}s
                {benchmark.cpuName ? ` · ${benchmark.cpuName}` : ""}
                {benchmark.gpuName ? ` · ${benchmark.gpuName}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Action Toolbar */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exportingMode !== null}
            onClick={() => handleSaveSharePng("desktop")}
            className="igt-btn-primary"
          >
            <ImageDown className="h-3.5 w-3.5" />
            {exportingMode === "desktop" ? "..." : t("benchmarks.sharePngDesktop")}
          </button>
          <button
            type="button"
            disabled={exportingMode !== null}
            onClick={() => handleSaveSharePng("mobile45")}
            className="igt-btn-secondary"
          >
            <Smartphone className="h-3.5 w-3.5 text-[var(--signal-vram)]" />
            {exportingMode === "mobile45" ? "..." : t("benchmarks.sharePngMobile45")}
          </button>
          <button
            type="button"
            disabled={exportingMode !== null}
            onClick={() => handleSaveSharePng("mobile916")}
            className="igt-btn-secondary"
          >
            <Smartphone className="h-3.5 w-3.5 text-[var(--signal-cpu)]" />
            {exportingMode === "mobile916" ? "..." : t("benchmarks.sharePngMobile916")}
          </button>
          <button type="button" onClick={handleExportRunCsv} className="igt-btn-secondary">
            <Download className="h-3.5 w-3.5" />
            {t("detail.exportCsv")}
          </button>
          <button
            type="button"
            disabled={exportingPack}
            onClick={handleExportPack}
            title={t("benchmarks.exportPackHint")}
            className="igt-btn-secondary"
          >
            <Package className="h-3.5 w-3.5" />
            {exportingPack ? "..." : t("benchmarks.exportPack")}
          </button>
          <button
            type="button"
            disabled={attachingVideo}
            onClick={handleAttachVideo}
            title={t("benchmarks.attachVideoHint")}
            className="igt-btn-secondary"
          >
            <Link2 className="h-3.5 w-3.5" />
            {attachingVideo
              ? "..."
              : benchmark.videoPath
                ? t("benchmarks.relinkVideo")
                : t("benchmarks.attachVideo")}
          </button>
          {onStartCompare && otherBenchmarks.length > 0 && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1 text-xs">
              <GitCompareArrows className="h-3.5 w-3.5 shrink-0 text-[var(--accent-ink)]" />
              <select
                value=""
                aria-label={t("compare.compareWith")}
                onChange={(e) => {
                  const chosen = otherBenchmarks.find((b) => b.id === e.target.value);
                  if (chosen) onStartCompare(benchmark, chosen);
                }}
                className="max-w-[220px] cursor-pointer bg-transparent font-semibold text-[var(--accent-ink)] outline-none"
              >
                <option value="" disabled className="bg-[var(--surface-panel)] text-[var(--ink-primary)]">
                  {t("compare.compareWith")}
                </option>
                {otherBenchmarks.map((b) => (
                  <option
                    key={b.id}
                    value={b.id}
                    className="bg-[var(--surface-panel)] text-[var(--ink-primary)]"
                  >
                    {b.gameName}
                    {b.label ? ` [${b.label}]` : ""}
                    {b.framegenTech ? ` · ${b.framegenTech}` : ""}
                    {b.fpsAvg != null ? ` · ${fmt1(b.fpsAvg)} FPS` : ""}
                    {b.videoPath ? " [MP4]" : ""} ({new Date(b.startedAt).toLocaleDateString()})
                  </option>
                ))}
              </select>
            </div>
          )}
          {benchmark.videoPath && (
            <>
              <button
                type="button"
                onClick={handlePlayVideo}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-[var(--signal-cpu)] hover:bg-sky-500/20"
              >
                <Play className="h-3.5 w-3.5" fill="currentColor" />
                {t("benchmarks.playVideo")}
              </button>
              <button type="button" onClick={handleRevealVideo} className="igt-btn-secondary">
                <FolderOpen className="h-3.5 w-3.5" />
                {t("benchmarks.openFolder")}
              </button>
            </>
          )}
        </div>

        {/* Video Cutout Template Option */}
        <label className="igt-well mt-3 flex cursor-pointer items-center gap-2.5 px-3 py-2 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)]">
          <input
            type="checkbox"
            checked={includeVideoSlot}
            onChange={(e) => setIncludeVideoSlot(e.target.checked)}
            className="h-4 w-4 shrink-0 accent-[var(--accent)]"
          />
          <span>
            <span className="font-semibold text-[var(--ink-primary)]">
              {t("benchmarks.videoSlotToggle")}
            </span>{" "}
            <span>— {t("benchmarks.videoSlotHint")}</span>
          </span>
        </label>

        {statusMsg && (
          <div className="mt-3 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2 text-xs font-medium text-[var(--accent-ink)]">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-[var(--signal-danger)]">
            {errorMsg}
          </div>
        )}

        {/* Unified 4-Segment FPS Scoreboard */}
        <div className="igt-well mt-5 grid grid-cols-2 divide-y divide-[var(--border-subtle)] overflow-hidden sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <div className="p-3.5">
            <div className="igt-label">AVG FPS</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-[var(--accent-ink)]">
              {fmt1(benchmark.fpsAvg)}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--ink-muted)]">
              Min {fmt0(benchmark.fpsMin)} · Max {fmt0(benchmark.fpsMax)}
            </div>
          </div>

          <div className="p-3.5">
            <div className="igt-label">1% LOW</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-[var(--signal-gpu)]">
              {fmt1(benchmark.fpsLow1)}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--ink-muted)]">99th pct</div>
          </div>

          <div className="p-3.5">
            <div className="igt-label">0.1% LOW</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-[var(--signal-hot)]">
              {fmt1(benchmark.fpsLow01)}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--ink-muted)]">99.9th pct</div>
          </div>

          <div className="p-3.5">
            <div className="igt-label">AVG FRAMETIME</div>
            <div className="mt-1 font-mono text-2xl font-semibold text-[var(--ink-primary)]">
              {fmt1(benchmark.frametimeAvgMs, " ms")}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--ink-muted)]">
              {benchmark.durationS}s capture
            </div>
          </div>
        </div>

        {/* Interactive Per-Second Graph */}
        <div className="igt-well mt-5 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="igt-label">{t("detail.telemetryChart")}</div>
            {samples.length > 0 && (
              <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-0.5 text-xs">
                {chartTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setChartMode(tab.id)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${chartMode === tab.id
                        ? "bg-[var(--surface-elevated)] text-[var(--ink-primary)]"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {samples.length > 0 ? (
            <div ref={chartElRef} className="h-56 w-full" />
          ) : (
            <div className="flex h-32 items-center justify-center text-center text-xs text-[var(--ink-secondary)]">
              {t("benchmarks.noSamples")}
            </div>
          )}
        </div>

        {/* Hardware & Thermal Details */}
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="igt-well p-4">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--signal-cpu)]">
              <Cpu className="h-3.5 w-3.5" />
              CPU
            </div>
            <div className="mt-2 space-y-1.5 font-mono text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--ink-muted)]">Avg / Max Temp</span>
                <span className="font-semibold">
                  {fmt0(benchmark.cpuTempAvg, "°C")} / {fmt0(benchmark.cpuTempMax, "°C")}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--ink-muted)]">Avg Power</span>
                <span className="font-semibold">{fmt1(benchmark.cpuPowerAvg, " W")}</span>
              </div>
            </div>
          </div>

          <div className="igt-well p-4">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--signal-gpu)]">
              <Monitor className="h-3.5 w-3.5" />
              GPU
            </div>
            <div className="mt-2 space-y-1.5 font-mono text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--ink-muted)]">Avg / Max Temp</span>
                <span className="font-semibold">
                  {fmt0(benchmark.gpuTempAvg, "°C")} / {fmt0(benchmark.gpuTempMax, "°C")}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--ink-muted)]">Avg Power</span>
                <span className="font-semibold">{fmt1(benchmark.gpuPowerAvg, " W")}</span>
              </div>
            </div>
          </div>

          <div className="igt-well p-4">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--signal-vram)]">
              <MemoryStick className="h-3.5 w-3.5" />
              MEMORY
            </div>
            <div className="mt-2 space-y-1.5 font-mono text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ink-muted)]">VRAM Peak</span>
                <span className="font-semibold">
                  {vramInfo.text}
                  {vramInfo.pct != null ? ` (${vramInfo.pct}%)` : ""}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ink-muted)]">Game RAM</span>
                <span className="font-semibold">{ramPeakInfo.primaryText}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ink-muted)]">System RAM</span>
                <span className="font-semibold">{ramPeakInfo.sysLine}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Linked Video Clip Info */}
        {benchmark.videoPath && (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-sky-500/20 bg-sky-500/5 px-3.5 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2 text-[var(--signal-cpu)]">
              <Film className="h-4 w-4 shrink-0" />
              <span className="truncate font-mono">{benchmark.videoPath}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
