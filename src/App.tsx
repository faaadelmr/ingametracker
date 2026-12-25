import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  Layers,
  LayoutDashboard,
  Library,
  Play,
  RefreshCw,
  Settings as SettingsIcon,
} from "lucide-react";
import { detectSystemLanguage } from "./i18n";
import ActivityHeatmap from "./components/ActivityHeatmap";
import BenchmarksPanel from "./components/BenchmarksPanel";
import GameCoverArt from "./components/GameCoverArt";
import GameDetail from "./components/GameDetail";
import LibraryView from "./components/LibraryView";
import OverlaySettingsPanel from "./components/OverlaySettingsPanel";
import SyncBackupPanel from "./components/SyncBackupPanel";
import SystemPermissionsPanel from "./components/SystemPermissionsPanel";
import SystemView from "./components/SystemView";
import {
  ActiveSessionSnapshot,
  AppInfo,
  AppSettings,
  checkAppUpdate,
  checkPermissions,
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
  getLatestReleaseInfo,
  getLiveSensors,
  getSettings,
  HardwareSnapshot,
  LatestReleaseInfo,
  launchGame,
  listGames,
  listRecentSessions,
  onSessionEnded,
  onSessionUpdate,
  openExternalUrl,
  PendingAppUpdate,
  PermissionStatus,
  saveSettings,
  scanLibraries,
  SensorReading,
  SessionRecord,
  setAutostartEnabled,
  setGameCompleted,
  setOverlayPreview,
  toggleGameFlag,
} from "./lib/tauri";

type Tab = "dashboard" | "statistics" | "library" | "system" | "settings";

const UPDATE_CHECK_DAY_KEY = "igt_last_auto_update_check_day";
const RELEASE_INFO_CACHE_KEY = "igt_cached_release_info";
const RECENT_SESSIONS_PAGE_SIZE = 10;

function getLocalDayKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function readCachedReleaseInfo(): LatestReleaseInfo | null {
  try {
    const raw = localStorage.getItem(RELEASE_INFO_CACHE_KEY);
    return raw ? (JSON.parse(raw) as LatestReleaseInfo) : null;
  } catch {
    return null;
  }
}

