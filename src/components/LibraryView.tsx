import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Ban,
  Eye,
  EyeOff,
  FolderOpen,
  Gamepad2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  Star,
  Trash2,
  Trophy,
  X,
} from "lucide-react";
import {
  addManualGame,
  formatBytes,
  formatPlaytime,
  GameRecord,
  launchGame,
  pickExecutableFile,
  stopGame,
} from "../lib/tauri";
import GameCoverArt from "./GameCoverArt";
import ConfirmDialog from "./ConfirmDialog";

const STORE_LABELS: Record<string, string> = {
  steam: "Steam",
  epic: "Epic Games",
  ubisoft: "Ubisoft Connect",
  xbox: "Xbox / Game Pass",
  manual: "Manual",
};

interface LibraryViewProps {
  games: GameRecord[];
  filteredGames: GameRecord[];
  activeGameId: string | null;
  searchQuery: string;
  storeFilter: string;
  includeHidden: boolean;
  scanning: boolean;
  onSearchChange: (q: string) => void;
  onStoreFilterChange: (store: string) => void;
  onIncludeHiddenChange: (v: boolean) => void;
  onScan: () => void;
  onSelectGame: (id: string) => void;
  onToggleFlag: (id: string, flag: "favorite" | "hidden" | "excluded") => void;
  onToggleCompleted: (id: string, completed: boolean) => void;
  onDeleteGame: (id: string) => void;
  onManualAdded: () => void;
}

