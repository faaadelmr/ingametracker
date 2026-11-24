import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Ban,
  Clock,
  Download,
  Gamepad2,
  HardDrive,
  Play,
  Star,
} from "lucide-react";
import {
  formatBytes,
  formatPlaytime,
  GameRecord,
  getSessionSamples,
  launchGame,
  listGameSessions,
  SampleRecord,
  SessionRecord,
} from "../lib/tauri";

const FpsChart = lazy(() => import("./FpsChart"));

interface GameDetailProps {
  game: GameRecord;
  isDark: boolean;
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

export default function GameDetail({ game, isDark, onBack, onToggleFlag }: GameDetailProps) {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [samples, setSamples] = useState<SampleRecord[]>([]);
  const [loadingSamples, setLoadingSamples] = useState(false);

  useEffect(() => {
    listGameSessions(game.id, 50).then((list) => {
      setSessions(list);
      setSelectedSessionId(list[0]?.id ?? null);
    });
  }, [game.id]);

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

  function handleExportCsv() {
    if (!selectedSession || samples.length === 0) return;
    const header =
      "timestamp,fps,frametime_ms,cpu_usage,cpu_temp,cpu_clock_mhz,gpu_usage,gpu_temp,gpu_clock_mhz,vram_used_mb,game_ram_used_mb,system_ram_used_mb,is_afk";
    const rows = samples.map((s) =>
      [
        s.ts,
        s.fps ?? "",
        s.frametimeMs ?? "",
        s.cpuUsage ?? "",
        s.cpuTemp ?? "",
        s.cpuClockMhz ?? "",
        s.gpuUsage ?? "",
        s.gpuTemp ?? "",
        s.gpuClockMhz ?? "",
        s.vramUsedMb ?? "",
        s.gameRamUsedMb ?? "",
        s.ramUsedMb ?? "",
        s.isAfk ? 1 : 0,
      ].join(","),
    );
    const csv = [header, ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = game.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    a.href = url;
    a.download = `IGT_${safeName}_${selectedSession.startedAt.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-4">
          <button
            onClick={onBack}
            className="mt-1 rounded-lg border border-zinc-300 bg-white p-2 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
            title={t("detail.back")}
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          {game.coverUrl ? (
            <img
              src={game.coverUrl}
              alt={game.name}
              className="h-16 w-28 shrink-0 rounded-lg object-cover bg-zinc-800"
            />
          ) : (
            <div className="flex h-16 w-28 shrink-0 items-center justify-center rounded-lg bg-zinc-200 text-zinc-500 dark:bg-zinc-800">
              <Gamepad2 className="h-7 w-7" />
            </div>
          )}

          <div>
            <h1 className="text-2xl font-bold tracking-tight">{game.name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="rounded bg-zinc-200/80 px-2 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                {STORE_LABELS[game.source] ?? game.source}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" />
                {formatPlaytime(game.activePlaytimeS)}
              </span>
              <span className="inline-flex items-center gap-1">
                <HardDrive className="h-3.5 w-3.5" />
                {formatBytes(game.installSize)}
              </span>
              <span>
                {sessions.length} {t("detail.sessionsLabel")}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {game.isInstalled && (
            <button
              onClick={() => launchGame(game.id)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <Play className="h-3.5 w-3.5" fill="currentColor" />
              {t("library.play")}
            </button>
          )}
          <button
            onClick={() => onToggleFlag(game.id, "favorite")}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
              game.isFavorite
                ? "border-amber-500/40 bg-amber-500/10 text-amber-500"
                : "border-zinc-300 bg-white text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            }`}
          >
            <Star className="h-3.5 w-3.5" fill={game.isFavorite ? "currentColor" : "none"} />
            {t("dashboard.favorite")}
          </button>
          <button
            onClick={() => onToggleFlag(game.id, "excluded")}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
              game.isExcluded
                ? "border-red-500/40 bg-red-500/10 text-red-500"
                : "border-zinc-300 bg-white text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            }`}
          >
            <Ban className="h-3.5 w-3.5" />
            {game.isExcluded ? t("library.excludedBadge") : t("library.exclude")}
          </button>
        </div>
      </div>

      {/* Session Selector + Export CSV */}
      {sessions.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-300 py-14 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          {t("detail.noSessions")}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                {t("detail.selectSession")}
              </label>
              <select
                value={selectedSessionId ?? ""}
                onChange={(e) => setSelectedSessionId(e.target.value)}
                className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-800"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {new Date(s.startedAt).toLocaleString()} · {formatPlaytime(s.activeS)}
                    {s.fpsAvg != null ? ` · ${Math.round(s.fpsAvg)} FPS` : ""}
                  </option>
                ))}
              </select>
            </div>

