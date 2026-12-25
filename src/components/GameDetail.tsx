import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Ban,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  HardDrive,
  Play,
  Square,
  Star,
} from "lucide-react";
import {
  exportCsvFile,
  formatBytes,
  formatPlaytime,
  GameRecord,
  getSessionSamples,
  HardwareInfo,
  launchGame,
  listGameSessions,
  SampleRecord,
  SessionRecord,
  stopGame,
} from "../lib/tauri";
import BenchmarksPanel from "./BenchmarksPanel";
import GameCoverArt from "./GameCoverArt";

const FpsChart = lazy(() => import("./FpsChart"));
const SESSIONS_PAGE_SIZE = 10;

interface GameDetailProps {
  game: GameRecord;
  hardware: HardwareInfo | null;
  isDark: boolean;
  isRunning: boolean;
  onBack: () => void;
  onToggleFlag: (gameId: string, flag: "favorite" | "hidden" | "excluded") => void;
}

const STORE_LABELS: Record<string, string> = {
  steam: "Steam",
  epic: "Epic Games",
  ubisoft: "Ubisoft Connect",
  xbox: "Xbox / Game Pass",
  manual: "Manual",
};

function fmtNum(val: number | null | undefined, suffix = "", digits = 0): string {
  if (val == null || Number.isNaN(val)) return "--";
  return `${val.toFixed(digits)}${suffix}`;
}