function writeCachedReleaseInfo(info: LatestReleaseInfo) {
  try {
    localStorage.setItem(RELEASE_INFO_CACHE_KEY, JSON.stringify(info));
  } catch {
    // Ignore storage quota errors
  }
}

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

  const [includeHidden, setIncludeHidden] = useState(false);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [games, setGames] = useState<GameRecord[]>([]);
  const [recentSessions, setRecentSessions] = useState<SessionRecord[]>([]);
  const [recentSessionsPage, setRecentSessionsPage] = useState(1);
  const [globalPlaytime, setGlobalPlaytime] = useState<[number, number]>([0, 0]);
  const [overlayPreviewOn, setOverlayPreviewOn] = useState(false);
  const [activeSession, setActiveSession] = useState<ActiveSessionSnapshot | null>(null);
  const [hardware, setHardware] = useState<HardwareSnapshot | null>(null);
  const [liveSensors, setLiveSensors] = useState<SensorReading | null>(null);
  const [perms, setPerms] = useState<PermissionStatus | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [mainVisible, setMainVisible] = useState<boolean>(() => !document.hidden);

  const [searchQuery, setSearchQuery] = useState("");
  const [storeFilter, setStoreFilter] = useState("all");

  const [pendingUpdate, setPendingUpdate] = useState<PendingAppUpdate | null>(null);
  const [releaseInfo, setReleaseInfo] = useState<LatestReleaseInfo | null>(() =>
    readCachedReleaseInfo(),
  );
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const pendingUpdateRef = useRef<PendingAppUpdate | null>(null);
  pendingUpdateRef.current = pendingUpdate;

  useEffect(() => {
    return () => {
      void pendingUpdateRef.current?.close();
    };
  }, []);

  useEffect(() => {
    const today = getLocalDayKey();
    try {
      if (localStorage.getItem(UPDATE_CHECK_DAY_KEY) === today) return;
    } catch {
      // Ignore storage access errors
    }

    let cancelled = false;
    Promise.allSettled([checkAppUpdate(), getLatestReleaseInfo()]).then(
      ([updateRes, releaseRes]) => {
        if (releaseRes.status === "fulfilled" && releaseRes.value) {
          writeCachedReleaseInfo(releaseRes.value);
          if (!cancelled) setReleaseInfo(releaseRes.value);
        }
        if (updateRes.status === "fulfilled") {
          try {
            localStorage.setItem(UPDATE_CHECK_DAY_KEY, today);
          } catch {
            // Ignore storage access errors
          }
          if (updateRes.value) {
            if (cancelled) {
              void updateRes.value.close();
            } else {
              setPendingUpdate(updateRes.value);
            }
          }
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCheckUpdate = useCallback(async () => {
    setCheckingUpdate(true);
    setUpdateError(null);
    setUpdateMessage(null);
    try {
      await pendingUpdateRef.current?.close();
      setPendingUpdate(null);
      const [updateRes, releaseRes] = await Promise.allSettled([
        checkAppUpdate(),
        getLatestReleaseInfo(),
      ]);
      if (releaseRes.status === "fulfilled" && releaseRes.value) {
        writeCachedReleaseInfo(releaseRes.value);
        setReleaseInfo(releaseRes.value);
      }
      if (updateRes.status === "rejected") {
        throw updateRes.reason;
      }
      try {
        localStorage.setItem(UPDATE_CHECK_DAY_KEY, getLocalDayKey());
      } catch {
        // Ignore storage access errors
      }
      const found = updateRes.value;
      if (found) {
        setDownloadPct(null);
        setPendingUpdate(found);
      } else {
        setUpdateMessage(t("systemPerms.upToDate"));
      }
    } catch (err) {
      setUpdateError(String(err));
    } finally {
      setCheckingUpdate(false);
    }
  }, [t]);

  const handleInstallUpdate = useCallback(async () => {
    const target = pendingUpdateRef.current;
    if (!target) return;
    setInstallingUpdate(true);
    setDownloadPct(0);
    setUpdateError(null);
    setUpdateMessage(null);
    try {
      await target.install((pct) => setDownloadPct(pct));
      setPendingUpdate(null);
      setUpdateMessage(t("systemPerms.updateInstalled", { version: target.version }));
    } catch (err) {
      setPendingUpdate(null);
      await target.close();
      setUpdateError(String(err));
    } finally {
      setInstallingUpdate(false);
      setDownloadPct(null);
    }
  }, [t]);

  const refreshData = useCallback(async (hidden: boolean) => {
    const [dashStats, gameList, sessions, globalPt] = await Promise.all([
      getDashboardStats(hidden),
      listGames(hidden),
      listRecentSessions(100),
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
    refreshHardware();
    getActiveSession().then(setActiveSession);
  }, [i18n, refreshHardware]);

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
    if (activeTab === "settings") {
      checkPermissions().then(setPerms).catch(() => {});
      getLiveSensors().then(setLiveSensors).catch(() => {});
      return;
    }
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

  async function handleToggleFlag(gameId: string, flag: "favorite" | "hidden" | "excluded") {
    await toggleGameFlag(gameId, flag);
    await refreshData(includeHidden);
  }

  async function handleToggleCompleted(gameId: string, completed: boolean) {
    await setGameCompleted(gameId, completed);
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

  // Fill up to 4 cards (played/favorites first, then installed games) so the dashboard shelf stays balanced
  const featuredGames = useMemo(() => {
    const eligible = games.filter((g) => !g.isExcluded);
    const prioritized = [...eligible].sort((a, b) => {
      if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
      if (a.activePlaytimeS !== b.activePlaytimeS) return b.activePlaytimeS - a.activePlaytimeS;
      return b.installSize - a.installSize;
    });
    return prioritized.slice(0, 4);
  }, [games]);

  const lastFpsSession = useMemo(
    () => recentSessions.find((s) => s.fpsAvg != null) ?? null,
    [recentSessions],
  );

  const totalRecentPages = Math.max(
    1,
    Math.ceil(recentSessions.length / RECENT_SESSIONS_PAGE_SIZE),
  );
  const safeRecentPage = Math.min(recentSessionsPage, totalRecentPages);
  const recentStartIdx = (safeRecentPage - 1) * RECENT_SESSIONS_PAGE_SIZE;
  const pagedRecentSessions = useMemo(
    () =>
      recentSessions.slice(recentStartIdx, recentStartIdx + RECENT_SESSIONS_PAGE_SIZE),
    [recentSessions, recentStartIdx],
  );

  async function handleQuickOverlayToggle() {
    const next = !overlayPreviewOn;
    setOverlayPreviewOn(next);
    await setOverlayPreview(next);
  }

  const pct = (part: number, total: number) =>
    total > 0 ? `${Math.round((part / total) * 100)}%` : "0%";

  const cpuPct = liveSensors?.cpuUsage != null ? Math.min(100, Math.round(liveSensors.cpuUsage)) : 0;
  const gpuPct = liveSensors?.gpuUsage != null ? Math.min(100, Math.round(liveSensors.gpuUsage)) : 0;
  const ramPct =
    hardware && liveSensors?.ramUsedMb != null && hardware.live.ramTotalMb > 0
      ? Math.min(100, Math.round((liveSensors.ramUsedMb / hardware.live.ramTotalMb) * 100))
      : 0;

  const topPlaytimeMax = Math.max(
    1,
    ...(stats?.topPlaytime.map((g) => g.playtimeS) ?? [1]),
  );

  return (
    <div className="flex h-screen bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      {/* Recessed Instrument Sidebar (compact rail on narrow windows, full rail on md+) */}
      <aside className="flex w-16 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-rail)] md:w-60">
        <div className="flex items-center justify-center gap-3 border-b border-[var(--border-subtle)] px-3 py-4 md:justify-start md:px-4">
          <svg viewBox="0 0 36 36" className="h-8 w-8 shrink-0" aria-label="IGT Logo">
            <rect x="2" y="2" width="32" height="32" rx="8.5" fill="#12161f" />
            <line x1="18" y1="3" x2="18" y2="18" stroke="#22c55e" strokeWidth="1.5" strokeLinecap="butt" />
            <line x1="18" y1="18" x2="33" y2="18" stroke="#f97316" strokeWidth="1.5" strokeLinecap="butt" />
            <line x1="18" y1="18" x2="18" y2="33" stroke="#eab308" strokeWidth="1.5" strokeLinecap="butt" />
            <line x1="3" y1="18" x2="18" y2="18" stroke="#06b6d4" strokeWidth="1.5" strokeLinecap="butt" />
            <circle cx="18" cy="18" r="1.5" fill="#ffffff" />
            <path d="M 2 18 L 2 10.5 A 8.5 8.5 0 0 1 10.5 2 L 18 2" fill="none" stroke="#38bdf8" strokeWidth="1.8" />
            <path d="M 18 2 L 25.5 2 A 8.5 8.5 0 0 1 34 10.5 L 34 18" fill="none" stroke="#f87171" strokeWidth="1.8" />
            <path d="M 34 18 L 34 25.5 A 8.5 8.5 0 0 1 25.5 34 L 18 34" fill="none" stroke="#facc15" strokeWidth="1.8" />
            <path d="M 18 34 L 10.5 34 A 8.5 8.5 0 0 1 2 25.5 L 2 18" fill="none" stroke="#22c55e" strokeWidth="1.8" />
            <text x="10" y="13.5" textAnchor="middle" fill="#38bdf8" fontSize="9.5" fontWeight="700" fontFamily="IBM Plex Sans, Segoe UI, sans-serif">Y</text>
            <text x="26" y="13.5" textAnchor="middle" fill="#f87171" fontSize="9.5" fontWeight="700" fontFamily="IBM Plex Sans, Segoe UI, sans-serif">B</text>
            <text x="10" y="29" textAnchor="middle" fill="#22c55e" fontSize="9.5" fontWeight="700" fontFamily="IBM Plex Sans, Segoe UI, sans-serif">X</text>
            <text x="26" y="29" textAnchor="middle" fill="#facc15" fontSize="9.5" fontWeight="700" fontFamily="IBM Plex Sans, Segoe UI, sans-serif">A</text>
          </svg>
          <div className="hidden min-w-0 md:block">
            <div className="text-sm font-bold tracking-tight">{t("app.name")}</div>
            <div className="truncate text-xs text-[var(--ink-secondary)]">In Game Tracker</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-2 py-3 md:px-2.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id && !selectedGameId;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-label={item.label}
                onClick={() => {
                  setActiveTab(item.id);
                  setSelectedGameId(null);
                }}
                className={`flex w-full items-center justify-center rounded-lg border px-2 py-2 text-[13px] font-medium transition-colors md:justify-between md:px-3 ${
                  active
                    ? "border-[var(--border-subtle)] bg-[var(--surface-panel)] font-semibold text-[var(--ink-primary)] shadow-xs"
                    : "border-transparent text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${active ? "text-[var(--accent-ink)]" : "text-[var(--ink-muted)]"}`}
                  />
                  <span className="hidden md:inline">{item.label}</span>
                </span>
                {item.id === "dashboard" && activeSession && (
                  <span className="hidden h-2 w-2 rounded-full bg-[var(--accent)] md:inline-block" />
                )}
                {item.id === "settings" && pendingUpdate && (
                  <span className="hidden h-2 w-2 rounded-full bg-[var(--accent)] md:inline-block" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Quiet Live Telemetry Status Dock */}
        {hardware && liveSensors && (
          <button
            type="button"
            onClick={() => {
              setActiveTab("system");
              setSelectedGameId(null);
            }}
            className="mx-2.5 mb-2.5 hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] px-3 py-2 text-left transition-colors hover:border-[var(--border-strong)] md:block"
          >
            <div className="flex items-center justify-between font-mono text-xs">
              <span className="text-[var(--signal-cpu)]">CPU</span>
              <span className="text-[var(--ink-primary)]">
                {liveSensors.cpuUsage != null ? `${Math.round(liveSensors.cpuUsage)}%` : "--"}
                {liveSensors.cpuTemp != null ? ` · ${Math.round(liveSensors.cpuTemp)}°C` : ""}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between font-mono text-xs">
              <span className="text-[var(--signal-gpu)]">GPU</span>
              <span className="text-[var(--ink-primary)]">
                {liveSensors.gpuUsage != null ? `${Math.round(liveSensors.gpuUsage)}%` : "--"}
                {liveSensors.gpuTemp != null ? ` · ${Math.round(liveSensors.gpuTemp)}°C` : ""}
              </span>
            </div>
          </button>
        )}

        <div className="group hidden items-center justify-between gap-1 border-t border-[var(--border-subtle)] px-3.5 py-3 font-mono text-xs text-[var(--ink-secondary)] md:flex">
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
            className="shrink-0 opacity-0 transition-opacity duration-200 group-hover:opacity-100 hover:text-[var(--accent-ink)] hover:underline"
            title="https://faaadelmr.pages.dev"
          >
            by faaadelmr
          </a>
        </div>
      </aside>

      {/* Main Workspace */}
      <main className="flex-1 overflow-y-auto px-6 py-6 lg:px-8">
        {/* Live Active Session Banner (clickable to inspect game) */}
        {activeSession && (
          <button
            type="button"
            onClick={() => setSelectedGameId(activeSession.gameId)}
            className="mx-auto mb-5 flex w-full max-w-[1400px] flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3 text-left transition-colors hover:border-[var(--accent)]"
          >
            <div className="flex items-center gap-3">
              <span className="relative flex h-2.5 w-2.5 shrink-0">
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
                        ? "bg-amber-500/20 text-[var(--signal-gpu)]"
                        : "bg-emerald-500/20 text-[var(--accent-ink)]"
                    }`}
                  >
                    {activeSession.isAfk ? t("dashboard.statusAfk") : t("dashboard.statusActive")}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-[var(--ink-secondary)]">
                  {t("dashboard.nowPlaying")} · PID {activeSession.pid}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-5 font-mono text-xs">
              {activeSession.liveFps != null && (
                <div>
                  <span className="text-[var(--ink-muted)]">FPS </span>
                  <span className="font-bold text-[var(--accent-ink)]">
                    {Math.round(activeSession.liveFps)}
                  </span>
                </div>
              )}
              {activeSession.liveSensors.gpuUsage != null && (
                <div>
                  <span className="text-[var(--ink-muted)]">GPU </span>
                  <span className="font-semibold">
                    {Math.round(activeSession.liveSensors.gpuUsage)}%
                    {activeSession.liveSensors.gpuTemp != null
                      ? ` ${Math.round(activeSession.liveSensors.gpuTemp)}°C`
                      : ""}
                  </span>
                </div>
              )}
              <div>
                <span className="text-[var(--ink-muted)]">{t("dashboard.sessionTime")} </span>
                <span className="font-semibold">{formatPlaytime(activeSession.activeS)}</span>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">{t("dashboard.today")} </span>
                <span className="font-semibold">{formatPlaytime(activeSession.todayPlaytimeS)}</span>
              </div>
              <div>
                <span className="text-[var(--ink-muted)]">{t("dashboard.allTime")} </span>
                <span className="font-semibold">
                  {formatPlaytime(activeSession.allTimePlaytimeS)}
                </span>
              </div>
            </div>
          </button>
        )}

        {/* Game Detail Drill-Down */}
        {selectedGameId && games.find((g) => g.id === selectedGameId) ? (
          <GameDetail
            game={games.find((g) => g.id === selectedGameId)!}
            hardware={hardware?.live ?? null}
            isDark={isDark}
            isRunning={activeSession?.gameId === selectedGameId}
            onBack={() => setSelectedGameId(null)}
            onToggleFlag={handleToggleFlag}
          />
        ) : null}

        {/* DASHBOARD WORKBENCH */}
        {!selectedGameId && activeTab === "dashboard" && (
          <div className="mx-auto max-w-[1400px] space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{t("home.title")}</h1>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{t("home.subtitle")}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleQuickOverlayToggle}
                  className={
                    overlayPreviewOn
                      ? "inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)]"
                      : "igt-btn-secondary"
                  }
                >
                  <Layers className="h-3.5 w-3.5" />
                  {t("home.toggleOverlay")}
                </button>
                <button
                  type="button"
                  onClick={handleScan}
                  disabled={scanning}
                  className="igt-btn-primary"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                  {scanning ? t("dashboard.scanning") : t("dashboard.scanNow")}
                </button>
              </div>
            </div>

            {scanMessage && (
              <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-2.5 text-xs font-medium text-[var(--accent-ink)]">
                {scanMessage}
              </div>
            )}

            {/* Unified 4-Segment Telemetry Readout Bar (replaces 4 generic KPI boxes) */}
            <section className="igt-panel grid grid-cols-1 divide-y divide-[var(--border-subtle)] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
              <div className="px-5 py-4">
                <div className="igt-label">{t("home.todayPlaytime")}</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tracking-tight">
                  {formatPlaytime(activeSession?.globalTodayPlaytimeS ?? globalPlaytime[0])}
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="igt-label">{t("home.allTimePlaytime")}</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tracking-tight">
                  {formatPlaytime(activeSession?.globalAllTimePlaytimeS ?? globalPlaytime[1])}
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="igt-label">{t("home.installedGames")}</div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-bold tracking-tight">
                    {stats?.installedGames ?? 0}
                  </span>
                  <span className="font-mono text-xs text-[var(--ink-muted)]">
                    {formatBytes(stats?.totalInstallSize ?? 0)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                disabled={!lastFpsSession}
                onClick={() => lastFpsSession && setSelectedGameId(lastFpsSession.gameId)}
                className="px-5 py-4 text-left transition-colors hover:bg-[var(--surface-elevated)] disabled:cursor-default disabled:hover:bg-transparent"
              >
                <div className="igt-label">{t("home.lastSessionFps")}</div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-bold tracking-tight text-[var(--accent-ink)]">
                    {lastFpsSession?.fpsAvg != null ? `${Math.round(lastFpsSession.fpsAvg)} FPS` : "--"}
                  </span>
                  {lastFpsSession?.fpsLow1 != null && (
                    <span className="font-mono text-xs text-[var(--signal-gpu)]">
                      1% {Math.round(lastFpsSession.fpsLow1)}
                    </span>
                  )}
                </div>
                {lastFpsSession && (
                  <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)]">
                    {lastFpsSession.gameName}
                  </div>
                )}
              </button>
            </section>

            {/* Asymmetric 7/5 Workbench: Quick Launch Shelf + Live System Vitals Rack */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* Quick Launch / Recently Played */}
              <section className="space-y-3 lg:col-span-7">
                <div className="flex items-center justify-between">
                  <h2 className="igt-label">{t("home.recentlyPlayed")}</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab("library")}
                    className="text-xs font-semibold text-[var(--accent-ink)] hover:underline"
                  >
                    {t("home.viewAll")} →
                  </button>
                </div>

                {featuredGames.length === 0 ? (
                  <div className="igt-panel border-dashed p-10 text-center text-xs text-[var(--ink-muted)]">
                    {t("dashboard.noGamesYet")}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {featuredGames.map((game) => (
                      <div
                        key={game.id}
                        className="igt-panel group relative overflow-hidden transition-colors hover:border-[var(--border-strong)]"
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedGameId(game.id)}
                          className="relative block aspect-[16/8.5] w-full overflow-hidden text-left"
                        >
                          <GameCoverArt
                            name={game.name}
                            coverUrl={game.coverUrl}
                            source={game.source}
                            className="h-full w-full transition-transform duration-300 group-hover:scale-[1.03]"
                          />
                          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
                          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 px-3.5 pb-3 pt-8">
                            <div className="min-w-0">
                              <div className="truncate text-sm font-bold text-white">
                                {game.name}
                              </div>
                              <div className="mt-0.5 font-mono text-[11px] text-zinc-300">
                                {game.activePlaytimeS > 0
                                  ? formatPlaytime(game.activePlaytimeS)
                                  : t("dashboard.notPlayed")}
                                {" · "}
                                {formatBytes(game.installSize)}
                              </div>
                            </div>
                          </div>
                        </button>

                        {game.isInstalled && (
                          <button
                            type="button"
                            onClick={() => launchGame(game.id)}
                            title={t("library.play")}
                            aria-label={`${t("library.play")} ${game.name}`}
                            className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-md bg-black/70 px-2.5 py-1 text-[11px] font-semibold text-white opacity-0 backdrop-blur-xs transition-all hover:bg-[var(--accent)] group-hover:opacity-100 focus:opacity-100"
                          >
                            <Play className="h-3 w-3" fill="currentColor" />
                            {t("library.play")}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Live System Vitals Rack */}
              <section className="flex flex-col space-y-3 lg:col-span-5">
                <div className="flex items-center justify-between">
                  <h2 className="igt-label">{t("system.liveSensors")}</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab("system")}
                    className="text-xs font-semibold text-[var(--accent-ink)] hover:underline"
                  >
                    {t("nav.system")} →
                  </button>
                </div>

                <div className="igt-panel flex flex-1 flex-col justify-between gap-4 p-5">
                  {hardware ? (
                    <>
                      <VitalMeter
                        channel="CPU"
                        name={hardware.live.cpuShortName}
                        color="var(--signal-cpu)"
                        pct={cpuPct}
                        primary={
                          liveSensors?.cpuUsage != null ? `${Math.round(liveSensors.cpuUsage)}%` : "--"
                        }
                        secondary={[
                          liveSensors?.cpuTemp != null ? `${Math.round(liveSensors.cpuTemp)}°C` : null,
                          liveSensors?.cpuPowerW != null && liveSensors.cpuPowerW >= 0.5
                            ? `${Math.round(liveSensors.cpuPowerW)}W`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      />

                      <VitalMeter
                        channel="GPU"
                        name={hardware.live.primaryGpuShortName}
                        color="var(--signal-gpu)"
                        pct={gpuPct}
                        primary={
                          liveSensors?.gpuUsage != null ? `${Math.round(liveSensors.gpuUsage)}%` : "--"
                        }
                        secondary={[
                          liveSensors?.gpuTemp != null ? `${Math.round(liveSensors.gpuTemp)}°C` : null,
                          liveSensors?.vramUsedMb != null
                            ? `${Math.round(liveSensors.vramUsedMb)} MB VRAM`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      />

                      <VitalMeter
                        channel="RAM"
                        name={hardware.live.ramShortLabel}
                        color="var(--signal-ram)"
                        pct={ramPct}
                        primary={
                          liveSensors?.ramUsedMb != null
                            ? `${(liveSensors.ramUsedMb / 1024).toFixed(1)} GB`
                            : "--"
                        }
                        secondary={`of ${Math.round(hardware.live.ramTotalMb / 1024)} GB (${ramPct}%)`}
                      />

                      <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 font-mono text-[11px] text-[var(--ink-muted)]">
                        <span>
                          {hardware.live.resolution} @ {hardware.live.refreshHz} Hz
                        </span>
                        <span className="truncate">{hardware.live.osBuild}</span>
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-1 items-center justify-center text-xs text-[var(--ink-muted)]">
                      {t("system.previewEmpty")}
                    </div>
                  )}
                </div>
              </section>
            </div>

            {/* Structured Recent Sessions Ledger Table */}
            <section className="igt-panel overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
                <div className="flex items-center gap-2 igt-label">
                  <Clock className="h-3.5 w-3.5 text-[var(--accent-ink)]" />
                  {t("dashboard.recentSessions")}
                </div>
                <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                  {recentSessions.length} {t("detail.sessionsLabel")}
                </span>
              </div>

              {recentSessions.length === 0 ? (
                <p className="px-5 py-8 text-center text-xs text-[var(--ink-muted)]">
                  {t("dashboard.noSessionsYet")}
                </p>
              ) : (
                <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-well)] text-[11px] font-semibold text-[var(--ink-muted)]">
                        <th className="py-2.5 pl-5 pr-3">{t("benchmarks.colGame")}</th>
                        <th className="px-3 py-2.5">FPS / 1% Low</th>
                        <th className="px-3 py-2.5">{t("dashboard.activeDuration")}</th>
                        <th className="py-2.5 pl-3 pr-5 text-right">{t("system.display")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {pagedRecentSessions.map((s) => (
                        <tr
                          key={s.id}
                          onClick={() => setSelectedGameId(s.gameId)}
                          className="cursor-pointer transition-colors hover:bg-[var(--surface-elevated)]"
                        >
                          <td className="py-2.5 pl-5 pr-3">
                            <span className="font-semibold text-[var(--ink-primary)]">
                              {s.gameName}
                            </span>
                            <span className="ml-2.5 font-mono text-[11px] text-[var(--ink-muted)]">
                              {new Date(s.startedAt).toLocaleString()}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 font-mono">
                            {s.fpsAvg != null ? (
                              <>
                                <span className="font-semibold text-[var(--accent-ink)]">
                                  {Math.round(s.fpsAvg)} FPS
                                </span>
                                {s.fpsLow1 != null && (
                                  <span className="text-[var(--signal-gpu)]">
                                    {" "}
                                    · 1% {Math.round(s.fpsLow1)}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-[var(--ink-muted)]">--</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 font-mono">
                            <span className="font-semibold text-[var(--ink-primary)]">
                              {formatPlaytime(s.activeS)}
                            </span>
                            {s.durationS !== s.activeS && (
                              <span className="ml-1.5 text-[var(--ink-muted)]">
                                ({formatPlaytime(s.durationS)})
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[var(--ink-secondary)]">
                            {s.resolution ?? "--"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {totalRecentPages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-xs text-[var(--ink-secondary)]">
                    <span className="font-mono">
                      {t("common.showingRange", {
                        from: recentStartIdx + 1,
                        to: Math.min(
                          recentStartIdx + RECENT_SESSIONS_PAGE_SIZE,
                          recentSessions.length,
                        ),
                        total: recentSessions.length,
                      })}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={safeRecentPage <= 1}
                        onClick={() => setRecentSessionsPage((p) => Math.max(1, p - 1))}
                        className="igt-btn-secondary !px-2.5 !py-1"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        {t("common.prev")}
                      </button>
                      <span className="px-2 font-mono text-[11px] font-semibold">
                        {t("common.pageOf", { page: safeRecentPage, total: totalRecentPages })}
                      </span>
                      <button
                        type="button"
                        disabled={safeRecentPage >= totalRecentPages}
                        onClick={() =>
                          setRecentSessionsPage((p) => Math.min(totalRecentPages, p + 1))
                        }
                        className="igt-btn-secondary !px-2.5 !py-1"
                      >
                        {t("common.next")}
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </>
              )}
            </section>
          </div>
        )}

        {/* STATISTICS & BENCHMARKS */}
        {!selectedGameId && activeTab === "statistics" && (
          <div className="mx-auto max-w-[1400px] space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
                  {t("dashboard.title")}
                </h1>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                  {t("dashboard.subtitle")}
                </p>
              </div>
              <div className="flex items-center gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-secondary)]">
                  <input
                    type="checkbox"
                    checked={includeHidden}
                    onChange={(e) => setIncludeHidden(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  {t("dashboard.includeHidden")}
                </label>
                <button
                  type="button"
                  onClick={handleScan}
                  disabled={scanning}
                  className="igt-btn-primary"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                  {scanning ? t("dashboard.scanning") : t("dashboard.scanNow")}
                </button>
              </div>
            </div>

            {scanMessage && (
              <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-2.5 text-xs font-medium text-[var(--accent-ink)]">
                {scanMessage}
              </div>
            )}

            {/* 4-Column Structured Statistics Deck */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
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
                <div className="my-2 border-t border-[var(--border-subtle)]" />
                <MetricRow
                  label={t("dashboard.totalPlaytime")}
                  value={formatPlaytime(stats?.totalPlaytimeS ?? 0)}
                />
                <MetricRow
                  label={t("dashboard.avgPlaytime")}
                  value={formatPlaytime(stats?.avgPlaytimeS ?? 0)}
                />
                <div className="my-2 border-t border-[var(--border-subtle)]" />
                <MetricRow
                  label={t("dashboard.totalInstallSize")}
                  value={formatBytes(stats?.totalInstallSize ?? 0)}
                  highlight
                />
              </Panel>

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
                  <div className="truncate text-right text-[11px] text-[var(--ink-muted)]">
                    {stats.longestSessionGame}
                  </div>
                )}
                <div className="my-2 border-t border-[var(--border-subtle)]" />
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

              <Panel title={t("dashboard.topPlaytime")}>
                {!stats || stats.topPlaytime.length === 0 ? (
                  <p className="text-xs text-[var(--ink-muted)]">{t("dashboard.noGamesYet")}</p>
                ) : (
                  <div className="space-y-2.5">
                    {stats.topPlaytime.map((g) => {
                      const barW =
                        g.playtimeS > 0
                          ? Math.max(4, Math.round((g.playtimeS / topPlaytimeMax) * 100))
                          : 0;
                      return (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => setSelectedGameId(g.id)}
                          className="group block w-full text-left"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium text-[var(--ink-primary)] group-hover:text-[var(--accent-ink)]">
                              {g.name}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-[var(--ink-secondary)]">
                              {g.playtimeS > 0 ? formatPlaytime(g.playtimeS) : t("dashboard.notPlayed")}
                            </span>
                          </div>
                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[var(--surface-well)]">
                            <div
                              style={{ width: `${barW}%` }}
                              className="h-full rounded-full bg-[var(--accent)] opacity-75 transition-opacity group-hover:opacity-100"
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </Panel>

              <Panel title={t("dashboard.libraryByStore")}>
                {!stats || stats.byStore.length === 0 ? (
                  <p className="text-xs text-[var(--ink-muted)]">—</p>
                ) : (
                  <div className="space-y-2.5">
                    {stats.byStore.map((s) => {
                      const share =
                        stats.totalGames > 0 ? Math.round((s.count / stats.totalGames) * 100) : 0;
                      return (
                        <div key={s.source}>
                          <MetricRow
                            label={STORE_LABELS[s.source] ?? s.source}
                            value={String(s.count)}
                            sub={`${share}%`}
                          />
                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[var(--surface-well)]">
                            <div
                              style={{ width: `${Math.max(3, share)}%` }}
                              className="h-full rounded-full bg-[var(--signal-cpu)] opacity-70"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Panel>
            </div>

            <ActivityHeatmap activity={stats?.dailyActivity ?? []} isDark={isDark} />

            <BenchmarksPanel
              isDark={isDark}
              games={games}
              hardware={hardware?.live ?? null}
            />
          </div>
        )}

        {/* GAME LIBRARY */}
        {!selectedGameId && activeTab === "library" && (
          <LibraryView
            games={games}
            filteredGames={filteredGames}
            activeGameId={activeSession?.gameId ?? null}
            searchQuery={searchQuery}
            storeFilter={storeFilter}
            includeHidden={includeHidden}
            scanning={scanning}
            onSearchChange={setSearchQuery}
            onStoreFilterChange={setStoreFilter}
            onIncludeHiddenChange={setIncludeHidden}
            onScan={handleScan}
            onSelectGame={setSelectedGameId}
            onToggleFlag={handleToggleFlag}
            onToggleCompleted={handleToggleCompleted}
            onDeleteGame={handleDeleteGame}
            onManualAdded={() => refreshData(includeHidden)}
          />
        )}

        {/* SYSTEM & HARDWARE */}
        {!selectedGameId && activeTab === "system" && (
          <SystemView
            hardware={hardware}
            liveSensors={liveSensors}
            onRefresh={refreshHardware}
          />
        )}

        {/* SETTINGS */}
        {!selectedGameId && activeTab === "settings" && (
          <div className="mx-auto max-w-[1400px] space-y-5">
            <div className="flex items-end justify-between">
              <div>
                <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
                  {t("settings.title")}
                </h1>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                  {t("settings.subtitle")}
                </p>
              </div>
              {savedIndicator && (
                <span className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-ink)]">
                  {t("settings.saved")}
                </span>
              )}
            </div>

            <section className="igt-panel space-y-4 p-5">
              <h2 className="text-sm font-semibold">{t("settings.appearance")}</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                    {t("settings.language")}
                  </label>
                  <select
                    value={settings.language}
                    onChange={(e) =>
                      updateSettings({ language: e.target.value as AppSettings["language"] })
                    }
                    className="igt-select w-full px-3 py-2 text-xs"
                  >
                    <option value="auto">{t("settings.languageAuto")}</option>
                    <option value="id">{t("settings.languageId")}</option>
                    <option value="en">{t("settings.languageEn")}</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                    {t("settings.theme")}
                  </label>
                  <select
                    value={settings.theme}
                    onChange={(e) =>
                      updateSettings({ theme: e.target.value as AppSettings["theme"] })
                    }
                    className="igt-select w-full px-3 py-2 text-xs"
                  >
                    <option value="system">{t("settings.themeSystem")}</option>
                    <option value="dark">{t("settings.themeDark")}</option>
                    <option value="light">{t("settings.themeLight")}</option>
                  </select>
                </div>
              </div>
            </section>

            <section className="igt-panel space-y-4 p-5">
              <h2 className="text-sm font-semibold">{t("settings.behavior")}</h2>
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {/* Left group: Startup & Storage Retention */}
                <div className="igt-well grid grid-rows-2 divide-y divide-[var(--border-subtle)] overflow-hidden">
                  <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-[var(--surface-elevated)]/35">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold">{t("settings.autostart")}</div>
                      <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
                        {t("settings.autostartHint")}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autostart}
                      onChange={(e) => toggleAutostart(e.target.checked)}
                      className="h-4 w-4 shrink-0 accent-emerald-500"
                    />
                  </label>

                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div className="min-w-0">
                      <label
                        htmlFor="setting-sample-retention"
                        className="block text-xs font-semibold"
                      >
                        {t("settings.sampleRetention")}
                      </label>
                      <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
                        {t("settings.sampleRetentionHint")}
                      </div>
                    </div>
                    <div className="relative w-24 shrink-0">
                      <input
                        id="setting-sample-retention"
                        type="number"
                        min={1}
                        max={90}
                        value={settings.sampleRetentionDays}
                        onChange={(e) =>
                          updateSettings({
                            sampleRetentionDays: Math.min(
                              90,
                              Math.max(1, Number(e.target.value) || 14),
                            ),
                          })
                        }
                        className="igt-input w-full py-1.5 pl-2.5 pr-10 text-right font-mono text-xs"
                      />
                      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--ink-muted)]">
                        {t("settings.unitDays")}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right group: Active Playtime & AFK Timeout (paired) */}
                <div className="igt-well grid grid-rows-2 divide-y divide-[var(--border-subtle)] overflow-hidden">
                  <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-[var(--surface-elevated)]/35">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold">
                        {t("settings.activePlaytimePrimary")}
                      </div>
                      <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
                        {t("settings.activePlaytimeHint")}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.activePlaytimePrimary}
                      onChange={(e) => updateSettings({ activePlaytimePrimary: e.target.checked })}
                      className="h-4 w-4 shrink-0 accent-emerald-500"
                    />
                  </label>

                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div className="min-w-0">
                      <label
                        htmlFor="setting-afk-threshold"
                        className="block text-xs font-semibold"
                      >
                        {t("settings.afkThreshold")}
                      </label>
                      <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
                        {t("settings.afkHint")}
                      </div>
                    </div>
                    <div className="relative w-24 shrink-0">
                      <input
                        id="setting-afk-threshold"
                        type="number"
                        min={1}
                        max={60}
                        value={settings.afkThresholdMinutes}
                        onChange={(e) =>
                          updateSettings({
                            afkThresholdMinutes: Math.min(
                              60,
                              Math.max(1, Number(e.target.value) || 5),
                            ),
                          })
                        }
                        className="igt-input w-full py-1.5 pl-2.5 pr-10 text-right font-mono text-xs"
                      />
                      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--ink-muted)]">
                        {t("settings.unitMin")}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Telemetry SQLite Flush Interval (RAM buffer -> SSD write cadence) */}
              <div className="igt-well flex flex-wrap items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="setting-telemetry-flush"
                    className="block text-xs font-semibold"
                  >
                    {t("settings.telemetryFlush")}
                  </label>
                  <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
                    {t("settings.telemetryFlushHint")}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative w-24 shrink-0">
                    <input
                      id="setting-telemetry-flush"
                      type="number"
                      min={5}
                      max={300}
                      value={settings.telemetryFlushIntervalS ?? 60}
                      onChange={(e) =>
                        updateSettings({
                          telemetryFlushIntervalS: Math.min(
                            300,
                            Math.max(5, Number(e.target.value) || 60),
                          ),
                        })
                      }
                      className="igt-input w-full py-1.5 pl-2.5 pr-10 text-right font-mono text-xs"
                    />
                    <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--ink-muted)]">
                      {t("settings.unitSec")}
                    </span>
                  </div>
                  {[10, 30, 60, 120, 300].map((sec) => {
                    const active = (settings.telemetryFlushIntervalS ?? 60) === sec;
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => updateSettings({ telemetryFlushIntervalS: sec })}
                        className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-semibold transition-colors ${
                          active
                            ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                            : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {sec}s
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            <OverlaySettingsPanel
              perms={perms}
              liveSensors={liveSensors}
              activeSession={activeSession}
              onPermsChange={(next) => {
                setPerms(next);
                setTimeout(() => {
                  getLiveSensors().then(setLiveSensors).catch(() => {});
                }, 600);
              }}
            />
            <SyncBackupPanel onDataChanged={() => refreshData(includeHidden)} />
            <SystemPermissionsPanel
              perms={perms}
              onPermsChange={(next) => {
                setPerms(next);
                setTimeout(() => {
                  getLiveSensors().then(setLiveSensors).catch(() => {});
                }, 600);
              }}
              onRefreshPerms={async () => {
                const p = await checkPermissions();
                setPerms(p);
              }}
              currentVersion={appInfo?.version}
              pendingUpdate={pendingUpdate}
              releaseInfo={releaseInfo}
              checkingUpdate={checkingUpdate}
              installingUpdate={installingUpdate}
              downloadPct={downloadPct}
              updateMessage={updateMessage}
              updateError={updateError}
              onCheckUpdate={handleCheckUpdate}
              onInstallUpdate={handleInstallUpdate}
            />
          </div>
        )}
      </main>
    </div>
  );
}

function VitalMeter({
  channel,
  name,
  color,
  pct,
  primary,
  secondary,
}: {
  channel: string;
  name: string;
  color: string;
  pct: number;
  primary: string;
  secondary?: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            style={{ color }}
            className="shrink-0 font-mono text-[11px] font-bold tracking-wider"
          >
            {channel}
          </span>
          <span className="truncate font-medium text-[var(--ink-secondary)]">{name}</span>
        </div>
        <div className="flex shrink-0 items-baseline gap-2 font-mono">
          <span className="font-bold text-[var(--ink-primary)]">{primary}</span>
          {secondary && <span className="text-[11px] text-[var(--ink-muted)]">{secondary}</span>}
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-well)]">
        <div
          style={{ width: `${Math.max(2, pct)}%`, backgroundColor: color }}
          className="h-full rounded-full transition-[width] duration-300"
        />
      </div>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="igt-panel p-4">
      <div className="mb-3 igt-label">{title}</div>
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
      <span className="text-[var(--ink-secondary)]">{label}</span>
      <div className="flex items-center gap-2 font-mono">
        <span className={highlight ? "font-bold text-[var(--accent-ink)]" : "font-semibold"}>
          {value}
        </span>
        {sub !== undefined && (
          <span className="w-9 text-right text-[var(--ink-muted)]">{sub}</span>
        )}
      </div>
    </div>
  );
}
