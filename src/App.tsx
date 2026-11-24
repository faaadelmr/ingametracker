import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Ban,
  BarChart3,
  Clock,
  Cpu,
  Eye,
  EyeOff,
  FolderOpen,
  Gamepad2,
  Gauge,
  HardDrive,
  Layers,
  LayoutDashboard,
  Library,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Star,
  Timer,
  Trash2,
  Trophy,
  X,
} from "lucide-react";
import { detectSystemLanguage } from "./i18n";
import ActivityHeatmap from "./components/ActivityHeatmap";
import GameDetail from "./components/GameDetail";
import OverlaySettingsPanel from "./components/OverlaySettingsPanel";
import SyncBackupPanel from "./components/SyncBackupPanel";
import SystemPermissionsPanel from "./components/SystemPermissionsPanel";
import {
  ActiveSessionSnapshot,
  addManualGame,
  AppInfo,
  AppSettings,
  DashboardStats,
  DEFAULT_SETTINGS,
  deleteGame,
  detectHardware,
  formatBytes,
  formatPlaytime,
  GameRecord,
  getActiveSession,
  getAppInfo,
  getAutostartEnabled,
  getDashboardStats,
  getGlobalPlaytime,
  getLiveSensors,
  getSettings,
  HardwareSnapshot,
  launchGame,
  listGames,
  listRecentSessions,
  onSessionEnded,
  onSessionUpdate,
  openExternalUrl,
  pickExecutableFile,
  saveSettings,
  scanLibraries,
  SensorReading,
  SessionRecord,
  setAutostartEnabled,
  setOverlayPreview,
  toggleGameFlag,
} from "./lib/tauri";

type Tab = "dashboard" | "statistics" | "library" | "system" | "settings";

function applyTheme(theme: AppSettings["theme"]): boolean {
  const root = document.documentElement;
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const useDark = theme === "dark" || (theme === "system" && prefersDark);
  root.classList.toggle("dark", useDark);
  return useDark;
}

const STORE_LABELS: Record<string, string> = {
  steam: "Steam",
  epic: "Epic Games",
  ubisoft: "Ubisoft Connect",
  xbox: "Xbox / Game Pass",
  manual: "Manual",
};

