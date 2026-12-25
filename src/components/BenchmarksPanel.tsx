import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Gauge,
  GitCompareArrows,
  PackagePlus,
  Pencil,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import {
  BenchmarkRecord,
  deleteBenchmark,
  exportCsvFile,
  GameRecord,
  HardwareInfo,
  importBenchmarkPack,
  listBenchmarks,
  onBenchmarkCompleted,
  updateBenchmarkLabel,
} from "../lib/tauri";
import GameCoverArt from "./GameCoverArt";
import ConfirmDialog from "./ConfirmDialog";
import ShortcutText from "./ShortcutText";

const BenchmarkDetailModal = lazy(() => import("./BenchmarkDetailModal"));
const BenchmarkCompareModal = lazy(() => import("./BenchmarkCompareModal"));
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
  filterGame = null,
}: {
  isDark?: boolean;
  games?: GameRecord[];
  hardware?: HardwareInfo | null;
  filterGame?: GameRecord | null;
}) {
  const { t } = useTranslation();
  const [allRows, setAllRows] = useState<BenchmarkRecord[]>([]);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<BenchmarkRecord | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [comparingRuns, setComparingRuns] = useState<BenchmarkRecord[] | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BenchmarkRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [importingPack, setImportingPack] = useState(false);
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState<string>("");
  const [savingLabel, setSavingLabel] = useState(false);

  const load = useCallback(async () => {
    const data = await listBenchmarks(500);
    setAllRows(data);
  }, []);

  const rows = filterGame
    ? allRows.filter(
        (r) =>
          r.gameId === filterGame.id ||
          r.gameName.trim().toLowerCase() === filterGame.name.trim().toLowerCase(),
      )
    : allRows;

  useEffect(() => {
    setPage(1);
    setCompareIds([]);
    setSelected(null);
    setEditingLabelId(null);
  }, [filterGame?.id]);

  function startEditLabel(r: BenchmarkRecord) {
    setEditingLabelId(r.id);
    setLabelDraft(r.label ?? "");
  }

  async function commitEditLabel(id: string) {
    if (savingLabel) return;
    setSavingLabel(true);
    try {
      const saved = await updateBenchmarkLabel(id, labelDraft);
      setAllRows((prev) => prev.map((row) => (row.id === id ? { ...row, label: saved } : row)));
      setSelected((prev) => (prev && prev.id === id ? { ...prev, label: saved } : prev));
      setEditingLabelId(null);
    } finally {
      setSavingLabel(false);
    }
  }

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
      setCompareIds((prev) => prev.filter((id) => id !== targetId));
      await deleteBenchmark(targetId);
      setPendingDelete(null);
      await load();
    } finally {
      setDeleting(false);
    }
  }

  function toggleCompareId(id: string) {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  }

  function handleOpenCompare() {
    if (compareIds.length < 2) return;
    const picked = compareIds
      .map((id) => rows.find((r) => r.id === id))
      .filter((r): r is BenchmarkRecord => r !== undefined);
    if (picked.length >= 2) {
      setComparingRuns(picked);
    }
  }

  async function handleImportPack() {
    if (importingPack) return;
    setImportingPack(true);
    try {
      const imported = await importBenchmarkPack();
      if (imported) {
        await load();
        setExportMsg(
          t("benchmarks.importedPackMsg", {
            game: imported.gameName,
            gpu: imported.gpuName ?? "",
          }),
        );
        setTimeout(() => setExportMsg(null), 4500);
      }
    } catch (e) {
      setExportMsg(String(e));
      setTimeout(() => setExportMsg(null), 5000);
    } finally {
      setImportingPack(false);
    }
  }

  async function handleExportCsv() {
    if (rows.length === 0) return;
    const header = [
      "Game",
      "Label",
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
        `"${(r.label ?? "").replace(/"/g, '""')}"`,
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
    const prefix = filterGame
      ? `IGT_Benchmarks_${filterGame.name.replace(/[^a-zA-Z0-9_-]/g, "_")}`
      : "IGT_Benchmarks";
    const saved = await exportCsvFile(
      `${prefix}_${new Date().toISOString().slice(0, 10)}.csv`,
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
            {rows.length > 0 && (
              <span className="rounded bg-[var(--surface-well)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--ink-muted)]">
                {rows.length}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
            <ShortcutText text={t("benchmarks.subtitle")} />
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {compareIds.length > 0 && (
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-1">
              <span className="font-mono text-[11px] font-semibold text-[var(--accent-ink)]">
                {t("compare.selectedCount", { count: compareIds.length })}
              </span>
              <button
                type="button"
                disabled={compareIds.length < 2}
                onClick={handleOpenCompare}
                className="igt-btn-primary !px-2.5 !py-1 !text-[11px] disabled:opacity-45"
              >
                <GitCompareArrows className="h-3.5 w-3.5" />
                {t("compare.compareBtn", { count: compareIds.length })}
              </button>
              <button
                type="button"
                onClick={() => setCompareIds([])}
                title={t("compare.clearSelection")}
                className="rounded p-0.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {exportMsg && (
            <span className="text-[11px] font-medium text-[var(--accent-ink)]">{exportMsg}</span>
          )}
          <button
            type="button"
            disabled={importingPack}
            onClick={handleImportPack}
            className="igt-btn-secondary"
            title={t("benchmarks.importPackHint")}
          >
            <PackagePlus className="h-3.5 w-3.5" />
            {importingPack ? "..." : t("benchmarks.importPack")}
          </button>
          {rows.length > 0 && (
            <button type="button" onClick={handleExportCsv} className="igt-btn-secondary">
              <Download className="h-3.5 w-3.5" />
              {t("detail.exportCsv")}
            </button>
          )}
        </div>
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
                <th className="w-10 py-2.5 pl-4 pr-1 text-center" title={t("compare.selectToCompare")}>
                  <GitCompareArrows className="mx-auto h-3.5 w-3.5 text-[var(--ink-muted)]" />
                </th>
                <th className="py-2.5 pl-2 pr-3">{t("benchmarks.colGame")}</th>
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
                const isChecked = compareIds.includes(r.id);
                const disableCheck = !isChecked && compareIds.length >= 4;
                return (
                  <tr
                    key={r.id}
                    onClick={() => setSelected(r)}
                    className={`cursor-pointer transition-colors hover:bg-[var(--surface-elevated)] ${
                      isChecked ? "bg-[var(--accent-soft)]/50" : ""
                    }`}
                  >
                    <td
                      className="w-10 py-2.5 pl-4 pr-1 text-center"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={disableCheck}
                        onChange={() => toggleCompareId(r.id)}
                        aria-label={t("compare.selectToCompare")}
                        className="h-3.5 w-3.5 cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-35"
                      />
                    </td>
                    <td className="py-2.5 pl-2 pr-3">
                      <div className="flex items-center gap-2.5">
                        <GameCoverArt
                          name={r.gameName}
                          coverUrl={matchedGame?.coverUrl ?? null}
                          compact
                          className="h-8 w-14 shrink-0 rounded border border-[var(--border-subtle)]"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                            <span className="truncate">{r.gameName}</span>
                            {editingLabelId === r.id ? (
                              <div
                                className="inline-flex items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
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
                                      void commitEditLabel(r.id);
                                    } else if (e.key === "Escape") {
                                      e.preventDefault();
                                      setEditingLabelId(null);
                                    }
                                  }}
                                  placeholder={t("benchmarks.labelPlaceholder")}
                                  className="w-44 rounded border border-[var(--accent-border)] bg-[var(--surface-well)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-primary)] outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={savingLabel}
                                  onClick={() => void commitEditLabel(r.id)}
                                  title={t("benchmarks.saveLabel")}
                                  className="rounded bg-[var(--accent-soft)] p-0.5 text-[var(--accent-ink)] hover:brightness-110 disabled:opacity-50"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={savingLabel}
                                  onClick={() => setEditingLabelId(null)}
                                  title={t("library.cancel")}
                                  className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : (
                              r.label && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    startEditLabel(r);
                                  }}
                                  title={t("benchmarks.editLabel")}
                                  className="inline-flex max-w-[200px] items-center gap-1 rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-ink)] hover:brightness-110"
                                >
                                  <Tag className="h-2.5 w-2.5 shrink-0" />
                                  <span className="truncate">{r.label}</span>
                                </button>
                              )
                            )}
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
                            startEditLabel(r);
                          }}
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--accent-ink)]"
                          title={r.label ? t("benchmarks.editLabel") : t("benchmarks.addLabel")}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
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
            allBenchmarks={rows}
            onBenchmarkUpdated={(updated) => {
              setSelected(updated);
              void load();
            }}
            onStartCompare={(a, b) => {
              setSelected(null);
              setComparingRuns([a, b]);
            }}
            onClose={() => setSelected(null)}
          />
        </Suspense>
      )}

      {comparingRuns && comparingRuns.length >= 2 && (
        <Suspense fallback={null}>
          <BenchmarkCompareModal
            initialRuns={comparingRuns}
            games={games}
            hardware={hardware}
            isDark={isDark}
            onClose={() => setComparingRuns(null)}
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
