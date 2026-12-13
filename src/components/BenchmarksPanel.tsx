import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Download, Film, Gauge, Trash2 } from "lucide-react";
import {
  BenchmarkRecord,
  deleteBenchmark,
  exportCsvFile,
  GameRecord,
  HardwareInfo,
  listBenchmarks,
  onBenchmarkCompleted,
} from "../lib/tauri";
import GameCoverArt from "./GameCoverArt";
import ConfirmDialog from "./ConfirmDialog";
import ShortcutText from "./ShortcutText";

const BenchmarkDetailModal = lazy(() => import("./BenchmarkDetailModal"));
const PAGE_SIZE = 10;

function fmt1(v: number | null): string {
  return v != null ? v.toFixed(1) : "--";
}

function fmt0(v: number | null, suffix = ""): string {
  return v != null ? `${Math.round(v)}${suffix}` : "--";
}

export default function BenchmarksPanel({
  isDark = true,
  games = [],
  hardware = null,
}: {
  isDark?: boolean;
  games?: GameRecord[];
  hardware?: HardwareInfo | null;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<BenchmarkRecord[]>([]);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<BenchmarkRecord | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BenchmarkRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const data = await listBenchmarks(500);
    setRows(data);
  }, []);

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pagedRows = rows.slice(startIdx, startIdx + PAGE_SIZE);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    load();
    let unlisten: (() => void) | undefined;
    onBenchmarkCompleted(() => {
      load();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [load]);

  async function handleConfirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const targetId = pendingDelete.id;
      if (selected?.id === targetId) setSelected(null);
      await deleteBenchmark(targetId);
      setPendingDelete(null);
      await load();
    } finally {
      setDeleting(false);
    }
  }

  async function handleExportCsv() {
    if (rows.length === 0) return;
    const header = [
      "Game",
      "Date",
      "Duration_s",
      "API",
      "FrameGen",
      "Base_FPS_Avg",
      "LSFG_Resolution",
      "Resolution",
      "CPU",
      "GPU",
      "Avg_FPS",
      "Min_FPS",
      "Max_FPS",
      "Low_1_FPS",
      "Low_01_FPS",
      "Avg_Frametime_ms",
      "CPU_Temp_Max_C",
      "CPU_Power_Avg_W",
      "GPU_Temp_Max_C",
      "GPU_Power_Avg_W",
      "VRAM_Max_MB",
      "Game_RAM_Max_MB",
      "Sys_RAM_Max_MB",
    ].join(",");
    const lines = rows.map((r) =>
      [
        `"${r.gameName.replace(/"/g, '""')}"`,
        r.startedAt,
        r.durationS,
        r.graphicsApi ?? "",
        r.framegenTech ?? "",
        r.baseFpsAvg?.toFixed(2) ?? "",
        r.lsfgResolution ?? "",
        r.resolution ?? "",
        `"${(r.cpuName ?? "").replace(/"/g, '""')}"`,
        `"${(r.gpuName ?? "").replace(/"/g, '""')}"`,
        r.fpsAvg?.toFixed(2) ?? "",
        r.fpsMin?.toFixed(2) ?? "",
        r.fpsMax?.toFixed(2) ?? "",
        r.fpsLow1?.toFixed(2) ?? "",
        r.fpsLow01?.toFixed(2) ?? "",
        r.frametimeAvgMs?.toFixed(2) ?? "",
        r.cpuTempMax?.toFixed(1) ?? "",
        r.cpuPowerAvg?.toFixed(1) ?? "",
        r.gpuTempMax?.toFixed(1) ?? "",
        r.gpuPowerAvg?.toFixed(1) ?? "",
        r.vramMaxMb?.toFixed(0) ?? "",
        r.gameRamMaxMb?.toFixed(0) ?? "",
        r.sysRamMaxMb?.toFixed(0) ?? "",
      ].join(","),
    );
    const csv = [header, ...lines].join("\n");
    const saved = await exportCsvFile(
      `IGT_Benchmarks_${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
    );
    if (saved) {
      setExportMsg(saved.split(/[\\/]/).pop() ?? saved);
      setTimeout(() => setExportMsg(null), 3500);
    }
  }

  return (
    <div className="igt-panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Gauge className="h-4 w-4 text-[var(--accent-ink)]" />
            {t("benchmarks.title")}
          </div>
          <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
            <ShortcutText text={t("benchmarks.subtitle")} />
          </p>
        </div>
        {rows.length > 0 && (
          <div className="flex items-center gap-2">
            {exportMsg && (
              <span className="text-[11px] font-medium text-[var(--accent-ink)]">
                {t("settings.saved")}: {exportMsg}
              </span>
            )}
            <button type="button" onClick={handleExportCsv} className="igt-btn-secondary">
              <Download className="h-3.5 w-3.5" />
              {t("detail.exportCsv")}
            </button>
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="px-5 py-8 text-center text-xs text-[var(--ink-muted)]">
          <ShortcutText text={t("benchmarks.empty")} />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-well)] text-[11px] font-semibold text-[var(--ink-muted)]">
                <th className="py-2.5 pl-5 pr-3">{t("benchmarks.colGame")}</th>
                <th className="px-2.5 py-2.5 text-right">Avg FPS</th>
                <th className="px-2.5 py-2.5 text-right">1% Low</th>
                <th className="px-2.5 py-2.5 text-right">0.1% Low</th>
                <th className="px-2.5 py-2.5 text-right">CPU Max / W</th>
                <th className="px-2.5 py-2.5 text-right">GPU Max / W</th>
                <th className="px-2.5 py-2.5 text-right">VRAM Peak</th>
                <th className="py-2.5 pl-2 pr-4 text-right"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {pagedRows.map((r) => {
                const matchedGame = games.find(
                  (g) => g.id === r.gameId || g.name === r.gameName,
                );
                const vramTotal = hardware?.primaryGpuVramMb ?? 0;
                const vramLabel =
                  r.vramMaxMb != null
                    ? vramTotal >= 512 && r.vramMaxMb <= vramTotal * 1.2
                      ? `${Math.round(r.vramMaxMb)} / ${vramTotal} MB`
                      : `${Math.round(r.vramMaxMb)} MB`
                    : "--";
                return (
                  <tr
                    key={r.id}
                    onClick={() => setSelected(r)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-elevated)]"
                  >
                    <td className="py-2.5 pl-5 pr-3">
                      <div className="flex items-center gap-2.5">
                        <GameCoverArt
                          name={r.gameName}
                          coverUrl={matchedGame?.coverUrl ?? null}
                          compact
                          className="h-8 w-14 shrink-0 rounded border border-[var(--border-subtle)]"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                            <span className="truncate">{r.gameName}</span>
                            {r.framegenTech && (
                              <span
                                className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                  r.framegenTech.startsWith("LSFG")
                                    ? "bg-pink-500/15 text-[var(--signal-lsfg)]"
                                    : "bg-cyan-500/15 text-cyan-400"
                                }`}
                              >
                                {r.framegenTech}
                              </span>
                            )}
                            {r.videoPath && (
                              <span
                                className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--signal-cpu)]"
                                title={t("benchmarks.videoClip")}
                              >
                                <Film className="h-2.5 w-2.5" />
                                MP4
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[10px] text-[var(--ink-muted)]">
                            {new Date(r.startedAt).toLocaleString()} · {r.durationS}s
                            {r.graphicsApi ? ` · ${r.graphicsApi}` : ""}
                            {r.lsfgResolution ? ` · ${r.lsfgResolution}` : r.resolution ? ` · ${r.resolution}` : ""}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono font-bold text-[var(--accent-ink)]">
                      {r.baseFpsAvg != null && r.fpsAvg != null
                        ? `${Math.round(r.baseFpsAvg)}→${fmt1(r.fpsAvg)}`
                        : fmt1(r.fpsAvg)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-[var(--signal-gpu)]">
                      {fmt1(r.fpsLow1)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-[var(--signal-hot)]">
                      {fmt1(r.fpsLow01)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-[var(--ink-secondary)]">
                      {fmt0(r.cpuTempMax, "°C")}
                      {r.cpuPowerAvg != null ? ` / ${Math.round(r.cpuPowerAvg)}W` : ""}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-[var(--ink-secondary)]">
                      {fmt0(r.gpuTempMax, "°C")}
                      {r.gpuPowerAvg != null ? ` / ${Math.round(r.gpuPowerAvg)}W` : ""}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-[var(--ink-secondary)]">
                      {vramLabel}
                    </td>
                    <td className="py-2.5 pl-2 pr-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDelete(r);
                          }}
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-red-500/15 hover:text-[var(--signal-danger)]"
                          title={t("benchmarks.deleteBtn")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-xs text-[var(--ink-secondary)]">
              <span className="font-mono text-[11px]">
                {t("common.showingRange", {
                  from: startIdx + 1,
                  to: Math.min(startIdx + PAGE_SIZE, rows.length),
                  total: rows.length,
                })}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="igt-btn-secondary !px-2.5 !py-1"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  {t("common.prev")}
                </button>
                <span className="px-2 font-mono text-[11px] font-semibold">
                  {t("common.pageOf", { page: safePage, total: totalPages })}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="igt-btn-secondary !px-2.5 !py-1"
                >
                  {t("common.next")}
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {selected && (
        <Suspense fallback={null}>
          <BenchmarkDetailModal
            benchmark={selected}
            coverUrl={
              games.find((g) => g.id === selected.gameId || g.name === selected.gameName)
                ?.coverUrl ?? null
            }
            hardware={hardware}
            isDark={isDark}
            onClose={() => setSelected(null)}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("benchmarks.deleteConfirmTitle")}
        message={t("benchmarks.deleteConfirmBody")}
        detail={
          pendingDelete
            ? `${pendingDelete.gameName} · ${new Date(pendingDelete.startedAt).toLocaleString()} · ${pendingDelete.durationS}s`
            : undefined
        }
        confirmLabel={t("benchmarks.deleteBtn")}
        cancelLabel={t("library.cancel")}
        tone="danger"
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