export default function GameDetail({
  game,
  hardware,
  isDark,
  isRunning,
  onBack,
  onToggleFlag,
}: GameDetailProps) {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [samples, setSamples] = useState<SampleRecord[]>([]);
  const [loadingSamples, setLoadingSamples] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    if (!isRunning) setStopping(false);
  }, [isRunning]);

  async function handleStop() {
    if (stopping) return;
    setStopping(true);
    try {
      await stopGame(game.id);
    } catch {
      setStopping(false);
    }
  }

  useEffect(() => {
    setHistoryPage(1);
    listGameSessions(game.id, 500).then((list) => {
      setSessions(list);
      setSelectedSessionId(list[0]?.id ?? null);
    });
  }, [game.id]);

  const totalHistoryPages = Math.max(1, Math.ceil(sessions.length / SESSIONS_PAGE_SIZE));
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages);
  const historyStartIdx = (safeHistoryPage - 1) * SESSIONS_PAGE_SIZE;
  const pagedSessions = sessions.slice(historyStartIdx, historyStartIdx + SESSIONS_PAGE_SIZE);

  function handleSelectSession(id: string) {
    setSelectedSessionId(id);
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx >= 0) {
      setHistoryPage(Math.floor(idx / SESSIONS_PAGE_SIZE) + 1);
    }
  }

  useEffect(() => {
    if (!selectedSessionId) {
      setSamples([]);
      return;
    }
    setLoadingSamples(true);
    getSessionSamples(selectedSessionId)
      .then(setSamples)
      .finally(() => setLoadingSamples(false));
  }, [selectedSessionId]);

  const selectedSession = sessions.find((s) => s.id === selectedSessionId) ?? null;

  async function handleExportCsv() {
    if (!selectedSession || samples.length === 0) return;
    const header =
      "timestamp,fps,frametime_ms,cpu_usage,cpu_temp,cpu_clock_mhz,cpu_power_w,gpu_usage,gpu_temp,gpu_clock_mhz,gpu_power_w,vram_used_mb,game_ram_used_mb,system_ram_used_mb,is_afk";
    const rows = samples.map((s) =>
      [
        s.ts,
        s.fps ?? "",
        s.frametimeMs ?? "",
        s.cpuUsage ?? "",
        s.cpuTemp ?? "",
        s.cpuClockMhz ?? "",
        s.cpuPowerW ?? "",
        s.gpuUsage ?? "",
        s.gpuTemp ?? "",
        s.gpuClockMhz ?? "",
        s.gpuPowerW ?? "",
        s.vramUsedMb ?? "",
        s.gameRamUsedMb ?? "",
        s.ramUsedMb ?? "",
        s.isAfk ? 1 : 0,
      ].join(","),
    );
    const csv = [header, ...rows].join("\n");
    const safeName = game.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    const saved = await exportCsvFile(
      `IGT_${safeName}_${selectedSession.startedAt.slice(0, 10)}.csv`,
      csv,
    );
    if (saved) {
      setExportMsg(saved.split(/[\\/]/).pop() ?? saved);
      setTimeout(() => setExportMsg(null), 3500);
    }
  }

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      {/* Game Header Deck */}
      <div className="igt-panel flex flex-wrap items-center justify-between gap-4 p-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onBack}
            className="igt-btn-secondary !px-2.5"
            title={t("detail.back")}
            aria-label={t("detail.back")}
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          <GameCoverArt
            name={game.name}
            coverUrl={game.coverUrl}
            source={game.source}
            compact
            className="h-16 w-28 shrink-0 rounded-lg border border-[var(--border-subtle)]"
          />

          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold tracking-tight">{game.name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-[var(--ink-secondary)]">
              <span className="igt-well px-2 py-0.5 font-medium text-[var(--ink-primary)]">
                {STORE_LABELS[game.source] ?? game.source}
              </span>
              <span className="inline-flex items-center gap-1 font-mono">
                <Clock className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                {formatPlaytime(game.activePlaytimeS)}
              </span>
              <span className="inline-flex items-center gap-1 font-mono">
                <HardDrive className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                {formatBytes(game.installSize)}
              </span>
              <span className="font-mono">
                {sessions.length} {t("detail.sessionsLabel")}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isRunning ? (
            <button
              type="button"
              disabled={stopping}
              onClick={handleStop}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-[var(--signal-danger)] transition-colors hover:border-transparent hover:bg-red-600 hover:text-white disabled:opacity-60"
            >
              <Square className="h-3.5 w-3.5" fill="currentColor" />
              {stopping ? t("library.stopping") : t("library.stop")}
            </button>
          ) : (
            game.isInstalled && (
              <button
                type="button"
                onClick={() => launchGame(game.id)}
                className="igt-btn-primary"
              >
                <Play className="h-3.5 w-3.5" fill="currentColor" />
                {t("library.play")}
              </button>
            )
          )}
          <button
            type="button"
            onClick={() => onToggleFlag(game.id, "favorite")}
            className={
              game.isFavorite
                ? "inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-500"
                : "igt-btn-secondary"
            }
          >
            <Star className="h-3.5 w-3.5" fill={game.isFavorite ? "currentColor" : "none"} />
            {t("dashboard.favorite")}
          </button>
          <button
            type="button"
            onClick={() => onToggleFlag(game.id, "excluded")}
            className={game.isExcluded ? "igt-btn-danger" : "igt-btn-secondary"}
          >
            <Ban className="h-3.5 w-3.5" />
            {game.isExcluded ? t("library.excludedBadge") : t("library.exclude")}
          </button>
        </div>
      </div>

      {/* Session Selector + Chart + Asymmetric Telemetry Summary */}
      {sessions.length === 0 ? (
        <div className="igt-panel border-dashed py-14 text-center text-sm text-[var(--ink-secondary)]">
          {t("detail.noSessions")}
        </div>
      ) : (
        <>
          <div className="igt-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="igt-label">{t("detail.selectSession")}</label>
              <select
                value={selectedSessionId ?? ""}
                onChange={(e) => handleSelectSession(e.target.value)}
                className="igt-select px-3 py-1.5 font-mono text-xs font-medium"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {new Date(s.startedAt).toLocaleString()} · {formatPlaytime(s.activeS)}
                    {s.fpsAvg != null ? ` · ${Math.round(s.fpsAvg)} FPS` : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              {exportMsg && (
                <span className="text-[11px] font-medium text-[var(--accent-ink)]">
                  {t("settings.saved")}: {exportMsg}
                </span>
              )}
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={samples.length === 0}
                className="igt-btn-secondary"
              >
                <Download className="h-3.5 w-3.5" />
                {t("detail.exportCsv")}
              </button>
            </div>
          </div>

          {/* Chart Deck */}
          <div className="igt-panel p-5">
            {loadingSamples ? (
              <div className="flex h-64 items-center justify-center font-mono text-xs text-[var(--ink-muted)]">
                Loading telemetry…
              </div>
            ) : samples.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center text-center text-xs text-[var(--ink-secondary)]">
                <p>{t("detail.noSamplesNotice")}</p>
              </div>
            ) : (
              <Suspense
                fallback={
                  <div className="flex h-64 items-center justify-center font-mono text-xs text-[var(--ink-muted)]">
                    Loading chart…
                  </div>
                }
              >
                <FpsChart samples={samples} isDark={isDark} />
              </Suspense>
            )}
          </div>

          {/* Asymmetric Telemetry Summary Deck (Zero empty half-filled cards) */}
          {selectedSession && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Primary FPS Performance Module */}
              <div className="igt-panel flex flex-col justify-between p-5 lg:col-span-4">
                <div className="flex items-center justify-between">
                  <span className="igt-label">FPS Performance</span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                    {selectedSession.resolution ?? "--"}
                    {selectedSession.refreshHz ? ` · ${selectedSession.refreshHz}Hz` : ""}
                  </span>
                </div>

                <div className="my-3 flex items-baseline gap-2">
                  <span className="font-mono text-4xl font-semibold tracking-tight text-[var(--accent-ink)]">
                    {fmtNum(selectedSession.fpsAvg)}
                  </span>
                  <span className="igt-label">AVG FPS</span>
                </div>

                <div className="grid grid-cols-2 gap-2 border-t border-[var(--border-subtle)] pt-3">
                  <MiniStat label="MAX" value={fmtNum(selectedSession.fpsMax)} />
                  <MiniStat label="MIN" value={fmtNum(selectedSession.fpsMin)} />
                  <MiniStat
                    label="1% LOW"
                    value={fmtNum(selectedSession.fpsLow1)}
                    color="var(--signal-gpu)"
                  />
                  <MiniStat
                    label="0.1% LOW"
                    value={fmtNum(selectedSession.fpsLow01)}
                    color="var(--signal-hot)"
                  />
                </div>
              </div>

              {/* Secondary Grouped Hardware Modules: CPU · GPU · Memory */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 lg:col-span-8">
                <ChannelCard
                  title="CPU"
                  color="var(--signal-cpu)"
                  primary={fmtNum(selectedSession.cpuAvg, "%")}
                  primarySub="AVG USAGE"
                  rows={[
                    { label: "MAX USAGE", value: fmtNum(selectedSession.cpuMax, "%") },
                    { label: "TEMP MAX", value: fmtNum(selectedSession.cpuTempMax, "°C") },
                    { label: "AVG POWER", value: fmtNum(selectedSession.cpuPowerAvg, "W") },
                  ]}
                />
                <ChannelCard
                  title="GPU"
                  color="var(--signal-gpu)"
                  primary={fmtNum(selectedSession.gpuAvg, "%")}
                  primarySub="AVG USAGE"
                  rows={[
                    { label: "MAX USAGE", value: fmtNum(selectedSession.gpuMax, "%") },
                    { label: "TEMP MAX", value: fmtNum(selectedSession.gpuTempMax, "°C") },
                    { label: "AVG POWER", value: fmtNum(selectedSession.gpuPowerAvg, "W") },
                  ]}
                />
                <ChannelCard
                  title="MEMORY"
                  color="var(--signal-vram)"
                  primary={
                    selectedSession.vramMax != null
                      ? `${Math.round(selectedSession.vramMax)} MB`
                      : "--"
                  }
                  primarySub="VRAM PEAK"
                  rows={[
                    {
                      label: "GAME RAM",
                      value:
                        selectedSession.gameRamMax != null
                          ? `${Math.round(selectedSession.gameRamMax)} MB`
                          : "--",
                    },
                    {
                      label: "SYS RAM",
                      value:
                        selectedSession.ramMax != null
                          ? `${(selectedSession.ramMax / 1024).toFixed(1)} GB`
                          : "--",
                    },
                    {
                      label: "ACTIVE",
                      value: formatPlaytime(selectedSession.activeS),
                    },
                  ]}
                />
              </div>
            </div>
          )}

          {/* Structured Session History Table with Pagination */}
          <div className="igt-panel overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
              <span className="text-sm font-semibold">{t("detail.sessionHistory")}</span>
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                {sessions.length} {t("detail.sessionsLabel")}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-well)] text-[11px] font-semibold text-[var(--ink-muted)]">
                    <th className="py-2.5 pl-5 pr-3">Date</th>
                    <th className="px-3 py-2.5 text-right">{t("dashboard.activeDuration")}</th>
                    <th className="px-3 py-2.5 text-right">Performance</th>
                    <th className="py-2.5 pl-3 pr-5 text-right">{t("system.display")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {pagedSessions.map((s) => {
                    const isSelected = s.id === selectedSessionId;
                    return (
                      <tr
                        key={s.id}
                        onClick={() => setSelectedSessionId(s.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? "bg-[var(--accent-soft)] text-[var(--ink-primary)]"
                            : "hover:bg-[var(--surface-elevated)]"
                        }`}
                      >
                        <td className="py-2.5 pl-5 pr-3 font-mono font-medium">
                          {new Date(s.startedAt).toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold">
                          {formatPlaytime(s.activeS)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          <span
                            className={
                              s.fpsAvg != null
                                ? "font-semibold text-[var(--accent-ink)]"
                                : "text-[var(--ink-muted)]"
                            }
                          >
                            {s.fpsAvg != null ? `${Math.round(s.fpsAvg)} FPS` : "-- FPS"}
                          </span>
                          {s.fpsLow1 != null && (
                            <span className="ml-2 text-[var(--signal-gpu)]">
                              1% {Math.round(s.fpsLow1)}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[var(--ink-secondary)]">
                          {s.resolution ?? "--"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalHistoryPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-xs text-[var(--ink-secondary)]">
                <span className="font-mono">
                  {t("common.showingRange", {
                    from: historyStartIdx + 1,
                    to: Math.min(historyStartIdx + SESSIONS_PAGE_SIZE, sessions.length),
                    total: sessions.length,
                  })}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safeHistoryPage <= 1}
                    onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                    className="igt-btn-secondary !px-2.5 !py-1"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    {t("common.prev")}
                  </button>
                  <span className="px-2 font-mono text-[11px] font-semibold">
                    {t("common.pageOf", { page: safeHistoryPage, total: totalHistoryPages })}
                  </span>
                  <button
                    type="button"
                    disabled={safeHistoryPage >= totalHistoryPages}
                    onClick={() => setHistoryPage((p) => Math.min(totalHistoryPages, p + 1))}
                    className="igt-btn-secondary !px-2.5 !py-1"
                  >
                    {t("common.next")}
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Benchmarks filtered to this game */}
      <BenchmarksPanel
        isDark={isDark}
        games={[game]}
        hardware={hardware}
        filterGame={game}
      />
    </div>
  );
}

function MiniStat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="igt-well flex items-center justify-between px-2.5 py-1.5 font-mono text-xs">
      <span className="text-[10px] font-medium text-[var(--ink-muted)]">{label}</span>
      <span className="font-semibold" style={color ? { color } : undefined}>
        {value}
      </span>
    </div>
  );
}

function ChannelCard({
  title,
  color,
  primary,
  primarySub,
  rows,
}: {
  title: string;
  color: string;
  primary: string;
  primarySub: string;
  rows: { label: string; value: string }[];
}) {
  return (
    <div className="igt-panel flex flex-col justify-between p-4">
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
        <span className="igt-label">{title}</span>
      </div>

      <div className="my-3">
        <div className="font-mono text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
          {primary}
        </div>
        <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
          {primarySub}
        </div>
      </div>

      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between font-mono text-[11px]">
            <span className="text-[var(--ink-muted)]">{r.label}</span>
            <span className="font-semibold text-[var(--ink-primary)]">{r.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