export default function LibraryView({
  games,
  filteredGames,
  activeGameId,
  searchQuery,
  storeFilter,
  includeHidden,
  scanning,
  onSearchChange,
  onStoreFilterChange,
  onIncludeHiddenChange,
  onScan,
  onSelectGame,
  onToggleFlag,
  onToggleCompleted,
  onDeleteGame,
  onManualAdded,
}: LibraryViewProps) {
  const { t } = useTranslation();
  const [showManualModal, setShowManualModal] = useState(false);
  const [pendingDeleteGame, setPendingDeleteGame] = useState<GameRecord | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  useEffect(() => {
    if (stoppingId && activeGameId !== stoppingId) {
      setStoppingId(null);
    }
  }, [activeGameId, stoppingId]);

  async function handleStop(gameId: string) {
    if (stoppingId) return;
    setStoppingId(gameId);
    try {
      await stopGame(gameId);
    } catch {
      setStoppingId(null);
    }
  }
  const [manualName, setManualName] = useState("");
  const [manualExe, setManualExe] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);

  useEffect(() => {
    if (!showManualModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowManualModal(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showManualModal]);

  async function handleBrowseExe() {
    const path = await pickExecutableFile();
    if (path) {
      setManualExe(path);
      if (!manualName.trim()) {
        const parts = path.split(/[\\/]/);
        const fileName = parts[parts.length - 1] ?? "";
        setManualName(fileName.replace(/\.exe$/i, ""));
      }
    }
  }

  async function handleAddManual(e: React.FormEvent) {
    e.preventDefault();
    setManualError(null);
    try {
      await addManualGame(manualName, manualExe);
      setShowManualModal(false);
      setManualName("");
      setManualExe("");
      onManualAdded();
    } catch (err) {
      setManualError(String(err));
    }
  }

  const totalSize = filteredGames.reduce((acc, g) => acc + (g.installSize || 0), 0);
  const storeTabs = [
    { id: "all", label: t("library.allStores") },
    { id: "steam", label: "Steam" },
    { id: "epic", label: "Epic" },
    { id: "ubisoft", label: "Ubisoft" },
    { id: "xbox", label: "Xbox" },
    { id: "manual", label: "Manual" },
  ];

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{t("library.title")}</h1>
            <span className="rounded-md bg-[var(--surface-panel)] px-2 py-0.5 font-mono text-xs text-[var(--ink-secondary)] border border-[var(--border-subtle)]">
              {filteredGames.length} / {games.length} · {formatBytes(totalSize)}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{t("library.subtitle")}</p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowManualModal(true)}
            className="igt-btn-secondary"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("library.addManual")}
          </button>
          <button
            type="button"
            onClick={onScan}
            disabled={scanning}
            className="igt-btn-primary"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
            {scanning ? t("library.scanning") : t("library.scanNow")}
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="igt-panel flex flex-wrap items-center justify-between gap-3 p-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t("library.searchPlaceholder")}
            className="igt-input w-full py-1.5 pl-9 pr-8 text-xs"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] p-0.5 text-xs">
            {storeTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onStoreFilterChange(tab.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  storeFilter === tab.id
                    ? "bg-[var(--surface-panel)] font-semibold text-[var(--ink-primary)] shadow-xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <label className="flex cursor-pointer items-center gap-1.5 px-1 text-xs text-[var(--ink-secondary)]">
            <input
              type="checkbox"
              checked={includeHidden}
              onChange={(e) => onIncludeHiddenChange(e.target.checked)}
              className="h-3.5 w-3.5 accent-emerald-500"
            />
            {t("library.showHidden")}
          </label>
        </div>
      </div>

      {/* Editorial Media-First Game Shelf */}
      {filteredGames.length === 0 ? (
        <div className="igt-panel flex flex-col items-center justify-center border-dashed py-16 text-center">
          <Gamepad2 className="h-9 w-9 text-[var(--ink-muted)]" />
          <h2 className="mt-3 text-sm font-semibold">{t("library.emptyTitle")}</h2>
          <p className="mt-1 max-w-md text-xs text-[var(--ink-secondary)]">
            {t("library.emptyBody")}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredGames.map((game) => (
            <article
              key={game.id}
              className={`igt-panel group flex flex-col overflow-hidden transition-colors hover:border-[var(--border-strong)] ${
                game.isHidden ? "opacity-60" : ""
              }`}
            >
              {/* 16:9 Full-Bleed Artwork Header */}
              <button
                type="button"
                onClick={() => onSelectGame(game.id)}
                className="relative block aspect-[16/9] w-full overflow-hidden text-left"
              >
                <GameCoverArt
                  name={game.name}
                  coverUrl={game.coverUrl}
                  source={game.source}
                  className="h-full w-full transition-transform duration-300 group-hover:scale-[1.03]"
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-black/25" />

                {/* Top Store & Status Badges */}
                <div className="absolute left-2.5 top-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-black/65 px-2 py-0.5 text-[10px] font-semibold text-zinc-100 backdrop-blur-xs">
                    {STORE_LABELS[game.source] ?? game.source}
                  </span>
                  {activeGameId === game.id && (
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-500/90 px-1.5 py-0.5 text-[10px] font-bold text-zinc-950">
                      <span className="h-1.5 w-1.5 rounded-full bg-zinc-950 animate-pulse" />
                      {t("library.playingBadge")}
                    </span>
                  )}
                  {!game.isInstalled && (
                    <span className="rounded bg-amber-500/85 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-950">
                      {t("library.uninstalled")}
                    </span>
                  )}
                  {game.isExcluded && (
                    <span className="rounded bg-red-500/85 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      {t("library.excludedBadge")}
                    </span>
                  )}
                </div>

                {game.isCompleted && (
                  <span
                    className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded bg-amber-400/90 px-1.5 py-0.5 text-[10px] font-bold text-zinc-950"
                    title={t("detail.completed")}
                  >
                    <Trophy className="h-3 w-3" />
                    {t("detail.completed")}
                  </span>
                )}

                {/* Title + Playtime anchored over dark gradient scrim */}
                <div className="absolute inset-x-0 bottom-0 px-3.5 pb-2.5 pt-6">
                  <div className="truncate text-sm font-bold text-white drop-shadow-xs">
                    {game.name}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-zinc-300">
                    <span>
                      {game.activePlaytimeS > 0
                        ? formatPlaytime(game.activePlaytimeS)
                        : t("dashboard.notPlayed")}
                    </span>
                    <span className="opacity-50">·</span>
                    <span>{formatBytes(game.installSize)}</span>
                  </div>
                </div>
              </button>

              {/* Restrained Control Footer (no screaming neon buttons at rest) */}
              <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2.5">
                {activeGameId === game.id ? (
                  <button
                    type="button"
                    disabled={stoppingId === game.id}
                    onClick={() => handleStop(game.id)}
                    title={t("library.stop")}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-xs font-semibold text-[var(--signal-danger)] transition-colors hover:border-transparent hover:bg-red-600 hover:text-white disabled:opacity-60"
                  >
                    <Square className="h-3 w-3" fill="currentColor" />
                    {stoppingId === game.id ? t("library.stopping") : t("library.stop")}
                  </button>
                ) : game.isInstalled ? (
                  <button
                    type="button"
                    onClick={() => launchGame(game.id)}
                    title={game.executables[0] ?? t("library.play")}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-primary)] transition-colors hover:border-transparent hover:bg-[var(--accent)] hover:text-white"
                  >
                    <Play className="h-3 w-3" fill="currentColor" />
                    {t("library.play")}
                  </button>
                ) : (
                  <span
                    className="truncate font-mono text-[11px] text-[var(--ink-muted)]"
                    title={game.executables[0] ?? ""}
                  >
                    {t("library.exesCount", { count: game.executables.length })}
                  </span>
                )}

                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => onToggleCompleted(game.id, !game.isCompleted)}
                    title={game.isCompleted ? t("detail.completed") : t("detail.markCompleted")}
                    aria-label={t("detail.markCompleted")}
                    className={`rounded p-1.5 transition-colors hover:bg-[var(--surface-elevated)] ${
                      game.isCompleted ? "text-[var(--signal-gpu)]" : "text-[var(--ink-muted)]"
                    }`}
                  >
                    <Trophy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleFlag(game.id, "favorite")}
                    title={t("library.favorite")}
                    aria-label={t("library.favorite")}
                    className={`rounded p-1.5 transition-colors hover:bg-[var(--surface-elevated)] ${
                      game.isFavorite ? "text-[var(--signal-gpu)]" : "text-[var(--ink-muted)]"
                    }`}
                  >
                    <Star className="h-3.5 w-3.5" fill={game.isFavorite ? "currentColor" : "none"} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleFlag(game.id, "excluded")}
                    title={t("library.exclude")}
                    aria-label={t("library.exclude")}
                    className={`rounded p-1.5 transition-colors hover:bg-[var(--surface-elevated)] ${
                      game.isExcluded ? "text-[var(--signal-danger)]" : "text-[var(--ink-muted)]"
                    }`}
                  >
                    <Ban className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleFlag(game.id, "hidden")}
                    title={t("library.hide")}
                    aria-label={t("library.hide")}
                    className="rounded p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                  >
                    {game.isHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  </button>
                  {(game.source === "manual" || !game.isInstalled) && (
                    <button
                      type="button"
                      onClick={() => setPendingDeleteGame(game)}
                      title={t("library.delete")}
                      aria-label={t("library.delete")}
                      className="rounded p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-red-500/15 hover:text-[var(--signal-danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Manual Add Game Modal */}
      {showManualModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
          onClick={() => setShowManualModal(false)}
        >
          <div
            className="igt-panel w-full max-w-md p-5"
            style={{ boxShadow: "var(--shadow-elevated)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">{t("library.manualModalTitle")}</h2>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                aria-label={t("library.cancel")}
                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleAddManual} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t("library.gameName")}
                </label>
                <input
                  type="text"
                  required
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  className="igt-input mt-1 w-full px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t("library.exePath")}
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="text"
                    required
                    value={manualExe}
                    onChange={(e) => setManualExe(e.target.value)}
                    placeholder="C:\Games\MyGame\game.exe"
                    className="igt-input flex-1 px-3 py-2 font-mono text-xs"
                  />
                  <button type="button" onClick={handleBrowseExe} className="igt-btn-secondary">
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t("library.browse")}
                  </button>
                </div>
              </div>
              {manualError && <p className="text-xs text-[var(--signal-danger)]">{manualError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="igt-btn-secondary"
                >
                  {t("library.cancel")}
                </button>
                <button type="submit" className="igt-btn-primary">
                  {t("library.add")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={pendingDeleteGame !== null}
        title={t("library.deleteConfirmTitle")}
        message={t("library.deleteConfirmBody")}
        detail={pendingDeleteGame?.name}
        confirmLabel={t("library.delete")}
        cancelLabel={t("library.cancel")}
        tone="danger"
        onConfirm={() => {
          if (pendingDeleteGame) {
            onDeleteGame(pendingDeleteGame.id);
          }
          setPendingDeleteGame(null);
        }}
        onCancel={() => setPendingDeleteGame(null)}
      />
    </div>
  );
}