            <button
              onClick={handleExportCsv}
              disabled={samples.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
            >
              <Download className="h-3.5 w-3.5" />
              {t("detail.exportCsv")}
            </button>
          </div>

          {/* Chart Card */}
          <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
            {loadingSamples ? (
              <div className="flex h-64 items-center justify-center text-xs text-zinc-500">
                ...
              </div>
            ) : samples.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center text-center text-xs text-zinc-500 dark:text-zinc-400">
                <p>{t("detail.noSamplesNotice")}</p>
              </div>
            ) : (
              <Suspense
                fallback={
                  <div className="flex h-64 items-center justify-center text-xs text-zinc-500">
                    ...
                  </div>
                }
              >
                <FpsChart samples={samples} isDark={isDark} />
              </Suspense>
            )}
          </div>

          {/* Razer Cortex-style 6 Telemetry Summary Cards */}
          {selectedSession && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <TelemetryCard
                title="FPS"
                primary={fmtNum(selectedSession.fpsAvg)}
                primarySub="AVG"
                rows={[
                  { label: "MAX", value: fmtNum(selectedSession.fpsMax) },
                  { label: "MIN", value: fmtNum(selectedSession.fpsMin) },
                  { label: "1% LOW", value: fmtNum(selectedSession.fpsLow1) },
                  { label: "0.1% LOW", value: fmtNum(selectedSession.fpsLow01) },
                ]}
                accent
              />
              <TelemetryCard
                title="CPU USAGE"
                primary={fmtNum(selectedSession.cpuAvg, "%")}
                primarySub="AVG"
                rows={[{ label: "MAX", value: fmtNum(selectedSession.cpuMax, "%") }]}
              />
              <TelemetryCard
                title="CPU TEMP"
                primary={fmtNum(selectedSession.cpuTempMax, "°C")}
                primarySub="MAX"
                rows={[]}
              />
              <TelemetryCard
                title="GPU USAGE"
                primary={fmtNum(selectedSession.gpuAvg, "%")}
                primarySub="AVG"
                rows={[{ label: "MAX", value: fmtNum(selectedSession.gpuMax, "%") }]}
              />
              <TelemetryCard
                title="GPU TEMP"
                primary={fmtNum(selectedSession.gpuTempMax, "°C")}
                primarySub="MAX"
                rows={[]}
              />
              <TelemetryCard
                title="MEMORY"
                primary={
                  selectedSession.vramMax != null
                    ? `${Math.round(selectedSession.vramMax)} MB`
                    : "--"
                }
                primarySub="VRAM MAX"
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
                ]}
              />
            </div>
          )}

          {/* Session History Table */}
          <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              {t("detail.sessionHistory")}
            </div>
            <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {sessions.map((s) => {
                const isSelected = s.id === selectedSessionId;
                return (
                  <button
                    key={s.id}
                    onClick={() => setSelectedSessionId(s.id)}
                    className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-xs transition-colors ${
                      isSelected
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : "hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
                    }`}
                  >
                    <div className="font-medium">{new Date(s.startedAt).toLocaleString()}</div>
                    <div className="flex items-center gap-4 font-mono">
                      <span>{formatPlaytime(s.activeS)}</span>
                      <span>
                        {s.fpsAvg != null ? `${Math.round(s.fpsAvg)} FPS` : "-- FPS"}
                        {s.fpsLow1 != null ? ` · 1% ${Math.round(s.fpsLow1)}` : ""}
                      </span>
                      <span className="text-zinc-400">{s.resolution ?? "--"}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function TelemetryCard({
  title,
  primary,
  primarySub,
  rows,
  accent,
}: {
  title: string;
  primary: string;
  primarySub: string;
  rows: { label: string; value: string }[];
  accent?: boolean;
}) {
  return (
    <div className="flex flex-col rounded-xl border border-zinc-200 bg-white p-4 text-center dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
        {title}
      </div>
      <div className="flex flex-1 flex-col justify-center py-3">
        <div
          className={`font-mono text-2xl font-bold ${
            accent ? "text-emerald-500" : "text-zinc-900 dark:text-zinc-100"
          }`}
        >
          {primary}
        </div>
        <div className="text-[10px] text-zinc-400">{primarySub}</div>
      </div>
      {rows.length > 0 && (
        <div className="space-y-1 border-t border-zinc-100 pt-2 text-[11px] dark:border-zinc-800">
          {rows.map((r) => (
            <div key={r.label} className="flex justify-between font-mono">
              <span className="text-zinc-400">{r.label}</span>
              <span className="font-semibold">{r.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