export default function App() {
  const { t, i18n } = useTranslation();
  const [activeTab, setActiveTab] = useState<Tab>("dashboard");
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);
  const [isDark, setIsDark] = useState(true);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [autostart, setAutostart] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [savedIndicator, setSavedIndicator] = useState(false);

  // Phase 1 & 2 state
  const [includeHidden, setIncludeHidden] = useState(false);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [games, setGames] = useState<GameRecord[]>([]);
  const [recentSessions, setRecentSessions] = useState<SessionRecord[]>([]);
  const [globalPlaytime, setGlobalPlaytime] = useState<[number, number]>([0, 0]);
  const [overlayPreviewOn, setOverlayPreviewOn] = useState(false);
  const [activeSession, setActiveSession] = useState<ActiveSessionSnapshot | null>(null);
  const [hardware, setHardware] = useState<HardwareSnapshot | null>(null);
  const [liveSensors, setLiveSensors] = useState<SensorReading | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [mainVisible, setMainVisible] = useState<boolean>(() => !document.hidden);

  // Library filters & manual modal
  const [searchQuery, setSearchQuery] = useState("");
  const [storeFilter, setStoreFilter] = useState("all");
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualExe, setManualExe] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);

  const refreshData = useCallback(async (hidden: boolean) => {
    const [dashStats, gameList, sessions, globalPt] = await Promise.all([
      getDashboardStats(hidden),
      listGames(hidden),
      listRecentSessions(15),
      getGlobalPlaytime(),
    ]);
    setStats(dashStats);
    setGames(gameList);
    setRecentSessions(sessions);
    setGlobalPlaytime(globalPt);
  }, []);

  const refreshHardware = useCallback(async () => {
    const hw = await detectHardware();
    setHardware(hw);
  }, []);

  useEffect(() => {
    Promise.all([getAppInfo(), getSettings(), getAutostartEnabled()]).then(
      ([info, loadedSettings, autoEnabled]) => {
        setAppInfo(info);
        setSettings(loadedSettings);
        setAutostart(autoEnabled);
        setIsDark(applyTheme(loadedSettings.theme));
        const resolvedLang =
          loadedSettings.language === "auto" ? detectSystemLanguage() : loadedSettings.language;
        i18n.changeLanguage(resolvedLang);
      },
    );
    refreshData(false);
    refreshHardware();
    getActiveSession().then(setActiveSession);
  }, [i18n, refreshData, refreshHardware]);

  // Pause polling & DOM updates when main window is hidden in System Tray (~0% idle WebView CPU)
  useEffect(() => {
    const onVis = () => setMainVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);

    let unlistenVis: (() => void) | undefined;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<boolean>("main-visibility", (ev) => {
          setMainVisible(Boolean(ev.payload));
        }),
      )
      .then((fn) => {
        unlistenVis = fn;
      })
      .catch(() => {});

    return () => {
      document.removeEventListener("visibilitychange", onVis);
      unlistenVis?.();
    };
  }, []);

  useEffect(() => {
    if (!mainVisible) return;
    getActiveSession().then(setActiveSession);
    if (activeTab !== "system" && activeTab !== "dashboard") return;
    getLiveSensors().then(setLiveSensors);
    const id = setInterval(() => {
      getLiveSensors().then(setLiveSensors);
    }, 2000);
    return () => clearInterval(id);
  }, [activeTab, mainVisible]);

  useEffect(() => {
    let unlistenUpdate: (() => void) | undefined;
    let unlistenEnded: (() => void) | undefined;

    onSessionUpdate((snap) => {
      if (mainVisible) setActiveSession(snap);
    }).then((fn) => {
      unlistenUpdate = fn;
    });
    onSessionEnded(() => {
      setActiveSession(null);
      if (mainVisible) refreshData(includeHidden);
    }).then((fn) => {
      unlistenEnded = fn;
    });

    return () => {
      unlistenUpdate?.();
      unlistenEnded?.();
    };
  }, [includeHidden, mainVisible, refreshData]);

  useEffect(() => {
    refreshData(includeHidden);
  }, [includeHidden, refreshData]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => {
      if (settings.theme === "system") setIsDark(applyTheme("system"));
    };
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, [settings.theme]);

  async function updateSettings(patch: Partial<AppSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    if (patch.theme) setIsDark(applyTheme(patch.theme));
    if (patch.language) {
      const resolved = patch.language === "auto" ? detectSystemLanguage() : patch.language;
      i18n.changeLanguage(resolved);
    }
    await saveSettings(next);
    setSavedIndicator(true);
    setTimeout(() => setSavedIndicator(false), 1500);
  }

  async function toggleAutostart(next: boolean) {
    setAutostart(next);
    await setAutostartEnabled(next);
  }

  async function handleScan() {
    setScanning(true);
    setScanMessage(null);
    try {
      const summary = await scanLibraries();
      await refreshData(includeHidden);
      setScanMessage(
        t("dashboard.scanResult", {
          total: summary.totalFound,
          added: summary.added,
          updated: summary.updated,
        }),
      );
    } finally {
      setScanning(false);
    }
  }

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
      await refreshData(includeHidden);
    } catch (err) {
      setManualError(String(err));
    }
  }

  async function handleToggleFlag(gameId: string, flag: "favorite" | "hidden" | "excluded") {
    await toggleGameFlag(gameId, flag);
    await refreshData(includeHidden);
  }

  async function handleDeleteGame(gameId: string) {
    await deleteGame(gameId);
    await refreshData(includeHidden);
  }

  const filteredGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return games.filter((g) => {
      if (storeFilter !== "all" && g.source !== storeFilter) return false;
      if (q && !g.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [games, searchQuery, storeFilter]);

  const navItems: { id: Tab; label: string; icon: typeof LayoutDashboard }[] = [
    { id: "dashboard", label: t("nav.dashboard"), icon: LayoutDashboard },
    { id: "statistics", label: t("nav.statistics"), icon: BarChart3 },
    { id: "library", label: t("nav.library"), icon: Library },
    { id: "system", label: t("nav.system"), icon: Cpu },
    { id: "settings", label: t("nav.settings"), icon: SettingsIcon },
  ];

  const featuredGames = useMemo(() => {
    const playedOrFav = games.filter((g) => !g.isExcluded && (g.activePlaytimeS > 0 || g.isFavorite));
    const list = playedOrFav.length > 0 ? playedOrFav : games.filter((g) => !g.isExcluded);
    return list.slice(0, 6);
  }, [games]);

  const lastFpsSession = useMemo(
    () => recentSessions.find((s) => s.fpsAvg != null) ?? null,
    [recentSessions],
  );

  async function handleQuickOverlayToggle() {
    const next = !overlayPreviewOn;
    setOverlayPreviewOn(next);
    await setOverlayPreview(next);
  }

  const pct = (part: number, total: number) =>
    total > 0 ? `${Math.round((part / total) * 100)}%` : "0%";

  return (
    <div className="flex h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      {/* Sidebar */}
      <aside className="flex w-56 flex-col border-r border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center gap-2.5 border-b border-zinc-200 px-4 py-4 dark:border-zinc-800">
          <svg viewBox="0 0 36 36" className="h-8 w-8 shrink-0" aria-label="IGT Logo">
            <rect x="2" y="2" width="32" height="32" rx="8.5" fill="#141418" />
            {/* Color-blended inner divider lines (inset inside outer border, zero overshoot) */}
            <line x1="18" y1="3" x2="18" y2="18" stroke="#22c55e" strokeWidth="1.5" strokeLinecap="butt" />
            <line x1="18" y1="18" x2="33" y2="18" stroke="#f97316" strokeWidth="1.5" strokeLinecap="butt" />
            <line x1="18" y1="18" x2="18" y2="33" stroke="#eab308" strokeWidth="1.5" strokeLinecap="butt" />
            <line x1="3" y1="18" x2="18" y2="18" stroke="#06b6d4" strokeWidth="1.5" strokeLinecap="butt" />
            <circle cx="18" cy="18" r="1.5" fill="#ffffff" />
            {/* Rounded outer borders drawn on top to cleanly cap divider ends */}
            <path d="M 2 18 L 2 10.5 A 8.5 8.5 0 0 1 10.5 2 L 18 2" fill="none" stroke="#38bdf8" strokeWidth="1.8" />
            <path d="M 18 2 L 25.5 2 A 8.5 8.5 0 0 1 34 10.5 L 34 18" fill="none" stroke="#facc15" strokeWidth="1.8" />
            <path d="M 34 18 L 34 25.5 A 8.5 8.5 0 0 1 25.5 34 L 18 34" fill="none" stroke="#f87171" strokeWidth="1.8" />
            <path d="M 18 34 L 10.5 34 A 8.5 8.5 0 0 1 2 25.5 L 2 18" fill="none" stroke="#22c55e" strokeWidth="1.8" />
            {/* Letters */}
            <text x="10" y="13.5" textAnchor="middle" fill="#38bdf8" fontSize="9.5" fontWeight="700" fontFamily="Segoe UI, sans-serif">Y</text>
            <text x="26" y="13.5" textAnchor="middle" fill="#facc15" fontSize="9.5" fontWeight="700" fontFamily="Segoe UI, sans-serif">A</text>
            <text x="10" y="29" textAnchor="middle" fill="#22c55e" fontSize="9.5" fontWeight="700" fontFamily="Segoe UI, sans-serif">X</text>
            <text x="26" y="29" textAnchor="middle" fill="#f87171" fontSize="9.5" fontWeight="700" fontFamily="Segoe UI, sans-serif">B</text>
          </svg>
          <div>
            <div className="text-sm font-bold tracking-tight">{t("app.name")}</div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">In Game Tracker</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  setSelectedGameId(null);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  active && !selectedGameId
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/70"
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="group flex items-center justify-between gap-1 border-t border-zinc-200 px-3 py-3 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          <span className="truncate">
            v{appInfo?.version ?? "0.1.0"} · {appInfo?.phase ?? "Windows x64"}
          </span>
          <a
            href="https://faaadelmr.pages.dev"
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              e.preventDefault();
              openExternalUrl("https://faaadelmr.pages.dev");
            }}
            className="shrink-0 opacity-0 transition-opacity duration-200 group-hover:opacity-100 hover:text-emerald-500 hover:underline"
            title="https://faaadelmr.pages.dev"
          >
            by faaadelmr
          </a>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-6">
        {activeSession && (
          <div className="mx-auto mb-5 flex max-w-6xl flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="relative flex h-2.5 w-2.5">
                <span
                  className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${
                    activeSession.isAfk ? "bg-amber-400" : "animate-ping bg-emerald-400"
                  }`}
                />
                <span
                  className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
                    activeSession.isAfk ? "bg-amber-500" : "bg-emerald-500"
                  }`}
                />
              </span>
              <div>
                <div className="flex items-center gap-2 text-sm font-bold">
                  <span>{activeSession.gameName}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      activeSession.isAfk
                        ? "bg-amber-500/20 text-amber-600 dark:text-amber-300"
                        : "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                    }`}
                  >
                    {activeSession.isAfk ? t("dashboard.statusAfk") : t("dashboard.statusActive")}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-600 dark:text-zinc-400">
                  {t("dashboard.nowPlaying")} · PID {activeSession.pid}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-5 font-mono text-xs">
              {activeSession.liveFps != null && (
                <div>
                  <span className="text-zinc-500 dark:text-zinc-400">FPS: </span>
                  <span className="font-bold text-emerald-600 dark:text-emerald-400">
                    {Math.round(activeSession.liveFps)}
                  </span>
                </div>
              )}
              {activeSession.liveSensors.gpuUsage != null && (
                <div>
                  <span className="text-zinc-500 dark:text-zinc-400">GPU: </span>
                  <span className="font-semibold">
                    {Math.round(activeSession.liveSensors.gpuUsage)}%
                    {activeSession.liveSensors.gpuTemp != null
                      ? ` ${Math.round(activeSession.liveSensors.gpuTemp)}°C`
                      : ""}
                  </span>
                </div>
              )}
              <div>
                <span className="text-zinc-500 dark:text-zinc-400">{t("dashboard.sessionTime")}: </span>
                <span className="font-semibold">{formatPlaytime(activeSession.activeS)}</span>
              </div>
              <div>
                <span className="text-zinc-500 dark:text-zinc-400">{t("dashboard.today")}: </span>
                <span className="font-semibold">{formatPlaytime(activeSession.todayPlaytimeS)}</span>
              </div>
              <div>
                <span className="text-zinc-500 dark:text-zinc-400">{t("dashboard.allTime")}: </span>
                <span className="font-semibold">{formatPlaytime(activeSession.allTimePlaytimeS)}</span>
              </div>
            </div>
          </div>
        )}
        {selectedGameId && games.find((g) => g.id === selectedGameId) ? (
          <GameDetail
            game={games.find((g) => g.id === selectedGameId)!}
            isDark={isDark}
            onBack={() => setSelectedGameId(null)}
            onToggleFlag={handleToggleFlag}
          />
        ) : null}

        {!selectedGameId && activeTab === "dashboard" && (
          <div className="mx-auto max-w-6xl space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{t("home.title")}</h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">{t("home.subtitle")}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={handleQuickOverlayToggle}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                    overlayPreviewOn
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                      : "border-zinc-300 bg-white hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  {t("home.toggleOverlay")}
                </button>
                <button
                  onClick={handleScan}
                  disabled={scanning}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                  {scanning ? t("dashboard.scanning") : t("dashboard.scanNow")}
                </button>
              </div>
            </div>

            {scanMessage && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                {scanMessage}
              </div>
            )}

            {/* 4 Key KPI Cards */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard
                icon={Timer}
                label={t("home.todayPlaytime")}
                value={formatPlaytime(activeSession?.globalTodayPlaytimeS ?? globalPlaytime[0])}
              />
              <KpiCard
                icon={Clock}
                label={t("home.allTimePlaytime")}
                value={formatPlaytime(activeSession?.globalAllTimePlaytimeS ?? globalPlaytime[1])}
              />
              <KpiCard
                icon={Gamepad2}
                label={t("home.installedGames")}
                value={String(stats?.installedGames ?? 0)}
                sub={formatBytes(stats?.totalInstallSize ?? 0)}
              />
              <KpiCard
                icon={Gauge}
                label={t("home.lastSessionFps")}
                value={
                  lastFpsSession?.fpsAvg != null ? `${Math.round(lastFpsSession.fpsAvg)} FPS` : "--"
                }
                sub={
                  lastFpsSession
                    ? `${lastFpsSession.gameName}${
                        lastFpsSession.fpsLow1 != null
                          ? ` · 1% ${Math.round(lastFpsSession.fpsLow1)}`
                          : ""
                      }`
                    : undefined
                }
                accent
              />
            </div>

            {/* Live Hardware Strip */}
            {hardware && (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-white px-4 py-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 font-mono">
                  <div>
                    <span className="font-semibold text-sky-500">{hardware.live.cpuShortName}</span>{" "}
                    <span>
                      {liveSensors?.cpuUsage != null ? `${Math.round(liveSensors.cpuUsage)}%` : "--"}
                      {liveSensors?.cpuTemp != null ? ` ${Math.round(liveSensors.cpuTemp)}°C` : ""}
                    </span>
                  </div>
                  <div>
                    <span className="font-semibold text-amber-500">
                      {hardware.live.primaryGpuShortName}
                    </span>{" "}
                    <span>
                      {liveSensors?.gpuUsage != null ? `${Math.round(liveSensors.gpuUsage)}%` : "--"}
                      {liveSensors?.gpuTemp != null ? ` ${Math.round(liveSensors.gpuTemp)}°C` : ""}
                    </span>
                  </div>
                  <div>
                    <span className="font-semibold text-cyan-500">
                      {hardware.live.ramShortLabel}
                    </span>{" "}
                    <span>
                      {liveSensors?.ramUsedMb != null
                        ? `${(liveSensors.ramUsedMb / 1024).toFixed(1)}/${Math.round(
                            hardware.live.ramTotalMb / 1024,
                          )}GB`
                        : "--"}
                    </span>
                  </div>
                </div>
                <button
                  onClick={() => setActiveTab("system")}
                  className="text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                >
                  {t("nav.system")} →
                </button>
              </div>
            )}

            {/* Recently Played / Favorites */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  {t("home.recentlyPlayed")}
                </h2>
                <button
                  onClick={() => setActiveTab("library")}
                  className="text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                >
                  {t("home.viewAll")} →
                </button>
              </div>
              {featuredGames.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-300 p-8 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  {t("dashboard.noGamesYet")}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {featuredGames.map((game) => (
                    <button
                      key={game.id}
                      onClick={() => setSelectedGameId(game.id)}
                      className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white p-3 text-left transition-colors hover:border-emerald-500/40 dark:border-zinc-800 dark:bg-zinc-900/60"
                    >
                      {game.coverUrl ? (
                        <img
                          src={game.coverUrl}
                          alt={game.name}
                          className="h-12 w-20 shrink-0 rounded-md object-cover bg-zinc-800"
                          loading="lazy"
                        />
                      ) : (
                        <div className="flex h-12 w-20 shrink-0 items-center justify-center rounded-md bg-zinc-200 text-zinc-500 dark:bg-zinc-800">
                          <Gamepad2 className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold">{game.name}</div>
                        <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          {game.activePlaytimeS > 0
                            ? formatPlaytime(game.activePlaytimeS)
                            : t("dashboard.notPlayed")}
                          {" · "}
                          {formatBytes(game.installSize)}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Recent Sessions */}
            <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
              <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                <Clock className="h-4 w-4 text-emerald-500" />
                {t("dashboard.recentSessions")}
              </div>
              {recentSessions.length === 0 ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {t("dashboard.noSessionsYet")}
                </p>
              ) : (
                <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {recentSessions.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => setSelectedGameId(s.gameId)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 py-2.5 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
                    >
                      <div>
                        <span className="font-semibold">{s.gameName}</span>
                        <span className="ml-2 text-zinc-500 dark:text-zinc-400">
                          {new Date(s.startedAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center gap-4 font-mono">
                        {s.fpsAvg != null && (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            {Math.round(s.fpsAvg)} FPS
                            {s.fpsLow1 != null ? ` (1% ${Math.round(s.fpsLow1)})` : ""}
                          </span>
                        )}
                        <span>
                          {t("dashboard.activeDuration")}:{" "}
                          <strong className="text-emerald-600 dark:text-emerald-400">
                            {formatPlaytime(s.activeS)}
                          </strong>
                        </span>
                        {s.durationS !== s.activeS && (
                          <span className="text-zinc-400">({formatPlaytime(s.durationS)})</span>
                        )}
                        {s.resolution && (
                          <span className="text-zinc-500 dark:text-zinc-400">{s.resolution}</span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {!selectedGameId && activeTab === "statistics" && (
          <div className="mx-auto max-w-6xl space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{t("dashboard.title")}</h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  {t("dashboard.subtitle")}
                </p>
              </div>
              <div className="flex items-center gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
                  <input
                    type="checkbox"
                    checked={includeHidden}
                    onChange={(e) => setIncludeHidden(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  {t("dashboard.includeHidden")}
                </label>
                <button
                  onClick={handleScan}
                  disabled={scanning}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                  {scanning ? t("dashboard.scanning") : t("dashboard.scanNow")}
                </button>
              </div>
            </div>

            {scanMessage && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                {scanMessage}
              </div>
            )}

            {/* Playnite-style 4-column statistics grid */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
              {/* Overview */}
              <Panel title={t("dashboard.overview")}>
                <MetricRow label={t("dashboard.all")} value={String(stats?.totalGames ?? 0)} />
                <MetricRow
                  label={t("dashboard.installed")}
                  value={String(stats?.installedGames ?? 0)}
                  sub={pct(stats?.installedGames ?? 0, stats?.totalGames ?? 0)}
                />
                <MetricRow
                  label={t("dashboard.notInstalled")}
                  value={String(stats?.notInstalledGames ?? 0)}
                  sub={pct(stats?.notInstalledGames ?? 0, stats?.totalGames ?? 0)}
                />
                <MetricRow
                  label={t("dashboard.hidden")}
                  value={String(stats?.hiddenGames ?? 0)}
                  sub={pct(stats?.hiddenGames ?? 0, stats?.totalGames ?? 0)}
                />
                <MetricRow
                  label={t("dashboard.favorite")}
                  value={String(stats?.favoriteGames ?? 0)}
                  sub={pct(stats?.favoriteGames ?? 0, stats?.totalGames ?? 0)}
                />
                <div className="my-2 border-t border-zinc-200 dark:border-zinc-800" />
                <MetricRow
                  label={t("dashboard.totalPlaytime")}
                  value={formatPlaytime(stats?.totalPlaytimeS ?? 0)}
                />
                <MetricRow
                  label={t("dashboard.avgPlaytime")}
                  value={formatPlaytime(stats?.avgPlaytimeS ?? 0)}
                />
                <div className="my-2 border-t border-zinc-200 dark:border-zinc-800" />
                <MetricRow
                  label={t("dashboard.totalInstallSize")}
                  value={formatBytes(stats?.totalInstallSize ?? 0)}
                  highlight
                />
              </Panel>

              {/* Performance & Session Summary */}
              <Panel title={t("dashboard.perfSummary")}>
                <MetricRow
                  label={t("dashboard.totalSessions")}
                  value={String(stats?.totalSessions ?? 0)}
                />
                <MetricRow
                  label={t("dashboard.avgSession")}
                  value={stats && stats.avgSessionS > 0 ? formatPlaytime(stats.avgSessionS) : "--"}
                />
                <MetricRow
                  label={t("dashboard.longestSession")}
                  value={
                    stats && stats.longestSessionS > 0 ? formatPlaytime(stats.longestSessionS) : "--"
                  }
                />
                {stats?.longestSessionGame && (
                  <div className="truncate text-right text-[11px] text-zinc-400 dark:text-zinc-500">
                    {stats.longestSessionGame}
                  </div>
                )}
                <div className="my-2 border-t border-zinc-200 dark:border-zinc-800" />
                <MetricRow
                  label={t("dashboard.avgFps")}
                  value={stats?.avgFps != null ? `${Math.round(stats.avgFps)} FPS` : "--"}
                  highlight
                />
                <MetricRow
                  label={t("dashboard.avgLow1")}
                  value={stats?.avgFpsLow1 != null ? `${Math.round(stats.avgFpsLow1)} FPS` : "--"}
                />
                <MetricRow
                  label={t("dashboard.peakGpuTemp")}
                  value={stats?.peakGpuTemp != null ? `${Math.round(stats.peakGpuTemp)}°C` : "--"}
                />
                <MetricRow
                  label={t("dashboard.peakCpuTemp")}
                  value={stats?.peakCpuTemp != null ? `${Math.round(stats.peakCpuTemp)}°C` : "--"}
                />
              </Panel>

              {/* Top Play Time */}
              <Panel title={t("dashboard.topPlaytime")}>
                {!stats || stats.topPlaytime.length === 0 ? (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {t("dashboard.noGamesYet")}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {stats.topPlaytime.map((g) => (
                      <button
                        key={g.id}
                        onClick={() => setSelectedGameId(g.id)}
                        className="flex w-full items-center justify-between gap-2 text-left text-xs hover:underline"
                      >
                        <span className="truncate font-medium text-emerald-600 dark:text-emerald-400">
                          {g.name}
                        </span>
                        <span className="shrink-0 font-mono text-zinc-500 dark:text-zinc-400">
                          {g.playtimeS > 0 ? formatPlaytime(g.playtimeS) : t("dashboard.notPlayed")}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </Panel>

              {/* Library by Store */}
              <Panel title={t("dashboard.libraryByStore")}>
                {!stats || stats.byStore.length === 0 ? (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">—</p>
                ) : (
                  stats.byStore.map((s) => (
                    <MetricRow
                      key={s.source}
                      label={STORE_LABELS[s.source] ?? s.source}
                      value={String(s.count)}
                      sub={pct(s.count, stats.totalGames)}
                    />
                  ))
                )}
              </Panel>
            </div>

            {/* GitHub-style 365-day Gaming Activity Heatmap */}
            <ActivityHeatmap activity={stats?.dailyActivity ?? []} isDark={isDark} />
          </div>
        )}

        {!selectedGameId && activeTab === "library" && (
          <div className="mx-auto max-w-6xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{t("library.title")}</h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">{t("library.subtitle")}</p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  onClick={() => setShowManualModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-semibold transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("library.addManual")}
                </button>
                <button
                  onClick={handleScan}
                  disabled={scanning}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                  {scanning ? t("library.scanning") : t("library.scanNow")}
                </button>
              </div>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t("library.searchPlaceholder")}
                  className="w-full rounded-lg border border-zinc-300 bg-white py-2 pl-9 pr-3 text-sm focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900"
                />
              </div>
              <select
                value={storeFilter}
                onChange={(e) => setStoreFilter(e.target.value)}
                className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              >
                <option value="all">{t("library.allStores")}</option>
                <option value="steam">Steam</option>
                <option value="epic">Epic Games</option>
                <option value="ubisoft">Ubisoft Connect</option>
                <option value="xbox">Xbox / Game Pass</option>
                <option value="manual">Manual</option>
              </select>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
                <input
                  type="checkbox"
                  checked={includeHidden}
                  onChange={(e) => setIncludeHidden(e.target.checked)}
                  className="h-3.5 w-3.5 accent-emerald-500"
                />
                {t("library.showHidden")}
              </label>
            </div>

            {filteredGames.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 py-16 text-center dark:border-zinc-800">
                <Gamepad2 className="h-10 w-10 text-zinc-400" />
                <h2 className="mt-3 text-base font-semibold">{t("library.emptyTitle")}</h2>
                <p className="mt-1 max-w-md text-sm text-zinc-500 dark:text-zinc-400">
                  {t("library.emptyBody")}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {filteredGames.map((game) => (
                  <div
                    key={game.id}
                    className={`flex flex-col justify-between rounded-xl border bg-white p-4 transition-colors dark:bg-zinc-900/60 ${
                      game.isHidden
                        ? "border-zinc-300/60 opacity-60 dark:border-zinc-800/60"
                        : "border-zinc-200 dark:border-zinc-800"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedGameId(game.id)}
                      className="flex items-start gap-3 text-left"
                    >
                      {game.coverUrl ? (
                        <img
                          src={game.coverUrl}
                          alt={game.name}
                          className="h-14 w-24 shrink-0 rounded-md object-cover bg-zinc-800"
                          loading="lazy"
                        />
                      ) : (
                        <div className="flex h-14 w-24 shrink-0 items-center justify-center rounded-md bg-zinc-200 text-zinc-500 dark:bg-zinc-800">
                          <Gamepad2 className="h-6 w-6" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold">{game.name}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                            {STORE_LABELS[game.source] ?? game.source}
                          </span>
                          {game.isCompleted && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-600 dark:text-amber-400">
                              <Trophy className="h-3 w-3" />
                              {t("detail.completed")}
                            </span>
                          )}
                          {!game.isInstalled && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">
                              {t("library.uninstalled")}
                            </span>
                          )}
                          {game.isExcluded && (
                            <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-red-600 dark:text-red-400">
                              {t("library.excludedBadge")}
                            </span>
                          )}
                          <span className="text-zinc-500 dark:text-zinc-400">
                            {formatBytes(game.installSize)}
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                          {t("library.exesCount", { count: game.executables.length })}
                          {game.activePlaytimeS > 0 && ` · ${formatPlaytime(game.activePlaytimeS)}`}
                        </div>
                      </div>
                    </button>

                    <div className="mt-3 flex items-center justify-between border-t border-zinc-100 pt-2.5 dark:border-zinc-800">
                      <span
                        className="truncate text-[11px] font-mono text-zinc-400"
                        title={game.executables[0] ?? game.installDir ?? ""}
                      >
                        {game.executables[0]?.split("\\").pop() ?? "—"}
                      </span>
                      <div className="flex items-center gap-1">
                        {game.isInstalled && (
                          <button
                            onClick={() => launchGame(game.id)}
                            title={t("library.play")}
                            className="mr-1 inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                          >
                            <Play className="h-3 w-3" fill="currentColor" />
                            {t("library.play")}
                          </button>
                        )}
                        <button
                          onClick={() => handleToggleFlag(game.id, "favorite")}
                          title={t("library.favorite")}
                          className={`rounded p-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
                            game.isFavorite ? "text-amber-500" : "text-zinc-400"
                          }`}
                        >
                          <Star className="h-3.5 w-3.5" fill={game.isFavorite ? "currentColor" : "none"} />
                        </button>
                        <button
                          onClick={() => handleToggleFlag(game.id, "excluded")}
                          title={t("library.exclude")}
                          className={`rounded p-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
                            game.isExcluded ? "text-red-500" : "text-zinc-400"
                          }`}
                        >
                          <Ban className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleToggleFlag(game.id, "hidden")}
                          title={t("library.hide")}
                          className="rounded p-1.5 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          {game.isHidden ? (
                            <Eye className="h-3.5 w-3.5" />
                          ) : (
                            <EyeOff className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {(game.source === "manual" || !game.isInstalled) && (
                          <button
                            onClick={() => handleDeleteGame(game.id)}
                            title={t("library.delete")}
                            className="rounded p-1.5 text-zinc-400 hover:bg-red-500/10 hover:text-red-500"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!selectedGameId && activeTab === "system" && (
          <div className="mx-auto max-w-5xl space-y-6">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{t("system.title")}</h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">{t("system.subtitle")}</p>
              </div>
              <button
                onClick={refreshHardware}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t("system.refresh")}
              </button>
            </div>

            {!hardware ? (
              <div className="rounded-xl border border-dashed border-zinc-300 p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                {t("system.previewEmpty")}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {/* CPU */}
                  <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      <Cpu className="h-4 w-4 text-emerald-500" />
                      {t("system.cpu")}
                    </div>
                    <div className="mt-2 text-base font-bold">{hardware.live.cpuName}</div>
                    <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      {t("system.coresThreads", {
                        cores: hardware.live.cpuCores,
                        threads: hardware.live.cpuThreads,
                      })}
                    </div>
                    <div className="mt-3 inline-flex items-center gap-1.5 rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800">
                      <span className="text-zinc-500">{t("system.overlayLabel")}:</span>
                      <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                        {hardware.live.cpuShortName}
                      </span>
                    </div>
                  </div>

                  {/* RAM + Display + OS */}
                  <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      <Monitor className="h-4 w-4 text-emerald-500" />
                      {t("system.display")} · {t("system.ram")} · {t("system.os")}
                    </div>
                    <div className="space-y-1.5 text-sm">
                      <div className="flex justify-between">
                        <span className="text-zinc-500 dark:text-zinc-400">{t("system.ram")}</span>
                        <span className="font-semibold">
                          {(hardware.live.ramTotalMb / 1024).toFixed(1)} GB
                          {hardware.live.ramType ? ` ${hardware.live.ramType}` : ""}
                          {hardware.live.ramSpeedMhz ? ` @ ${hardware.live.ramSpeedMhz} MHz` : ""}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-500 dark:text-zinc-400">{t("system.display")}</span>
                        <span className="font-semibold">
                          {hardware.live.resolution} @ {hardware.live.refreshHz} Hz
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-500 dark:text-zinc-400">{t("system.os")}</span>
                        <span className="font-semibold">{hardware.live.osBuild}</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* GPUs */}
                <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    <HardDrive className="h-4 w-4 text-emerald-500" />
                    {t("system.gpu")} ({hardware.live.gpus.length})
                  </div>
                  <div className="mt-3 space-y-3">
                    {hardware.live.gpus.map((gpu, idx) => (
                      <div
                        key={`${gpu.name}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold">{gpu.name}</span>
                            {gpu.isPrimary && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                                {t("system.primary")}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-3 text-xs text-zinc-500 dark:text-zinc-400">
                            <span>{gpu.vendor}</span>
                            <span>
                              {t("system.vram")}: {gpu.vramMb} MB
                            </span>
                            {gpu.driverVersion && (
                              <span>
                                {t("system.driver")}: {gpu.driverVersion}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800">
                          <span className="text-zinc-500">{t("system.overlayLabel")}: </span>
                          <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                            {gpu.shortName}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Live Telemetry */}
                <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold">{t("system.liveSensors")}</div>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <SensorTile
                      label={t("system.cpuUsage")}
                      value={liveSensors?.cpuUsage != null ? `${Math.round(liveSensors.cpuUsage)}%` : "--"}
                    />
                    <SensorTile
                      label={t("system.cpuTemp")}
                      value={liveSensors?.cpuTemp != null ? `${Math.round(liveSensors.cpuTemp)}°C` : "--"}
                    />
                    <SensorTile
                      label={t("system.cpuClock")}
                      value={
                        liveSensors?.cpuClockMhz != null
                          ? `${Math.round(liveSensors.cpuClockMhz)} MHz`
                          : "--"
                      }
                    />
                    <SensorTile
                      label={t("system.ramUsed")}
                      value={
                        liveSensors?.ramUsedMb != null
                          ? `${(liveSensors.ramUsedMb / 1024).toFixed(1)} GB`
                          : "--"
                      }
                    />
                    <SensorTile
                      label={t("system.gpuUsage")}
                      value={liveSensors?.gpuUsage != null ? `${Math.round(liveSensors.gpuUsage)}%` : "--"}
                    />
                    <SensorTile
                      label={t("system.gpuTemp")}
                      value={liveSensors?.gpuTemp != null ? `${Math.round(liveSensors.gpuTemp)}°C` : "--"}
                    />
                    <SensorTile
                      label={t("system.gpuClock")}
                      value={
                        liveSensors?.gpuClockMhz != null
                          ? `${Math.round(liveSensors.gpuClockMhz)} MHz`
                          : "--"
                      }
                    />
                    <SensorTile
                      label={t("system.vramUsed")}
                      value={
                        liveSensors?.vramUsedMb != null
                          ? `${Math.round(liveSensors.vramUsedMb)} MB`
                          : "--"
                      }
                    />
                  </div>
                </div>

                {/* Hardware Profile History */}
                <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
                  <div className="text-sm font-semibold">{t("system.profileHistory")}</div>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {t("system.profileHistoryHint")}
                  </p>
                  <div className="mt-3 space-y-2">
                    {hardware.profiles.map((p) => (
                      <div
                        key={p.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-xs dark:bg-zinc-800/60"
                      >
                        <div className="font-medium">
                          {p.gpuName} · {p.cpuName}
                        </div>
                        <div className="font-mono text-zinc-500 dark:text-zinc-400">
                          {t("system.firstSeen")}: {new Date(p.firstSeen).toLocaleDateString()}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {!selectedGameId && activeTab === "settings" && (
          <div className="mx-auto max-w-2xl space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{t("settings.title")}</h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">{t("settings.subtitle")}</p>
              </div>
              {savedIndicator && (
                <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  {t("settings.saved")}
                </span>
              )}
            </div>

            <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
              <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                {t("settings.appearance")}
              </h2>

              <div className="flex items-center justify-between gap-4">
                <label className="text-sm">{t("settings.language")}</label>
                <select
                  value={settings.language}
                  onChange={(e) =>
                    updateSettings({ language: e.target.value as AppSettings["language"] })
                  }
                  className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-800"
                >
                  <option value="auto">{t("settings.languageAuto")}</option>
                  <option value="id">{t("settings.languageId")}</option>
                  <option value="en">{t("settings.languageEn")}</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-4">
                <label className="text-sm">{t("settings.theme")}</label>
                <select
                  value={settings.theme}
                  onChange={(e) =>
                    updateSettings({ theme: e.target.value as AppSettings["theme"] })
                  }
                  className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-800"
                >
                  <option value="system">{t("settings.themeSystem")}</option>
                  <option value="dark">{t("settings.themeDark")}</option>
                  <option value="light">{t("settings.themeLight")}</option>
                </select>
              </div>
            </section>

            <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
              <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                {t("settings.behavior")}
              </h2>

              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm">{t("settings.autostart")}</div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    {t("settings.autostartHint")}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={autostart}
                  onChange={(e) => toggleAutostart(e.target.checked)}
                  className="h-4 w-4 accent-emerald-500"
                />
              </div>

              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm">{t("settings.afkThreshold")}</div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    {t("settings.afkHint")}
                  </div>
                </div>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={settings.afkThresholdMinutes}
                  onChange={(e) =>
                    updateSettings({
                      afkThresholdMinutes: Math.max(1, Number(e.target.value) || 5),
                    })
                  }
                  className="w-20 rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-right text-sm dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>

              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm">{t("settings.activePlaytimePrimary")}</div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    {t("settings.activePlaytimeHint")}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.activePlaytimePrimary}
                  onChange={(e) => updateSettings({ activePlaytimePrimary: e.target.checked })}
                  className="h-4 w-4 accent-emerald-500"
                />
              </div>

              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm">{t("settings.sampleRetention")}</div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    {t("settings.sampleRetentionHint")}
                  </div>
                </div>
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={settings.sampleRetentionDays}
                  onChange={(e) =>
                    updateSettings({
                      sampleRetentionDays: Math.max(1, Number(e.target.value) || 14),
                    })
                  }
                  className="w-20 rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-right text-sm dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>
            </section>

            <OverlaySettingsPanel />
            <SyncBackupPanel onDataChanged={() => refreshData(includeHidden)} />
            <SystemPermissionsPanel />
          </div>
        )}
      </main>

      {/* Manual Add Game Modal */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">{t("library.manualModalTitle")}</h2>
              <button
                onClick={() => setShowManualModal(false)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleAddManual} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t("library.gameName")}
                </label>
                <input
                  type="text"
                  required
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t("library.exePath")}
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="text"
                    required
                    value={manualExe}
                    onChange={(e) => setManualExe(e.target.value)}
                    placeholder="C:\Games\MyGame\game.exe"
                    className="flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-800"
                  />
                  <button
                    type="button"
                    onClick={handleBrowseExe}
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t("library.browse")}
                  </button>
                </div>
              </div>
              {manualError && <p className="text-xs text-red-500">{manualError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="rounded-lg border border-zinc-300 px-3.5 py-2 text-xs font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  {t("library.cancel")}
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  {t("library.add")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCard({
  icon: Icon,
  label,
  value,
  sub,
  accent,
}: {
  icon: typeof Timer;
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
        <span>{label}</span>
        <Icon className="h-4 w-4 text-emerald-500" />
      </div>
      <div
        className={`mt-2 font-mono text-2xl font-bold tracking-tight ${
          accent ? "text-emerald-500" : ""
        }`}
      >
        {value}
      </div>
      {sub && <div className="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">{sub}</div>}
    </div>
  );
}

function SensorTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-zinc-50 px-3 py-2.5 dark:bg-zinc-800/60">
      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{label}</div>
      <div className="mt-1 font-mono text-sm font-bold">{value}</div>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
        {title}
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function MetricRow({
  label,
  value,
  sub,
  highlight,
}: {
  label: string;
  value: string;
  sub?: string;
  highlight?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="text-zinc-600 dark:text-zinc-400">{label}</span>
      <div className="flex items-center gap-2 font-mono">
        <span className={highlight ? "font-bold text-emerald-600 dark:text-emerald-400" : "font-semibold"}>
          {value}
        </span>
        {sub !== undefined && (
          <span className="w-9 text-right text-zinc-400 dark:text-zinc-500">{sub}</span>
        )}
      </div>
    </div>
  );
}
