import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Columns2,
  Film,
  FolderOpen,
  GripVertical,
  ImageDown,
  LayoutGrid,
  Link2,
  Move,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sliders,
  SlidersHorizontal,
  Type,
  Unlink2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from "lucide-react";
import {
  BenchmarkRecord,
  BenchmarkSamplePoint,
  DEFAULT_OVERLAY_METRIC_ORDERS,
  DEFAULT_OVERLAY_ROW_ORDER,
  DEFAULT_OVERLAY_VERTICAL_GROUPS,
  exportPngFile,
  GameRecord,
  getActiveOverlayRowOrder,
  getBenchmarkVideoUrl,
  getCompareOsdConfigRaw,
  getOverlayConfig,
  HardwareInfo,
  MAX_VERTICAL_ROW_ITEMS,
  OverlayConfig,
  OverlayMetricOrders,
  OverlayRowKey,
  OverlayVerticalGroups,
  resolveDiskLabels,
  revealExportedVideo,
  saveCompareOsdConfigRaw,
} from "../lib/tauri";
import { renderComparisonShareCardPng } from "../lib/compareCardRenderer";
import {
  AudioSource,
  buildOsdLines,
  CompareBannerConfig,
  CompareOsdState,
  createCompareOsdState,
  DEFAULT_FRAMING,
  detectAvailableOsdMetrics,
  exportComparisonVideo,
  ExportVideoPreset,
  HudPosition,
  RUN_ACCENT_COLORS,
  RUN_BADGES,
  VideoCompareLayout,
  VideoFraming,
} from "../lib/compareVideoRenderer";

type CompareChartMode = "fps" | "frametime" | "temp" | "power";
type DeltaDirection = "b_vs_a" | "a_vs_b";

interface PersistedCompareOsd {
  osdState: CompareOsdState;
  linkOsdPos: boolean;
  hudPos: HudPosition;
  wipePositions: [HudPosition, HudPosition];
}

interface BenchmarkCompareModalProps {
  initialRuns: BenchmarkRecord[];
  games?: GameRecord[];
  hardware?: HardwareInfo | null;
  isDark: boolean;
  onClose: () => void;
}

function parseSamples(raw?: string | null): BenchmarkSamplePoint[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function defaultRunLabel(
  b: BenchmarkRecord,
  allSameGame: boolean,
  hasDistinctGpus: boolean,
  hasDistinctCpus: boolean,
): string {
  if (b.label?.trim()) {
    return b.label.trim();
  }
  if (allSameGame && hasDistinctGpus && b.gpuName) {
    return b.framegenTech ? `${b.gpuName} (${b.framegenTech})` : b.gpuName;
  }
  if (allSameGame && hasDistinctCpus && b.cpuName) {
    return b.framegenTech ? `${b.cpuName} (${b.framegenTech})` : b.cpuName;
  }
  const parts = [b.framegenTech, b.lsfgResolution ?? b.resolution, b.graphicsApi].filter(Boolean);
  if (allSameGame) {
    if (parts.length > 0) return parts.join(" · ");
    if (b.gpuName) return b.gpuName;
  }
  if (parts.length > 0) return `${b.gameName} (${parts.join(" · ")})`;
  return b.gameName;
}

function fmt1(v: number | null | undefined): string {
  return v != null && Number.isFinite(v) ? v.toFixed(1) : "--";
}

function fmt0(v: number | null | undefined, suffix = ""): string {
  return v != null && Number.isFinite(v) ? `${Math.round(v)}${suffix}` : "--";
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function fmtTimePrecise(sec: number): string {
  const clamped = Math.max(0, sec);
  const m = Math.floor(clamped / 60);
  const rem = clamped - m * 60;
  const whole = Math.floor(rem);
  const tenths = Math.round((rem - whole) * 10);
  if (tenths === 0 || tenths === 10) {
    const adjWhole = tenths === 10 ? whole + 1 : whole;
    const adjM = m + Math.floor(adjWhole / 60);
    const adjS = adjWhole % 60;
    return `${adjM}:${String(adjS).padStart(2, "0")}`;
  }
  return `${m}:${String(whole).padStart(2, "0")}.${tenths}`;
}

function parseTimeInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":");
    if (parts.length !== 2) return null;
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0) return null;
    return mins * 60 + secs;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function computeDelta(
  base: number | null | undefined,
  target: number | null | undefined,
  higherIsBetter: boolean,
): { label: string; tone: "good" | "bad" | "neutral" } {
  if (
    base == null ||
    target == null ||
    !Number.isFinite(base) ||
    !Number.isFinite(target) ||
    Math.abs(base) < 0.001
  ) {
    return { label: "--", tone: "neutral" };
  }
  const pct = ((target - base) / Math.abs(base)) * 100;
  if (Math.abs(pct) < 0.1) return { label: "0.0%", tone: "neutral" };
  const sign = pct > 0 ? "+" : "";
  const good = higherIsBetter ? pct > 0 : pct < 0;
  return { label: `${sign}${pct.toFixed(1)}%`, tone: good ? "good" : "bad" };
}

function videoFramingStyle(f: VideoFraming): React.CSSProperties {
  const ox = 50 + f.panX * 50;
  const oy = 50 + f.panY * 50;
  return {
    objectPosition: `${ox}% ${oy}%`,
    transform: `scale(${f.zoom})`,
    transformOrigin: `${ox}% ${oy}%`,
  };
}

export default function BenchmarkCompareModal({
  initialRuns,
  games = [],
  hardware = null,
  isDark,
  onClose,
}: BenchmarkCompareModalProps) {
  const { t } = useTranslation();

  const clampedInitial = useMemo(() => initialRuns.slice(0, 4), [initialRuns]);
  const allSameGame = useMemo(
    () =>
      clampedInitial.length > 1 &&
      clampedInitial.every((r) => r.gameName === clampedInitial[0].gameName),
    [clampedInitial],
  );
  const hasDistinctGpus = useMemo(() => {
    const set = new Set(clampedInitial.map((r) => (r.gpuName ?? "").trim()).filter(Boolean));
    return set.size > 1;
  }, [clampedInitial]);
  const hasDistinctCpus = useMemo(() => {
    const set = new Set(clampedInitial.map((r) => (r.cpuName ?? "").trim()).filter(Boolean));
    return set.size > 1;
  }, [clampedInitial]);

  const [runs, setRuns] = useState<BenchmarkRecord[]>(clampedInitial);
  const [labels, setLabels] = useState<string[]>(() =>
    clampedInitial.map((r) => defaultRunLabel(r, allSameGame, hasDistinctGpus, hasDistinctCpus)),
  );
  const [deltaDir, setDeltaDir] = useState<DeltaDirection>("b_vs_a");
  const [chartMode, setChartMode] = useState<CompareChartMode>("fps");

  // Bottom Title Banner (auto-enabled for 3+ runs or cross-PC GPU/CPU comparisons)
  const [banner, setBanner] = useState<CompareBannerConfig>(() => ({
    enabled: clampedInitial.length >= 3 || (allSameGame && (hasDistinctGpus || hasDistinctCpus)),
    title: allSameGame ? clampedInitial[0]?.gameName ?? "" : "",
    subtitle: [clampedInitial[0]?.resolution, clampedInitial[0]?.graphicsApi]
      .filter(Boolean)
      .join(", "),
  }));

  // Video stage state
  const [videoLayout, setVideoLayout] = useState<VideoCompareLayout>("side-by-side");
  const [wipePct, setWipePct] = useState<number>(50);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [rawDurations, setRawDurations] = useState<number[]>(() =>
    clampedInitial.map((r) => Math.max(r.durationS, 1)),
  );
  const [offsets, setOffsets] = useState<number[]>(() => clampedInitial.map(() => 0));
  const [duration, setDuration] = useState<number>(() =>
    Math.max(1, ...clampedInitial.map((r) => r.durationS)),
  );
  const [exportStart, setExportStart] = useState<number>(0);
  const [exportEnd, setExportEnd] = useState<number>(() =>
    Math.max(1, ...clampedInitial.map((r) => r.durationS)),
  );
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [audioSource, setAudioSource] = useState<AudioSource>("mute");
  const [videoErrs, setVideoErrs] = useState<boolean[]>(() => clampedInitial.map(() => false));

  // Video Framing (Zoom & Pan)
  const [linkFraming, setLinkFraming] = useState<boolean>(true);
  const [framings, setFramings] = useState<VideoFraming[]>(() =>
    clampedInitial.map(() => ({ ...DEFAULT_FRAMING })),
  );
  const [activeFramingIdx, setActiveFramingIdx] = useState<number>(0);

  // 1:1 IGT OSD (On-Screen Display) state — persisted in SQLite (`compare_osd_config`), seeded from Settings on first use
  const [osdState, setOsdState] = useState<CompareOsdState>(() => createCompareOsdState(null));
  const [showOsdCustomizer, setShowOsdCustomizer] = useState<boolean>(false);
  const [linkOsdPos, setLinkOsdPos] = useState<boolean>(true);
  const [hudPositions, setHudPositions] = useState<HudPosition[]>(() =>
    clampedInitial.map(() => ({ xPct: 3, yPct: 4 })),
  );
  const savedHudPosRef = useRef<HudPosition>({ xPct: 3, yPct: 4 });
  const savedWipePosRef = useRef<[HudPosition, HudPosition]>([
    { xPct: 3, yPct: 4 },
    { xPct: 60, yPct: 4 },
  ]);
  const compareConfigReadyRef = useRef<boolean>(false);
  const skipNextAutoSaveRef = useRef<boolean>(false);
  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveJsonRef = useRef<string | null>(null);
  const [stageHeight, setStageHeight] = useState<number>(480);
  const [diskLabelByPath, setDiskLabelByPath] = useState<Record<string, string>>({});

  // Resolve real storage drive + media labels (e.g. "Disk D: SSD" / "Disk C: NVMe") for local games
  useEffect(() => {
    const dirs = runs
      .map((r) => {
        const g = games.find(
          (gm) =>
            gm.id === r.gameId ||
            gm.name.trim().toLowerCase() === r.gameName.trim().toLowerCase(),
        );
        return g?.installDir || g?.executables?.[0] || null;
      })
      .filter((d): d is string => Boolean(d));
    if (dirs.length === 0) return;
    let cancelled = false;
    resolveDiskLabels(dirs)
      .then((map) => {
        if (!cancelled) setDiskLabelByPath(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [runs, games]);

  const runFallbackDiskLabels = useMemo(
    () =>
      runs.map((r) => {
        const g = games.find(
          (gm) =>
            gm.id === r.gameId ||
            gm.name.trim().toLowerCase() === r.gameName.trim().toLowerCase(),
        );
        const path = g?.installDir || g?.executables?.[0] || null;
        return path ? (diskLabelByPath[path] ?? null) : null;
      }),
    [runs, games, diskLabelByPath],
  );

  // Pointer-Event drag-reorder state for OSD rows & metric chips (never HTML5 draggable)
  type CompareVDropSpec =
    | { kind: "into"; rowIdx: number }
    | { kind: "between"; insertRowIdx: number };
  const [draggingRowKey, setDraggingRowKey] = useState<OverlayRowKey | null>(null);
  const [draggingChipId, setDraggingChipId] = useState<string | null>(null);
  const [draggingVertGroup, setDraggingVertGroup] = useState<
    keyof OverlayVerticalGroups | null
  >(null);
  const [osdVDropTarget, setOsdVDropTarget] = useState<{
    group: keyof OverlayVerticalGroups;
    spec: CompareVDropSpec;
  } | null>(null);
  const osdRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const osdChipRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const osdSubRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const suppressChipClickRef = useRef<boolean>(false);

  // Export PNG & Export Video state
  const [exportingPng, setExportingPng] = useState<boolean>(false);
  const [videoPreset, setVideoPreset] = useState<ExportVideoPreset>("1080p60");
  const [exportingVideo, setExportingVideo] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<{ cur: number; total: number } | null>(null);
  const [lastExportedVideoPath, setLastExportedVideoPath] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const exportAbortRef = useRef<AbortController | null>(null);
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([]);
  const paneRefs = useRef<(HTMLDivElement | null)[]>([]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const chartElRef = useRef<HTMLDivElement | null>(null);
  const chartInstRef = useRef<echarts.ECharts | null>(null);

  const samplesList = useMemo(() => runs.map((r) => parseSamples(r.samplesJson)), [runs]);
  const avail = useMemo(
    () => detectAvailableOsdMetrics(runs, samplesList),
    [runs, samplesList],
  );

  const videoUrls = useMemo(
    () => runs.map((r) => (r.videoPath ? getBenchmarkVideoUrl(r.id) : null)),
    [runs],
  );
  const hasVideo = useMemo(
    () => runs.map((r, i) => Boolean(r.videoPath) && !videoErrs[i]),
    [runs, videoErrs],
  );
  const hasAnyVideo = useMemo(() => runs.some((r) => Boolean(r.videoPath)), [runs]);
  const primaryVideoIdx = useMemo(() => hasVideo.findIndex(Boolean), [hasVideo]);

  const syncFromSettings = useCallback(() => {
    getOverlayConfig()
      .then((cfg) => {
        if (cfg) {
          setOsdState((prev) => ({
            ...createCompareOsdState(cfg),
            enabled: prev.enabled,
            showRunBadge: prev.showRunBadge,
            showAbPrefix: prev.showAbPrefix,
          }));
        }
      })
      .catch(() => {});
  }, []);

  // Load saved Compare OSD setup (Horizontal + Vertical + positions); fall back to Settings on first use
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await getCompareOsdConfigRaw();
        if (!cancelled && raw) {
          const parsed = JSON.parse(raw) as Partial<PersistedCompareOsd>;
          if (parsed?.osdState?.overlay) {
            const hydrated = createCompareOsdState(parsed.osdState.overlay);
            hydrated.enabled = parsed.osdState.enabled ?? true;
            hydrated.showRunBadge = parsed.osdState.showRunBadge ?? true;
            hydrated.showAbPrefix = parsed.osdState.showAbPrefix ?? false;
            if (
              parsed.hudPos &&
              Number.isFinite(parsed.hudPos.xPct) &&
              Number.isFinite(parsed.hudPos.yPct)
            ) {
              savedHudPosRef.current = {
                xPct: parsed.hudPos.xPct,
                yPct: parsed.hudPos.yPct,
              };
            }
            if (
              Array.isArray(parsed.wipePositions) &&
              parsed.wipePositions.length === 2 &&
              Number.isFinite(parsed.wipePositions[0]?.xPct) &&
              Number.isFinite(parsed.wipePositions[0]?.yPct) &&
              Number.isFinite(parsed.wipePositions[1]?.xPct) &&
              Number.isFinite(parsed.wipePositions[1]?.yPct)
            ) {
              savedWipePosRef.current = [
                { xPct: parsed.wipePositions[0].xPct, yPct: parsed.wipePositions[0].yPct },
                { xPct: parsed.wipePositions[1].xPct, yPct: parsed.wipePositions[1].yPct },
              ];
            }
            skipNextAutoSaveRef.current = true;
            compareConfigReadyRef.current = true;
            setOsdState(hydrated);
            if (typeof parsed.linkOsdPos === "boolean") setLinkOsdPos(parsed.linkOsdPos);
            setHudPositions(clampedInitial.map(() => ({ ...savedHudPosRef.current })));
            return;
          }
        }
      } catch {
        // Invalid saved JSON — fall back to Settings seed
      }
      try {
        const cfg = await getOverlayConfig();
        if (!cancelled && cfg) {
          skipNextAutoSaveRef.current = true;
          compareConfigReadyRef.current = true;
          setOsdState((prev) => ({
            ...createCompareOsdState(cfg),
            enabled: prev.enabled,
            showRunBadge: prev.showRunBadge,
            showAbPrefix: prev.showAbPrefix,
          }));
          return;
        }
      } catch {
        // Keep defaults
      }
      if (!cancelled) {
        compareConfigReadyRef.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clampedInitial]);

  // Auto-save Compare OSD customizations (both Horizontal & Vertical arrangements + positions)
  useEffect(() => {
    if (!compareConfigReadyRef.current) return;
    if (skipNextAutoSaveRef.current) {
      skipNextAutoSaveRef.current = false;
      return;
    }
    if (videoLayout === "wipe" && hudPositions.length >= 2) {
      savedWipePosRef.current = [{ ...hudPositions[0] }, { ...hudPositions[1] }];
    } else if (hudPositions[0]) {
      savedHudPosRef.current = { ...hudPositions[0] };
    }
    const payload: PersistedCompareOsd = {
      osdState,
      linkOsdPos,
      hudPos: savedHudPosRef.current,
      wipePositions: savedWipePosRef.current,
    };
    const json = JSON.stringify(payload);
    pendingSaveJsonRef.current = json;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const toSave = pendingSaveJsonRef.current;
      pendingSaveJsonRef.current = null;
      if (toSave) void saveCompareOsdConfigRaw(toSave);
    }, 250);
  }, [osdState, linkOsdPos, hudPositions, videoLayout]);

  // Flush any pending debounced Compare OSD save immediately on modal close/unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const toSave = pendingSaveJsonRef.current;
      pendingSaveJsonRef.current = null;
      if (toSave) void saveCompareOsdConfigRaw(toSave);
    };
  }, []);

  // Keep preview OSD font size proportional to actual stage height (matches Canvas export 1:1)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 50) setStageHeight(h);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [videoLayout, hasAnyVideo]);

  const updateOverlay = useCallback((patch: Partial<OverlayConfig>) => {
    setOsdState((prev) => ({
      ...prev,
      overlay: { ...prev.overlay, ...patch },
    }));
  }, []);

  // Restore saved OSD positions when switching video layout
  useEffect(() => {
    if (videoLayout === "wipe" && runs.length === 2) {
      setHudPositions([
        { ...savedWipePosRef.current[0] },
        { ...savedWipePosRef.current[1] },
      ]);
    } else {
      setHudPositions(runs.map(() => ({ ...savedHudPosRef.current })));
    }
  }, [videoLayout, runs.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !exportingVideo) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, exportingVideo]);

  // Recompute effective timeline duration whenever offsets or raw durations change
  useEffect(() => {
    const remainings = runs
      .map((_, i) => (hasVideo[i] ? Math.max(1, (rawDurations[i] ?? 1) - (offsets[i] ?? 0)) : null))
      .filter((v): v is number => v !== null);
    const eff =
      remainings.length > 0
        ? Math.max(1, Math.min(...remainings))
        : Math.max(1, ...runs.map((r) => r.durationS));
    setDuration(eff);
    setExportStart((prev) => Math.min(prev, Math.max(0, eff - 1)));
    setExportEnd((prev) => (prev <= 0 || prev > eff ? eff : Math.max(1, prev)));
  }, [rawDurations, offsets, hasVideo, runs]);

  useEffect(() => {
    videoRefs.current.forEach((v) => {
      if (v) v.playbackRate = playbackRate;
    });
  }, [playbackRate]);

  useEffect(() => {
    videoRefs.current.forEach((v, i) => {
      if (v) v.muted = audioSource !== i;
    });
  }, [audioSource]);

  const handleSwapRuns = useCallback((i: number, j: number) => {
    if (i < 0 || j < 0 || i >= runs.length || j >= runs.length || i === j) return;
    const swapArr = <T,>(arr: T[]) => {
      const next = [...arr];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    };
    setRuns(swapArr);
    setLabels(swapArr);
    setFramings(swapArr);
    setOffsets(swapArr);
    setRawDurations(swapArr);
    setVideoErrs(swapArr);
    setHudPositions(swapArr);
  }, [runs.length]);

  const syncPlayPause = useCallback(() => {
    if (isPlaying) {
      videoRefs.current.forEach((v) => v?.pause());
      setIsPlaying(false);
    } else {
      videoRefs.current.forEach((v, i) => {
        if (!v) return;
        const tgt = (offsets[i] ?? 0) + currentTime;
        const clamped = Math.min(tgt, v.duration || tgt);
        if (Math.abs(v.currentTime - clamped) > 0.15) v.currentTime = clamped;
        void v.play().catch(() => {});
      });
      setIsPlaying(true);
    }
  }, [isPlaying, currentTime, offsets]);

  const handleSeek = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, Math.min(duration, sec));
      setCurrentTime(clamped);
      videoRefs.current.forEach((v, i) => {
        if (!v) return;
        const t = (offsets[i] ?? 0) + clamped;
        v.currentTime = Math.min(t, v.duration || t);
      });
    },
    [duration, offsets],
  );

  const applyOffset = useCallback(
    (idx: number, rawSec: number) => {
      const maxOff = Math.max(0, (rawDurations[idx] ?? 1) - 1);
      const nextVal = Math.max(0, Math.min(maxOff, Math.round(rawSec * 10) / 10));
      setOffsets((prev) => prev.map((v, i) => (i === idx ? nextVal : v)));
      const v = videoRefs.current[idx];
      if (v) {
        const tgt = nextVal + currentTime;
        v.currentTime = Math.min(tgt, v.duration || tgt);
      }
    },
    [rawDurations, currentTime],
  );

  const handlePrimaryTimeUpdate = useCallback(() => {
    if (exportingVideo || primaryVideoIdx === -1) return;
    const primary = videoRefs.current[primaryVideoIdx];
    if (!primary) return;
    const primaryOffset = offsets[primaryVideoIdx] ?? 0;
    const timelineT = Math.max(0, primary.currentTime - primaryOffset);
    setCurrentTime(timelineT);
    videoRefs.current.forEach((v, i) => {
      if (!v || i === primaryVideoIdx || v.paused || v.readyState < 2) return;
      const targetSec = (offsets[i] ?? 0) + timelineT;
      if (Math.abs(v.currentTime - targetSec) > 0.15 && targetSec < (v.duration || Infinity)) {
        v.currentTime = targetSec;
      }
    });
  }, [exportingVideo, primaryVideoIdx, offsets]);

  const handleMetadataLoaded = useCallback((idx: number) => {
    const d = videoRefs.current[idx]?.duration;
    if (d != null && Number.isFinite(d) && d > 0) {
      setRawDurations((prev) => prev.map((v, i) => (i === idx ? d : v)));
    }
  }, []);

  // Pointer Events Wipe Slider drag (2-run mode)
  const handleWipePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const rect = stage.getBoundingClientRect();
    const update = (clientX: number) => {
      const pct = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
      setWipePct(Math.max(4, Math.min(96, pct)));
    };
    update(e.clientX);
    const onMove = (ev: PointerEvent) => update(ev.clientX);
    const onUp = () => {
      target.releasePointerCapture(e.pointerId);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Pointer Events Video Pan drag
  const handleVideoPanPointerDown = (
    idx: number,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (exportingVideo || e.button !== 0) return;
    const container = e.currentTarget;
    const rect = container.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const base = { ...(framings[idx] ?? DEFAULT_FRAMING) };

    container.setPointerCapture(e.pointerId);
    setActiveFramingIdx(idx);

    const onMove = (ev: PointerEvent) => {
      const dxPct = ((ev.clientX - startX) / Math.max(1, rect.width)) * 2.2;
      const dyPct = ((ev.clientY - startY) / Math.max(1, rect.height)) * 2.2;
      const nextPanX = Math.max(-1, Math.min(1, base.panX - dxPct));
      const nextPanY = Math.max(-1, Math.min(1, base.panY - dyPct));
      setFramings((prev) =>
        prev.map((f, i) =>
          linkFraming || i === idx ? { ...f, panX: nextPanX, panY: nextPanY } : f,
        ),
      );
    };
    const onUp = () => {
      try {
        container.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Pointer Events OSD drag
  const handleOsdPointerDown = (idx: number, e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (exportingVideo || e.button !== 0) return;
    const pane = videoLayout === "wipe" ? stageRef.current : paneRefs.current[idx];
    if (!pane) return;

    const osdEl = e.currentTarget;
    osdEl.setPointerCapture(e.pointerId);
    const paneRect = pane.getBoundingClientRect();
    const osdRect = osdEl.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origPos = hudPositions[idx] ?? { xPct: 3, yPct: 4 };
    const maxXPct = Math.max(
      8,
      ((paneRect.width - osdRect.width) / Math.max(1, paneRect.width)) * 100,
    );
    const maxYPct = Math.max(
      8,
      ((paneRect.height - osdRect.height) / Math.max(1, paneRect.height)) * 100,
    );

    const onMove = (ev: PointerEvent) => {
      const dxPct = ((ev.clientX - startX) / Math.max(1, paneRect.width)) * 100;
      const dyPct = ((ev.clientY - startY) / Math.max(1, paneRect.height)) * 100;
      const next: HudPosition = {
        xPct: Math.max(0, Math.min(maxXPct, origPos.xPct + dxPct)),
        yPct: Math.max(0, Math.min(maxYPct, origPos.yPct + dyPct)),
      };
      setHudPositions((prev) =>
        prev.map((p, i) =>
          (linkOsdPos && videoLayout !== "wipe") || i === idx ? next : p,
        ),
      );
    };
    const onUp = () => {
      try {
        osdEl.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Multi-series ECharts comparison timeline (2–4 runs)
  const hasAnySamples = useMemo(
    () => samplesList.some((s) => s.length > 0),
    [samplesList],
  );

  useEffect(() => {
    if (!chartElRef.current || !hasAnySamples) return;
    if (!chartInstRef.current) {
      chartInstRef.current = echarts.init(chartElRef.current);
    }
    const chart = chartInstRef.current;

    const maxT = Math.max(0, ...samplesList.map((s) => s[s.length - 1]?.t ?? 0));
    const axisSeconds = Array.from({ length: maxT + 1 }, (_, i) => i);
    const xLabels = axisSeconds.map((s) => `${s}s`);

    const mapBySec = (
      samples: BenchmarkSamplePoint[],
      pick: (s: BenchmarkSamplePoint) => number | null | undefined,
    ) => {
      const lookup = new Map<number, number | null>();
      for (const s of samples) {
        const val = pick(s);
        lookup.set(s.t, val != null && Number.isFinite(val) ? val : null);
      }
      return axisSeconds.map((sec) => lookup.get(sec) ?? null);
    };

    const textColor = isDark ? "#9aa7bd" : "#475569";
    const splitColor = isDark ? "rgba(226,232,240,0.07)" : "rgba(15,23,42,0.08)";
    const tooltipBg = isDark ? "#141922" : "#ffffff";
    const tooltipBorder = isDark ? "rgba(226,232,240,0.14)" : "rgba(15,23,42,0.12)";

    let yAxisName = "FPS";
    let pickFn: (s: BenchmarkSamplePoint) => number | null | undefined = (s) => s.fps;
    if (chartMode === "frametime") {
      yAxisName = "ms";
      pickFn = (s) => s.frametimeMs;
    } else if (chartMode === "temp") {
      yAxisName = "°C";
      pickFn = (s) => s.gpuTemp;
    } else if (chartMode === "power") {
      yAxisName = "W";
      pickFn = (s) => s.gpuPowerW;
    }

    const cursorSec = Math.min(maxT, Math.max(0, Math.floor(currentTime)));
    const markLine = hasAnyVideo
      ? {
          silent: true,
          symbol: "none",
          animation: false,
          lineStyle: { color: "#f43f5e", width: 2, type: "solid" as const },
          label: {
            formatter: `${cursorSec}s`,
            color: "#f43f5e",
            fontSize: 10,
            fontFamily: "IBM Plex Mono, monospace",
          },
          data: [{ xAxis: `${cursorSec}s` }],
        }
      : undefined;

    chart.setOption(
      {
        backgroundColor: "transparent",
        animation: false,
        tooltip: {
          trigger: "axis",
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          textStyle: { color: isDark ? "#f4f4f5" : "#18181b", fontSize: 12 },
        },
        legend: {
          top: 0,
          right: 8,
          textStyle: { color: textColor, fontSize: 11 },
        },
        grid: { left: 50, right: 20, top: 32, bottom: 26 },
        xAxis: {
          type: "category",
          data: xLabels,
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
        series: runs.map((_, idx) => {
          const color = RUN_ACCENT_COLORS[idx] ?? "#10b981";
          const badge = RUN_BADGES[idx] ?? `${idx + 1}`;
          return {
            name: `${badge}: ${labels[idx] || badge}`,
            type: "line",
            showSymbol: false,
            smooth: 0.15,
            data: mapBySec(samplesList[idx] ?? [], pickFn),
            lineStyle: { color, width: 2.2 },
            itemStyle: { color },
            markLine: idx === 0 ? markLine : undefined,
          };
        }),
      },
      true,
    );

    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [runs, samplesList, hasAnySamples, chartMode, isDark, labels, currentTime, hasAnyVideo]);

  useEffect(() => {
    return () => {
      chartInstRef.current?.dispose();
      chartInstRef.current = null;
    };
  }, []);

  async function handleExportPng() {
    setExportingPng(true);
    setErrorMsg(null);
    try {
      if (document.fonts?.ready) await document.fonts.ready;
      const dataUrl = renderComparisonShareCardPng({
        runs: runs.map((bench, i) => ({
          bench,
          label: labels[i] || RUN_BADGES[i] || `Run ${i + 1}`,
          samples: samplesList[i] ?? [],
        })),
        bannerTitle: banner.enabled ? banner.title : undefined,
        bannerSubtitle: banner.enabled ? banner.subtitle : undefined,
      });
      if (!dataUrl) return;
      const slug = labels
        .map((l) => l.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 14))
        .filter(Boolean)
        .join("_vs_")
        .slice(0, 48);
      const saved = await exportPngFile(
        `IGT_Compare_${slug || "Benchmarks"}_${new Date().toISOString().slice(0, 10)}.png`,
        dataUrl,
      );
      if (saved) {
        setLastExportedVideoPath(null);
        setStatusMsg(`${t("settings.saved")}: ${saved.split(/[\\/]/).pop() ?? saved}`);
        setTimeout(() => setStatusMsg(null), 4000);
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setExportingPng(false);
    }
  }

  async function handleExportVideo() {
    if (!hasAnyVideo || exportingVideo) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setLastExportedVideoPath(null);
    setIsPlaying(false);

    const trimStart = Math.max(0, Math.min(exportStart, Math.max(0, duration - 0.5)));
    const trimEnd = Math.max(trimStart + 0.5, Math.min(exportEnd, duration));

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportingVideo(true);
    setExportProgress({ cur: 0, total: Math.max(1, trimEnd - trimStart) });

    try {
      const slug = labels
        .map((l) => l.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 14))
        .filter(Boolean)
        .join("_vs_")
        .slice(0, 44);
      const saved = await exportComparisonVideo({
        preset: videoPreset,
        audioSource,
        exportStart: trimStart,
        exportEnd: trimEnd,
        offsets,
        defaultFilename: `IGT_Compare_${slug || "Video"}_${videoPreset}_${new Date().toISOString().slice(0, 10)}`,
        getFrameParams: (sampleTimes) => ({
          items: runs.map((run, i) => ({
            video: hasVideo[i] ? videoRefs.current[i] ?? null : null,
            run,
            samples: samplesList[i] ?? [],
            label: labels[i] || RUN_BADGES[i] || `Run ${i + 1}`,
            framing: framings[i] ?? DEFAULT_FRAMING,
            hudPos: hudPositions[i] ?? { xPct: 3, yPct: 4 },
            sampleTime: sampleTimes[i] ?? 0,
            diskLabel: runFallbackDiskLabels[i] ?? null,
          })),
          layout: videoLayout,
          wipePct,
          osdState,
          banner,
          hardware,
        }),
        onProgress: (cur, total) => setExportProgress({ cur, total }),
        abortSignal: controller.signal,
      });
      if (saved) {
        setLastExportedVideoPath(saved);
        setStatusMsg(`${t("compare.videoExported")}: ${saved.split(/[\\/]/).pop() ?? saved}`);
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      exportAbortRef.current = null;
      setExportingVideo(false);
      setExportProgress(null);
    }
  }

  function handleCancelExportVideo() {
    exportAbortRef.current?.abort();
  }

  const osdLinesList = useMemo(
    () =>
      runs.map((r, i) =>
        buildOsdLines(
          r,
          samplesList[i] ?? [],
          (offsets[i] ?? 0) + currentTime,
          osdState.overlay,
          hardware,
          runFallbackDiskLabels[i] ?? null,
        ),
      ),
    [runs, samplesList, offsets, currentTime, osdState.overlay, hardware, runFallbackDiskLabels],
  );

  // KPI Table Specs
  const kpiSpecs: {
    label: string;
    higherIsBetter: boolean;
    val: (r: BenchmarkRecord) => number | null | undefined;
    fmt: (r: BenchmarkRecord) => string;
  }[] = [
    { label: "Avg FPS", higherIsBetter: true, val: (r) => r.fpsAvg, fmt: (r) => fmt1(r.fpsAvg) },
    { label: "1% Low FPS", higherIsBetter: true, val: (r) => r.fpsLow1, fmt: (r) => fmt1(r.fpsLow1) },
    { label: "0.1% Low FPS", higherIsBetter: true, val: (r) => r.fpsLow01, fmt: (r) => fmt1(r.fpsLow01) },
    {
      label: "Avg Frametime",
      higherIsBetter: false,
      val: (r) => r.frametimeAvgMs,
      fmt: (r) => (r.frametimeAvgMs != null ? `${fmt1(r.frametimeAvgMs)} ms` : "--"),
    },
    {
      label: "Min / Max FPS",
      higherIsBetter: true,
      val: (r) => r.fpsMin,
      fmt: (r) => `${fmt0(r.fpsMin)} / ${fmt0(r.fpsMax)}`,
    },
    { label: "GPU Temp Max", higherIsBetter: false, val: (r) => r.gpuTempMax, fmt: (r) => fmt0(r.gpuTempMax, "°C") },
    {
      label: "GPU Power Avg",
      higherIsBetter: false,
      val: (r) => r.gpuPowerAvg,
      fmt: (r) => (r.gpuPowerAvg != null ? `${fmt1(r.gpuPowerAvg)} W` : "--"),
    },
    { label: "CPU Temp Max", higherIsBetter: false, val: (r) => r.cpuTempMax, fmt: (r) => fmt0(r.cpuTempMax, "°C") },
    { label: "VRAM Peak", higherIsBetter: false, val: (r) => r.vramMaxMb, fmt: (r) => fmt0(r.vramMaxMb, " MB") },
    { label: "Game RAM Peak", higherIsBetter: false, val: (r) => r.gameRamMaxMb, fmt: (r) => fmt0(r.gameRamMaxMb, " MB") },
  ];

  const renderDraggableOsd = (idx: number) => {
    if (!osdState.enabled) return null;
    const lines = osdLinesList[idx] ?? [];
    if (lines.length === 0 && !osdState.showRunBadge) return null;

    const ov = osdState.overlay;
    const isVertical = ov.layout === "vertical";
    const scaleMult =
      videoLayout === "grid" ? 0.72 : runs.length >= 3 && videoLayout === "side-by-side" ? 0.86 : 1;
    const previewFontPx = Math.max(8, Math.round(((ov.fontSize * stageHeight) / 720) * scaleMult));
    const accentHex = RUN_ACCENT_COLORS[idx] ?? "#10b981";
    const badge = RUN_BADGES[idx] ?? `${idx + 1}`;
    const title = labels[idx] || badge;
    const pos = hudPositions[idx] ?? { xPct: 3, yPct: 4 };

    const maxLabelChars = Math.max(
      6,
      ...lines.map((l) => (l.kind === "metric" ? l.label.length : 0)),
    );
    const labelColCh = Math.min(20, maxLabelChars + 1);
    const rtssOutline =
      "-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 0 4px rgba(0,0,0,0.95)";

    return (
      <div
        onPointerDown={(e) => handleOsdPointerDown(idx, e)}
        title={t("compare.dragOsdHint")}
        style={{
          left: `${pos.xPct}%`,
          top: `${pos.yPct}%`,
          opacity: ov.opacity / 100,
          fontFamily: `"${ov.fontFamily}", Consolas, monospace`,
          fontSize: `${previewFontPx}px`,
          lineHeight: 1.38,
          textShadow: ov.showBackground ? "none" : rtssOutline,
        }}
        className={`group absolute z-20 max-w-[94%] cursor-grab select-none rounded-lg px-2 py-1 transition-shadow active:cursor-grabbing ${
          ov.showBackground
            ? "border border-white/15 bg-black/75 backdrop-blur-xs hover:border-white/35"
            : "hover:ring-1 hover:ring-white/35"
        }`}
      >
        {osdState.showRunBadge && (
          <div className="mb-0.5 flex items-center gap-1.5 font-bold">
            <span
              className="inline-block h-3 w-1 shrink-0 rounded-full shadow-[0_0_2px_#000]"
              style={{ backgroundColor: accentHex }}
            />
            {osdState.showAbPrefix && <span style={{ color: accentHex }}>{badge}</span>}
            <span className="truncate text-slate-100">{title}</span>
            <Move className="ml-auto h-2.5 w-2.5 shrink-0 text-white/50 opacity-0 transition-opacity group-hover:opacity-100" />
          </div>
        )}
        <div className="space-y-0.5">
          {lines.map((ln, lIdx) => {
            if (ln.kind === "graph") {
              const maxFt = Math.max(33.3, ...ln.points);
              const spark = ln.points
                .map((ft, i) => {
                  const x = (i / Math.max(1, ln.points.length - 1)) * 180;
                  const y = 24 - Math.min(1, ft / maxFt) * 20 - 2;
                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(" ");
              return (
                <div
                  key={`graph-${lIdx}`}
                  className="mt-1 rounded border border-white/10 bg-slate-950/60 p-0.5"
                >
                  <svg viewBox="0 0 180 24" className="h-4 w-full overflow-visible">
                    <polyline fill="none" stroke={accentHex} strokeWidth="1.8" points={spark} />
                  </svg>
                </div>
              );
            }
            return (
              <div key={`${ln.label}-${lIdx}`} className="flex items-baseline whitespace-nowrap">
                <span
                  style={{ color: ln.labelColor, width: `${labelColCh}ch` }}
                  className="shrink-0 truncate font-bold"
                >
                  {ln.label}
                </span>
                {isVertical && (
                  <span
                    className={`mr-1.5 shrink-0 text-slate-400 ${ln.label.length === 0 ? "opacity-0" : ""}`}
                    aria-hidden={ln.label.length === 0}
                  >
                    :
                  </span>
                )}
                {ln.isCoreGrid ? (
                  <span
                    className="grid items-baseline"
                    style={{
                      gridTemplateColumns: `repeat(${ln.coreCols ?? 2}, minmax(10.5ch, max-content))`,
                      columnGap: "0.7em",
                    }}
                  >
                    {ln.tokens.map((tok, i) => (
                      <span
                        key={`${ln.label}-${lIdx}-${i}`}
                        style={{ color: tok.color }}
                        className={tok.bold ? "font-bold" : "font-medium"}
                      >
                        {tok.text}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="flex flex-wrap items-baseline gap-x-1.5">
                    {ln.tokens.map((tok, i) => (
                      <span
                        key={`${ln.label}-${lIdx}-${i}`}
                        style={{ color: tok.color }}
                        className={tok.bold ? "font-bold" : "font-medium"}
                      >
                        {tok.text}
                      </span>
                    ))}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderBottomBannerOverlay = () => {
    if (!banner.enabled || (!banner.title.trim() && !banner.subtitle.trim())) return null;
    const scale = stageHeight / 720;
    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-30 flex justify-center px-4">
        <div
          className="relative max-w-[85%] bg-black/85 px-6 py-1.5 text-center shadow-xl"
          style={{
            borderLeft: `${Math.max(3, Math.round(5 * scale))}px solid #ef4444`,
            borderRight: `${Math.max(3, Math.round(5 * scale))}px solid #ef4444`,
          }}
        >
          {banner.title.trim() && (
            <div
              className="truncate font-bold tracking-tight text-white"
              style={{ fontSize: `${Math.max(12, Math.round(22 * scale))}px`, lineHeight: 1.15 }}
            >
              {banner.title}
            </div>
          )}
          {banner.subtitle.trim() && (
            <div
              className="truncate font-medium text-slate-200"
              style={{ fontSize: `${Math.max(9, Math.round(13 * scale))}px`, lineHeight: 1.25 }}
            >
              {banner.subtitle}
            </div>
          )}
        </div>
      </div>
    );
  };

  const chartTabs: { id: CompareChartMode; label: string }[] = [
    { id: "fps", label: t("detail.chartFps") },
    { id: "frametime", label: t("benchmarks.chartFrametime") },
    { id: "temp", label: t("detail.chartTemp") },
    { id: "power", label: t("detail.chartPower") },
  ];

  const safeFramingIdx = Math.min(activeFramingIdx, Math.max(0, runs.length - 1));
  const activeFraming = framings[linkFraming ? 0 : safeFramingIdx] ?? DEFAULT_FRAMING;
  const updateZoom = (zoom: number) => {
    const clamped = Math.max(1, Math.min(3, zoom));
    setFramings((prev) =>
      prev.map((f, i) => (linkFraming || i === safeFramingIdx ? { ...f, zoom: clamped } : f)),
    );
  };

  const ov = osdState.overlay;

  const editableRowOrder = useMemo<OverlayRowKey[]>(
    () => getActiveOverlayRowOrder(ov).filter((k) => k !== "playtime"),
    [ov],
  );

  // Pointer-Event drag to reorder OSD group rows (`rowOrder`)
  const handleOsdRowDragStart = (
    rowKey: OverlayRowKey,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const order = [...editableRowOrder];
    const fromIdx = order.indexOf(rowKey);
    if (fromIdx === -1 || order.length < 2) return;

    const rects: { top: number; height: number; midY: number }[] = [];
    for (const k of order) {
      const el = osdRowRefs.current[k];
      if (!el) return;
      const r = el.getBoundingClientRect();
      rects.push({ top: r.top, height: r.height, midY: r.top + r.height / 2 });
    }

    const startY = e.clientY;
    const draggedRect = rects[fromIdx];
    const minDy = rects[0].top - draggedRect.top;
    const maxDy =
      rects[rects.length - 1].top +
      rects[rects.length - 1].height -
      (draggedRect.top + draggedRect.height);
    const shiftH = draggedRect.height + 4;
    let toIdx = fromIdx;

    const handleEl = e.currentTarget;
    handleEl.setPointerCapture(e.pointerId);
    setDraggingRowKey(rowKey);

    for (let i = 0; i < order.length; i += 1) {
      const el = osdRowRefs.current[order[i]];
      if (!el) continue;
      el.style.willChange = "transform";
      el.style.transition = i === fromIdx ? "none" : "transform 140ms cubic-bezier(0.2, 0, 0, 1)";
      el.style.transform = "translate3d(0, 0, 0)";
    }

    const onMove = (ev: PointerEvent) => {
      const dy = Math.max(minDy, Math.min(maxDy, ev.clientY - startY));
      const draggedEl = osdRowRefs.current[rowKey];
      if (draggedEl) draggedEl.style.transform = `translate3d(0, ${dy}px, 0)`;

      const dragMidY = draggedRect.midY + dy;
      let nextTo = fromIdx;
      if (dy > 0) {
        for (let i = fromIdx + 1; i < rects.length; i += 1) {
          if (dragMidY > rects[i].midY) nextTo = i;
          else break;
        }
      } else if (dy < 0) {
        for (let i = fromIdx - 1; i >= 0; i -= 1) {
          if (dragMidY < rects[i].midY) nextTo = i;
          else break;
        }
      }
      if (nextTo !== toIdx) {
        toIdx = nextTo;
        for (let i = 0; i < order.length; i += 1) {
          if (i === fromIdx) continue;
          const el = osdRowRefs.current[order[i]];
          if (!el) continue;
          let shiftY = 0;
          if (toIdx > fromIdx && i > fromIdx && i <= toIdx) shiftY = -shiftH;
          else if (toIdx < fromIdx && i >= toIdx && i < fromIdx) shiftY = shiftH;
          el.style.transform = `translate3d(0, ${shiftY}px, 0)`;
        }
      }
    };

    const onUp = () => {
      try {
        handleEl.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      for (const k of order) {
        const el = osdRowRefs.current[k];
        if (!el) continue;
        el.style.transform = "";
        el.style.transition = "";
        el.style.willChange = "";
      }
      setDraggingRowKey(null);
      if (toIdx !== fromIdx) {
        const nextOrder = [...order];
        const [moved] = nextOrder.splice(fromIdx, 1);
        nextOrder.splice(toIdx, 0, moved);
        if (getActiveOverlayRowOrder(ov).includes("playtime")) nextOrder.push("playtime");
        if (ov.layout === "vertical") {
          updateOverlay({ verticalRowOrder: nextOrder });
        } else {
          updateOverlay({ rowOrder: nextOrder });
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Pointer-Event drag to reorder metric chips inside a row
  const handleOsdChipPointerDown = (
    group: keyof OverlayMetricOrders,
    chipKey: string,
    fromSubRowIdx: number | null,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const isVert = fromSubRowIdx !== null;
    const chipId = `${isVert ? "v" : "h"}:${group}:${chipKey}`;
    const targetEl = e.currentTarget;
    let activated = false;

    const hOrder: string[] = isVert
      ? []
      : (ov.metricOrders[group] as string[]).filter((k) => !(group === "cpu" && k === "cores"));
    const hFromIdx = hOrder.indexOf(chipKey);
    let hToIdx = hFromIdx;
    let hRects: { left: number; width: number; midX: number }[] = [];
    let hMinDx = 0;
    let hMaxDx = 0;
    let hShiftW = 0;

    const vRows: string[][] = isVert
      ? (ov.verticalGroups[group] as string[][])
          .map((r) => [...r])
          .filter((r) => r.length > 0)
      : [];
    let vRowRects: { idx: number; top: number; bottom: number }[] = [];
    let vChipMidXByRow: Record<number, { key: string; midX: number }[]> = {};
    let vTarget: CompareVDropSpec = {
      kind: "into",
      rowIdx: fromSubRowIdx ?? 0,
    };

    if (!isVert && (hFromIdx === -1 || hOrder.length < 2)) return;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!activated) {
        if (Math.hypot(dx, dy) < 5) return;
        activated = true;
        targetEl.setPointerCapture(e.pointerId);
        setDraggingChipId(chipId);

        if (!isVert) {
          hRects = [];
          for (const k of hOrder) {
            const el = osdChipRefs.current[`h:${group}:${k}`];
            if (!el) return;
            const r = el.getBoundingClientRect();
            hRects.push({ left: r.left, width: r.width, midX: r.left + r.width / 2 });
          }
          const dr = hRects[hFromIdx];
          hMinDx = hRects[0].left - dr.left;
          hMaxDx =
            hRects[hRects.length - 1].left +
            hRects[hRects.length - 1].width -
            (dr.left + dr.width);
          hShiftW = dr.width + 6;
          for (let i = 0; i < hOrder.length; i += 1) {
            const el = osdChipRefs.current[`h:${group}:${hOrder[i]}`];
            if (!el) continue;
            el.style.willChange = "transform";
            el.style.transition =
              i === hFromIdx ? "none" : "transform 140ms cubic-bezier(0.2, 0, 0, 1)";
            el.style.transform = "translate3d(0, 0, 0)";
          }
        } else {
          // Cache all sub-row & chip rects once on drag start (0 layout reads during pointermove)
          vRowRects = vRows
            .map((_, idx) => {
              const rel = osdSubRowRefs.current[`${group}:${idx}`];
              if (!rel) return null;
              const r = rel.getBoundingClientRect();
              return { idx, top: r.top, bottom: r.bottom };
            })
            .filter((x): x is { idx: number; top: number; bottom: number } => x !== null);
          vChipMidXByRow = {};
          vRows.forEach((rowKeys, rIdx) => {
            vChipMidXByRow[rIdx] = rowKeys
              .map((k) => {
                const cel = osdChipRefs.current[`v:${group}:${k}`];
                if (!cel) return null;
                const r = cel.getBoundingClientRect();
                return { key: k, midX: r.left + r.width / 2 };
              })
              .filter((x): x is { key: string; midX: number } => x !== null);
          });
          const el = osdChipRefs.current[chipId];
          if (el) {
            el.style.willChange = "transform";
            el.style.transition = "none";
          }
          setDraggingVertGroup(group);
          setOsdVDropTarget({ group, spec: { kind: "into", rowIdx: fromSubRowIdx! } });
        }
      }

      if (!isVert) {
        const clampedDx = Math.max(hMinDx, Math.min(hMaxDx, dx));
        const dragEl = osdChipRefs.current[chipId];
        if (dragEl) dragEl.style.transform = `translate3d(${clampedDx}px, 0, 0)`;

        const midX = hRects[hFromIdx].midX + clampedDx;
        let nextTo = hFromIdx;
        if (clampedDx > 0) {
          for (let i = hFromIdx + 1; i < hRects.length; i += 1) {
            if (midX > hRects[i].midX) nextTo = i;
            else break;
          }
        } else if (clampedDx < 0) {
          for (let i = hFromIdx - 1; i >= 0; i -= 1) {
            if (midX < hRects[i].midX) nextTo = i;
            else break;
          }
        }
        if (nextTo !== hToIdx) {
          hToIdx = nextTo;
          for (let i = 0; i < hOrder.length; i += 1) {
            if (i === hFromIdx) continue;
            const el = osdChipRefs.current[`h:${group}:${hOrder[i]}`];
            if (!el) continue;
            let shiftX = 0;
            if (hToIdx > hFromIdx && i > hFromIdx && i <= hToIdx) shiftX = -hShiftW;
            else if (hToIdx < hFromIdx && i >= hToIdx && i < hFromIdx) shiftX = hShiftW;
            el.style.transform = `translate3d(${shiftX}px, 0, 0)`;
          }
        }
      } else {
        const dragEl = osdChipRefs.current[chipId];
        if (dragEl) dragEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;

        // 3-zone hit-test per sub-row matching Settings Visible Metrics (top/bottom 26% = new row, middle = merge)
        let nextTarget: CompareVDropSpec = { kind: "into", rowIdx: fromSubRowIdx! };
        if (vRowRects.length > 0) {
          const first = vRowRects[0];
          const last = vRowRects[vRowRects.length - 1];
          if (ev.clientY <= first.top + (first.bottom - first.top) * 0.26) {
            nextTarget = { kind: "between", insertRowIdx: 0 };
          } else if (ev.clientY >= last.bottom - (last.bottom - last.top) * 0.26) {
            nextTarget = { kind: "between", insertRowIdx: vRowRects.length };
          } else {
            for (const rr of vRowRects) {
              const h = Math.max(1, rr.bottom - rr.top);
              const edge = h * 0.26;
              if (ev.clientY < rr.top) {
                nextTarget = { kind: "between", insertRowIdx: rr.idx };
                break;
              }
              if (ev.clientY <= rr.bottom) {
                const isSoloDragged = group === "cpu" && chipKey === "cores";
                const targetIsSoloRow =
                  group === "cpu" && (vRows[rr.idx]?.includes("cores") ?? false);
                const targetRowFull =
                  rr.idx !== fromSubRowIdx &&
                  (vRows[rr.idx]?.length ?? 0) >= MAX_VERTICAL_ROW_ITEMS;
                if (isSoloDragged || targetIsSoloRow || targetRowFull) {
                  nextTarget =
                    ev.clientY < rr.top + h / 2
                      ? { kind: "between", insertRowIdx: rr.idx }
                      : { kind: "between", insertRowIdx: rr.idx + 1 };
                } else if (ev.clientY <= rr.top + edge) {
                  nextTarget = { kind: "between", insertRowIdx: rr.idx };
                } else if (ev.clientY >= rr.bottom - edge) {
                  nextTarget = { kind: "between", insertRowIdx: rr.idx + 1 };
                } else {
                  nextTarget = { kind: "into", rowIdx: rr.idx };
                }
                break;
              }
            }
          }
        }
        const sameTarget =
          vTarget.kind === nextTarget.kind &&
          (vTarget.kind === "into" && nextTarget.kind === "into"
            ? vTarget.rowIdx === nextTarget.rowIdx
            : vTarget.kind === "between" && nextTarget.kind === "between"
              ? vTarget.insertRowIdx === nextTarget.insertRowIdx
              : false);
        if (!sameTarget) {
          vTarget = nextTarget;
          setOsdVDropTarget({ group, spec: nextTarget });
        }
      }
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!activated) return;

      suppressChipClickRef.current = true;
      queueMicrotask(() => {
        suppressChipClickRef.current = false;
      });
      try {
        targetEl.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (!isVert) {
        for (const k of hOrder) {
          const el = osdChipRefs.current[`h:${group}:${k}`];
          if (!el) continue;
          el.style.transform = "";
          el.style.transition = "";
          el.style.willChange = "";
        }
        setDraggingChipId(null);
        if (hToIdx !== hFromIdx) {
          const next = [...hOrder];
          const [moved] = next.splice(hFromIdx, 1);
          next.splice(hToIdx, 0, moved);
          if (group === "cpu" && ov.metricOrders.cpu.includes("cores")) next.push("cores");
          updateOverlay({
            metricOrders: { ...ov.metricOrders, [group]: next } as OverlayMetricOrders,
          });
        }
      } else {
        const dragEl = osdChipRefs.current[chipId];
        if (dragEl) {
          dragEl.style.transform = "";
          dragEl.style.transition = "";
          dragEl.style.willChange = "";
        }
        setDraggingChipId(null);
        setDraggingVertGroup(null);
        setOsdVDropTarget(null);
        const nextRows = vRows.map((r) => [...r]);
        const srcRow = nextRows[fromSubRowIdx!];
        const srcPos = srcRow?.indexOf(chipKey) ?? -1;
        if (srcPos !== -1) {
          if (vTarget.kind === "between") {
            srcRow.splice(srcPos, 1);
            nextRows.splice(vTarget.insertRowIdx, 0, [chipKey]);
          } else {
            const targetRowIdx = vTarget.rowIdx;
            const peers = (vChipMidXByRow[targetRowIdx] ?? []).filter((p) => p.key !== chipKey);
            let insertAt = peers.length;
            for (let i = 0; i < peers.length; i += 1) {
              if (ev.clientX < peers[i].midX) {
                insertAt = i;
                break;
              }
            }
            srcRow.splice(srcPos, 1);
            nextRows[targetRowIdx].splice(insertAt, 0, chipKey);
          }
          const compacted = nextRows.filter((r) => r.length > 0);
          if (JSON.stringify(compacted) !== JSON.stringify(vRows)) {
            updateOverlay({
              verticalGroups: {
                ...ov.verticalGroups,
                [group]: compacted,
              } as OverlayVerticalGroups,
            });
          }
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  type ChipSpec = {
    key: string;
    label: string;
    checked: boolean;
    hasData: boolean;
    onChange: (v: boolean) => void;
  };

  const getGroupConfig = (
    rowKey: OverlayRowKey,
  ): {
    title: string;
    colorClass: string;
    enabled: boolean;
    onToggleGroup: (v: boolean) => void;
    groupKey: keyof OverlayMetricOrders | null;
    chips: Record<string, ChipSpec>;
  } | null => {
    switch (rowKey) {
      case "cpu":
        return {
          title: "CPU",
          colorClass: "text-sky-400",
          enabled: ov.showCpu,
          onToggleGroup: (v) => updateOverlay({ showCpu: v }),
          groupKey: "cpu",
          chips: {
            usage: { key: "usage", label: "Usage %", checked: ov.showCpuUsage, hasData: avail.cpuUsage, onChange: (v) => updateOverlay({ showCpuUsage: v }) },
            temp: { key: "temp", label: "Temp °C", checked: ov.showCpuTemp, hasData: avail.cpuTemp, onChange: (v) => updateOverlay({ showCpuTemp: v }) },
            clock: { key: "clock", label: "Clock MHz", checked: ov.showCpuClock, hasData: avail.cpuClock, onChange: (v) => updateOverlay({ showCpuClock: v }) },
            power: { key: "power", label: "Power W", checked: ov.showCpuPower, hasData: avail.cpuPower, onChange: (v) => updateOverlay({ showCpuPower: v }) },
            cores: { key: "cores", label: "Cores / Threads", checked: ov.showCpuCores, hasData: avail.cpuCores, onChange: (v) => updateOverlay({ showCpuCores: v }) },
          },
        };
      case "gpu":
        return {
          title: "GPU",
          colorClass: "text-amber-400",
          enabled: ov.showGpu,
          onToggleGroup: (v) => updateOverlay({ showGpu: v }),
          groupKey: "gpu",
          chips: {
            usage: { key: "usage", label: "Usage %", checked: ov.showGpuUsage, hasData: avail.gpuUsage, onChange: (v) => updateOverlay({ showGpuUsage: v }) },
            temp: { key: "temp", label: "Temp °C", checked: ov.showGpuTemp, hasData: avail.gpuTemp, onChange: (v) => updateOverlay({ showGpuTemp: v }) },
            vram: { key: "vram", label: "VRAM", checked: ov.showGpuVram, hasData: avail.gpuVram, onChange: (v) => updateOverlay({ showGpuVram: v }) },
            clock: { key: "clock", label: "Clock MHz", checked: ov.showGpuClock, hasData: avail.gpuClock, onChange: (v) => updateOverlay({ showGpuClock: v }) },
            power: { key: "power", label: "Power W", checked: ov.showGpuPower, hasData: avail.gpuPower, onChange: (v) => updateOverlay({ showGpuPower: v }) },
          },
        };
      case "ram":
        return {
          title: "RAM",
          colorClass: "text-violet-400",
          enabled: ov.showRam,
          onToggleGroup: (v) => updateOverlay({ showRam: v }),
          groupKey: "ram",
          chips: {
            game: { key: "game", label: "Game RAM", checked: ov.showRamGame, hasData: avail.ramGame, onChange: (v) => updateOverlay({ showRamGame: v }) },
            system: { key: "system", label: "System RAM", checked: ov.showRamSystem, hasData: avail.ramSystem, onChange: (v) => updateOverlay({ showRamSystem: v }) },
          },
        };
      case "disk":
        return {
          title: "DISK",
          colorClass: "text-teal-400",
          enabled: ov.showDisk,
          onToggleGroup: (v) => updateOverlay({ showDisk: v }),
          groupKey: "disk",
          chips: {
            speed: { key: "speed", label: "Read / Write", checked: ov.showDiskSpeed, hasData: avail.diskSpeed, onChange: (v) => updateOverlay({ showDiskSpeed: v }) },
            temp: { key: "temp", label: "Temp °C", checked: ov.showDiskTemp, hasData: avail.diskTemp, onChange: (v) => updateOverlay({ showDiskTemp: v }) },
            active: { key: "active", label: "Active %", checked: ov.showDiskActive, hasData: avail.diskActive, onChange: (v) => updateOverlay({ showDiskActive: v }) },
            response: { key: "response", label: "Response ms", checked: ov.showDiskResponse, hasData: avail.diskResponse, onChange: (v) => updateOverlay({ showDiskResponse: v }) },
          },
        };
      case "network":
        return {
          title: "Network",
          colorClass: "text-blue-400",
          enabled: ov.showNetwork,
          onToggleGroup: (v) => updateOverlay({ showNetwork: v }),
          groupKey: "network",
          chips: {
            down: { key: "down", label: "Download", checked: ov.showNetDown, hasData: avail.netDown, onChange: (v) => updateOverlay({ showNetDown: v }) },
            up: { key: "up", label: "Upload", checked: ov.showNetUp, hasData: avail.netUp, onChange: (v) => updateOverlay({ showNetUp: v }) },
          },
        };
      case "fps":
        return {
          title: "FPS",
          colorClass: "text-emerald-400",
          enabled: ov.showFps,
          onToggleGroup: (v) => updateOverlay({ showFps: v }),
          groupKey: "fps",
          chips: {
            fps: { key: "fps", label: "FPS", checked: true, hasData: avail.fps, onChange: () => {} },
            avg: { key: "avg", label: "Avg FPS", checked: ov.showFpsAvg, hasData: avail.fpsAvg, onChange: (v) => updateOverlay({ showFpsAvg: v }) },
            low1: { key: "low1", label: "1% Low", checked: ov.showFpsLow1, hasData: avail.fpsLow1, onChange: (v) => updateOverlay({ showFpsLow1: v }) },
            low01: { key: "low01", label: "0.1% Low", checked: ov.showFpsLow01, hasData: avail.fpsLow01, onChange: (v) => updateOverlay({ showFpsLow01: v }) },
            frametime: { key: "frametime", label: "Frametime ms", checked: ov.showFpsFrametime, hasData: avail.fpsFrametime, onChange: (v) => updateOverlay({ showFpsFrametime: v }) },
            latency: { key: "latency", label: "Latency ms", checked: ov.showFpsLatency, hasData: avail.fpsLatency, onChange: (v) => updateOverlay({ showFpsLatency: v }) },
            framegen: { key: "framegen", label: "FrameGen", checked: ov.showFpsFramegen, hasData: avail.fpsFramegen, onChange: (v) => updateOverlay({ showFpsFramegen: v }) },
          },
        };
      case "bottleneck":
        return {
          title: "Bottleneck",
          colorClass: "text-orange-400",
          enabled: ov.showBottleneck,
          onToggleGroup: (v) => updateOverlay({ showBottleneck: v }),
          groupKey: "bottleneck",
          chips: {
            busy: { key: "busy", label: "GPU Busy ms", checked: ov.showBottleneckBusy, hasData: avail.bottleneckBusy, onChange: (v) => updateOverlay({ showBottleneckBusy: v }) },
            frametime: { key: "frametime", label: "Frametime ms", checked: ov.showBottleneckFrametime, hasData: avail.bottleneckFrametime, onChange: (v) => updateOverlay({ showBottleneckFrametime: v }) },
          },
        };
      case "lsfg":
        return {
          title: "LSFG",
          colorClass: "text-pink-400",
          enabled: ov.showLsfg,
          onToggleGroup: (v) => updateOverlay({ showLsfg: v }),
          groupKey: "lsfg",
          chips: {
            fps: { key: "fps", label: "Base→Out FPS", checked: ov.showLsfgFps, hasData: avail.lsfgFps, onChange: (v) => updateOverlay({ showLsfgFps: v }) },
            res: { key: "res", label: "Resolution", checked: ov.showLsfgRes, hasData: avail.lsfgRes, onChange: (v) => updateOverlay({ showLsfgRes: v }) },
          },
        };
      case "graph":
        return {
          title: "Graph",
          colorClass: "text-emerald-300",
          enabled: ov.showFrametimeGraph,
          onToggleGroup: (v) => updateOverlay({ showFrametimeGraph: v }),
          groupKey: null,
          chips: {},
        };
      default:
        return null;
    }
  };

  const renderDraggableChip = (
    group: keyof OverlayMetricOrders,
    spec: ChipSpec,
    groupEnabled: boolean,
    subRowIdx: number | null,
  ) => {
    const chipId = `${subRowIdx !== null ? "v" : "h"}:${group}:${spec.key}`;
    const isDragging = draggingChipId === chipId;
    const isFixedFps = group === "fps" && spec.key === "fps";
    return (
      <div
        key={chipId}
        ref={(el) => {
          osdChipRefs.current[chipId] = el;
        }}
        onPointerDown={(e) => handleOsdChipPointerDown(group, spec.key, subRowIdx, e)}
        title={
          spec.hasData
            ? subRowIdx !== null
              ? t("overlay.dragChipVerticalHint")
              : t("overlay.dragChipHint")
            : t("compare.noDataInRecording")
        }
        className={`inline-flex touch-none cursor-grab select-none items-center gap-1 rounded border px-2 py-0.5 text-[11px] active:cursor-grabbing ${
          isDragging
            ? "relative z-30 border-emerald-400/85 bg-[var(--accent-soft)] ring-1 ring-emerald-400/85 shadow-lg"
            : spec.hasData && groupEnabled && spec.checked
              ? "border-[var(--accent-border)] bg-[var(--accent-soft)]/50 text-[var(--ink-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)]"
        } ${!spec.hasData || !groupEnabled ? "opacity-40" : ""}`}
      >
        <input
          type="checkbox"
          disabled={!groupEnabled || !spec.hasData || isFixedFps}
          checked={spec.hasData && spec.checked}
          onClick={(e) => {
            if (suppressChipClickRef.current) e.preventDefault();
          }}
          onChange={(e) => spec.onChange(e.target.checked)}
          className="h-3 w-3 accent-[var(--accent)]"
        />
        <span>{spec.label}</span>
      </div>
    );
  };

  const stageGridClass =
    videoLayout === "grid" && runs.length === 4
      ? "grid-cols-2 grid-rows-2"
      : runs.length === 4
        ? "grid-cols-4"
        : runs.length === 3
          ? "grid-cols-3"
          : "grid-cols-2";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs sm:p-4"
      onClick={() => {
        if (!exportingVideo) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("compare.title")}
        className="igt-panel max-h-[94vh] w-full max-w-6xl overflow-y-auto p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-[var(--ink-primary)]">
              {t("compare.title")} ({runs.length})
            </h2>
            <p className="text-xs text-[var(--ink-secondary)]">{t("compare.subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {runs.length === 2 && (
              <button
                type="button"
                disabled={exportingVideo}
                onClick={() => handleSwapRuns(0, 1)}
                className="igt-btn-secondary"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                {t("compare.swap")}
              </button>
            )}
            <button
              type="button"
              disabled={exportingPng || exportingVideo}
              onClick={handleExportPng}
              className="igt-btn-secondary"
            >
              <ImageDown className="h-3.5 w-3.5" />
              {exportingPng ? "..." : t("compare.exportPng")}
            </button>

            {hasAnyVideo && (
              <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-0.5">
                <select
                  value={videoPreset}
                  disabled={exportingVideo}
                  onChange={(e) => setVideoPreset(e.target.value as ExportVideoPreset)}
                  className="cursor-pointer rounded bg-transparent px-1.5 py-1 font-mono text-[11px] font-semibold text-[var(--accent-ink)] outline-none"
                >
                  <option value="1080p60" className="bg-[var(--surface-panel)] text-[var(--ink-primary)]">
                    1080p 60fps
                  </option>
                  <option value="1080p30" className="bg-[var(--surface-panel)] text-[var(--ink-primary)]">
                    1080p 30fps
                  </option>
                  <option value="720p60" className="bg-[var(--surface-panel)] text-[var(--ink-primary)]">
                    720p 60fps
                  </option>
                </select>
                <button
                  type="button"
                  disabled={exportingVideo}
                  onClick={handleExportVideo}
                  className="igt-btn-primary !py-1"
                >
                  <Film className="h-3.5 w-3.5" />
                  {exportingVideo ? t("compare.exportingVideo") : t("compare.exportVideo")}
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={exportingVideo}
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] disabled:opacity-40"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Video Export Progress Banner */}
        {exportingVideo && exportProgress && (
          <div className="mt-3 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[var(--accent-ink)]">
                {t("compare.exportProgress", {
                  cur: fmtTime(exportProgress.cur),
                  total: fmtTime(exportProgress.total),
                  pct: Math.min(
                    100,
                    Math.round((exportProgress.cur / Math.max(1, exportProgress.total)) * 100),
                  ),
                })}
              </span>
              <button
                type="button"
                onClick={handleCancelExportVideo}
                className="rounded bg-red-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--signal-danger)] hover:bg-red-500/30"
              >
                {t("library.cancel")}
              </button>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-black/25">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-150"
                style={{
                  width: `${Math.min(100, (exportProgress.cur / Math.max(1, exportProgress.total)) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {statusMsg && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2 text-xs font-medium text-[var(--accent-ink)]">
            <span>{statusMsg}</span>
            {lastExportedVideoPath && (
              <button
                type="button"
                onClick={() => void revealExportedVideo(lastExportedVideoPath).catch(() => {})}
                className="igt-btn-secondary !py-1 !text-[11px]"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t("benchmarks.openFolder")}
              </button>
            )}
          </div>
        )}
        {errorMsg && (
          <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-[var(--signal-danger)]">
            {errorMsg}
          </div>
        )}

        {/* Editable Run Labels (2–4 runs) */}
        <div
          className={`mt-4 grid grid-cols-1 gap-2.5 ${
            runs.length === 4 ? "md:grid-cols-2 lg:grid-cols-4" : runs.length === 3 ? "md:grid-cols-3" : "md:grid-cols-2"
          }`}
        >
          {runs.map((run, idx) => {
            const color = RUN_ACCENT_COLORS[idx] ?? "#10b981";
            const badge = RUN_BADGES[idx] ?? `${idx + 1}`;
            const isBase =
              runs.length === 2 ? (deltaDir === "b_vs_a" ? idx === 0 : idx === 1) : idx === 0;
            return (
              <div
                key={run.id}
                className="igt-well flex items-center gap-2 px-2.5 py-2"
                style={{ borderLeft: `4px solid ${color}` }}
              >
                <span
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded font-mono text-xs font-bold"
                  style={{ backgroundColor: `${color}26`, color }}
                >
                  {badge}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="mb-0.5 flex items-center justify-between gap-1">
                    <span
                      className="font-mono text-[10px] font-semibold uppercase tracking-wider"
                      style={{ color }}
                    >
                      {isBase ? t("compare.roleBaseline") : t("compare.roleCompare")}
                    </span>
                    <div className="inline-flex items-center gap-0.5">
                      {runs.length > 2 && idx > 0 && (
                        <button
                          type="button"
                          disabled={exportingVideo}
                          onClick={() => handleSwapRuns(idx, idx - 1)}
                          title={t("compare.moveLeft")}
                          className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </button>
                      )}
                      {runs.length > 2 && idx < runs.length - 1 && (
                        <button
                          type="button"
                          disabled={exportingVideo}
                          onClick={() => handleSwapRuns(idx, idx + 1)}
                          title={t("compare.moveRight")}
                          className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                        >
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      )}
                      <Pencil className="h-2.5 w-2.5 text-[var(--ink-muted)]" />
                    </div>
                  </div>
                  <input
                    type="text"
                    value={labels[idx] ?? ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      setLabels((prev) => prev.map((v, i) => (i === idx ? val : v)));
                    }}
                    placeholder={idx === 0 ? t("compare.labelPlaceholderA") : t("compare.labelPlaceholderB")}
                    className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-[var(--ink-primary)] outline-none hover:border-[var(--border-subtle)] focus:border-[var(--accent-border)] focus:bg-[var(--surface-panel)]"
                  />
                  <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--ink-muted)]">
                    {run.gameName} · {run.durationS}s
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Bottom Title Banner Config (Game Title & Preset Settings) */}
        <div className="igt-well mt-3 flex flex-wrap items-center gap-2.5 px-3 py-2 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={banner.enabled}
              onChange={(e) => setBanner((p) => ({ ...p, enabled: e.target.checked }))}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <Type className="h-3.5 w-3.5 text-rose-400" />
            {t("compare.bottomBanner")}
          </label>
          <input
            type="text"
            disabled={!banner.enabled}
            value={banner.title}
            onChange={(e) => setBanner((p) => ({ ...p, title: e.target.value }))}
            placeholder={t("compare.bannerTitlePlaceholder")}
            className="min-w-[160px] flex-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-primary)] outline-none focus:border-[var(--accent-border)] disabled:opacity-40"
          />
          <input
            type="text"
            disabled={!banner.enabled}
            value={banner.subtitle}
            onChange={(e) => setBanner((p) => ({ ...p, subtitle: e.target.value }))}
            placeholder={t("compare.bannerSubtitlePlaceholder")}
            className="min-w-[180px] flex-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1 text-xs text-[var(--ink-primary)] outline-none focus:border-[var(--accent-border)] disabled:opacity-40"
          />
        </div>

        {/* Synchronized Video Stage */}
        {hasAnyVideo && (
          <div className="igt-well mt-4 overflow-hidden p-3">
            {/* Stage Toolbar */}
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="igt-label">{t("compare.videoStage")}</span>
                <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    disabled={exportingVideo}
                    onClick={() => setVideoLayout("side-by-side")}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium ${
                      videoLayout === "side-by-side"
                        ? "bg-[var(--surface-elevated)] text-[var(--ink-primary)]"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <Columns2 className="h-3 w-3" />
                    {t("compare.modeSideBySide")} ({runs.length})
                  </button>
                  {runs.length === 2 && (
                    <button
                      type="button"
                      disabled={exportingVideo}
                      onClick={() => setVideoLayout("wipe")}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium ${
                        videoLayout === "wipe"
                          ? "bg-[var(--surface-elevated)] text-[var(--ink-primary)]"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                      {t("compare.modeWipe")}
                    </button>
                  )}
                  {runs.length === 4 && (
                    <button
                      type="button"
                      disabled={exportingVideo}
                      onClick={() => setVideoLayout("grid")}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium ${
                        videoLayout === "grid"
                          ? "bg-[var(--surface-elevated)] text-[var(--ink-primary)]"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <LayoutGrid className="h-3 w-3" />
                      {t("compare.modeGrid")}
                    </button>
                  )}
                </div>
              </div>

              {/* OSD Controls */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2 py-1 font-medium text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={osdState.enabled}
                    onChange={(e) =>
                      setOsdState((p) => ({ ...p, enabled: e.target.checked }))
                    }
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  {t("compare.osdOverlay")}
                </label>

                <button
                  type="button"
                  onClick={() => setShowOsdCustomizer((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-semibold transition-colors ${
                    showOsdCustomizer
                      ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                      : "border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Sliders className="h-3 w-3" />
                  {t("compare.customizeOsd")}
                </button>
              </div>
            </div>

            {/* Video Framing Controls (Zoom & Pan) */}
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-1.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--ink-secondary)]">
                  <ZoomIn className="h-3.5 w-3.5" />
                  {t("compare.videoFraming")}
                </span>
                {!linkFraming && (
                  <div className="inline-flex rounded border border-[var(--border-subtle)] p-0.5 text-[10px]">
                    {runs.map((_, i) => {
                      const color = RUN_ACCENT_COLORS[i] ?? "#10b981";
                      const badge = RUN_BADGES[i] ?? `${i + 1}`;
                      return (
                        <button
                          key={badge}
                          type="button"
                          onClick={() => setActiveFramingIdx(i)}
                          style={
                            safeFramingIdx === i
                              ? { backgroundColor: `${color}26`, color }
                              : undefined
                          }
                          className={`rounded px-1.5 py-0.5 font-mono font-bold ${
                            safeFramingIdx === i ? "" : "text-[var(--ink-muted)]"
                          }`}
                        >
                          {badge}
                        </button>
                      );
                    })}
                  </div>
                )}
                <input
                  type="range"
                  min={1}
                  max={3}
                  step={0.05}
                  value={activeFraming.zoom}
                  onChange={(e) => updateZoom(Number(e.target.value))}
                  className="w-24 accent-[var(--accent)]"
                />
                <span className="w-9 font-mono text-[10px] text-[var(--ink-primary)]">
                  {activeFraming.zoom.toFixed(2)}×
                </span>

                <button
                  type="button"
                  onClick={() => setLinkFraming((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${
                    linkFraming
                      ? "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {linkFraming ? <Link2 className="h-3 w-3" /> : <Unlink2 className="h-3 w-3" />}
                  {t("compare.linkFraming")}
                </button>

                <button
                  type="button"
                  onClick={() => setFramings(runs.map(() => ({ ...DEFAULT_FRAMING })))}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t("compare.resetFraming")}
                </button>
              </div>
              <span className="text-[10px] text-[var(--ink-muted)]">
                {t("compare.dragStageHint")}
              </span>
            </div>

            {/* Video Stage Viewport */}
            {videoLayout === "wipe" && runs.length === 2 ? (
              <div
                ref={stageRef}
                onPointerDown={(e) => handleVideoPanPointerDown(safeFramingIdx, e)}
                className="relative aspect-video w-full cursor-move overflow-hidden rounded-lg bg-black select-none"
              >
                {videoUrls[1] && !videoErrs[1] ? (
                  <video
                    ref={(el) => {
                      videoRefs.current[1] = el;
                    }}
                    src={videoUrls[1]!}
                    crossOrigin="anonymous"
                    preload="metadata"
                    playsInline
                    muted={audioSource !== 1}
                    style={videoFramingStyle(framings[1] ?? DEFAULT_FRAMING)}
                    onLoadedMetadata={() => handleMetadataLoaded(1)}
                    onTimeUpdate={primaryVideoIdx === 1 ? handlePrimaryTimeUpdate : undefined}
                    onEnded={() => {
                      if (primaryVideoIdx === 1) setIsPlaying(false);
                    }}
                    onError={() =>
                      setVideoErrs((p) => p.map((v, i) => (i === 1 ? true : v)))
                    }
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                  />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-400">
                    {videoErrs[1] ? t("compare.videoLoadError") : t("compare.noVideoForRun")}
                  </div>
                )}

                <div
                  className="pointer-events-none absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 ${100 - wipePct}% 0 0)` }}
                >
                  {videoUrls[0] && !videoErrs[0] ? (
                    <video
                      ref={(el) => {
                        videoRefs.current[0] = el;
                      }}
                      src={videoUrls[0]!}
                      crossOrigin="anonymous"
                      preload="metadata"
                      playsInline
                      muted={audioSource !== 0}
                      style={videoFramingStyle(framings[0] ?? DEFAULT_FRAMING)}
                      onLoadedMetadata={() => handleMetadataLoaded(0)}
                      onTimeUpdate={primaryVideoIdx === 0 ? handlePrimaryTimeUpdate : undefined}
                      onEnded={() => {
                        if (primaryVideoIdx === 0) setIsPlaying(false);
                      }}
                      onError={() =>
                        setVideoErrs((p) => p.map((v, i) => (i === 0 ? true : v)))
                      }
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center bg-black/80 text-xs text-slate-400">
                      {videoErrs[0] ? t("compare.videoLoadError") : t("compare.noVideoForRun")}
                    </div>
                  )}
                </div>

                {/* Wipe Handle */}
                <div
                  onPointerDown={handleWipePointerDown}
                  className="absolute inset-y-0 z-10 w-6 -translate-x-1/2 cursor-ew-resize"
                  style={{ left: `${wipePct}%` }}
                >
                  <div className="mx-auto h-full w-0.5 bg-white/90 shadow-[0_0_8px_rgba(0,0,0,0.85)]" />
                  <div className="absolute top-1/2 left-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/80 bg-black/75 text-white shadow-lg">
                    <ArrowLeftRight className="h-3.5 w-3.5" />
                  </div>
                </div>

                {renderDraggableOsd(0)}
                {renderDraggableOsd(1)}
                {renderBottomBannerOverlay()}
              </div>
            ) : (
              <div
                ref={stageRef}
                className={`relative grid aspect-video w-full gap-0.5 overflow-hidden rounded-lg bg-white/25 ${stageGridClass}`}
              >
                {runs.map((run, idx) => (
                  <div
                    key={run.id}
                    ref={(el) => {
                      paneRefs.current[idx] = el;
                    }}
                    onPointerDown={(e) => handleVideoPanPointerDown(idx, e)}
                    className="relative h-full w-full cursor-move overflow-hidden bg-black"
                  >
                    {videoUrls[idx] && !videoErrs[idx] ? (
                      <video
                        ref={(el) => {
                          videoRefs.current[idx] = el;
                        }}
                        src={videoUrls[idx]!}
                        crossOrigin="anonymous"
                        preload="metadata"
                        playsInline
                        muted={audioSource !== idx}
                        style={videoFramingStyle(framings[idx] ?? DEFAULT_FRAMING)}
                        onLoadedMetadata={() => handleMetadataLoaded(idx)}
                        onTimeUpdate={primaryVideoIdx === idx ? handlePrimaryTimeUpdate : undefined}
                        onEnded={() => {
                          if (primaryVideoIdx === idx) setIsPlaying(false);
                        }}
                        onError={() =>
                          setVideoErrs((p) => p.map((v, i) => (i === idx ? true : v)))
                        }
                        className="pointer-events-none h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center p-4 text-center text-xs text-slate-400">
                        {videoErrs[idx] ? t("compare.videoLoadError") : t("compare.noVideoForRun")}
                      </div>
                    )}
                    {renderDraggableOsd(idx)}
                  </div>
                ))}
                {renderBottomBannerOverlay()}
              </div>
            )}

            {/* Full Visible Metrics OSD Customizer Drawer */}
            {showOsdCustomizer && (
              <div className="mt-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="inline-flex rounded-md border border-[var(--border-subtle)] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => updateOverlay({ layout: "horizontal" })}
                        className={`rounded px-2 py-0.5 font-medium ${
                          ov.layout === "horizontal"
                            ? "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                            : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        Horizontal
                      </button>
                      <button
                        type="button"
                        onClick={() => updateOverlay({ layout: "vertical" })}
                        className={`rounded px-2 py-0.5 font-medium ${
                          ov.layout === "vertical"
                            ? "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                            : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        Vertical
                      </button>
                    </div>

                    <select
                      value={ov.fontFamily || "Segoe UI"}
                      onChange={(e) => updateOverlay({ fontFamily: e.target.value })}
                      className="rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-2 py-1 text-[11px] text-[var(--ink-primary)] outline-none"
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

                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-secondary)]">
                      <span>Size</span>
                      <input
                        type="range"
                        min={10}
                        max={24}
                        value={Math.min(24, Math.max(10, ov.fontSize))}
                        onChange={(e) => updateOverlay({ fontSize: Number(e.target.value) })}
                        className="w-16 accent-[var(--accent)]"
                      />
                      <span className="w-8 font-mono text-[10px] text-[var(--ink-primary)]">
                        {ov.fontSize}px
                      </span>
                    </label>

                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-secondary)]">
                      <span>Opacity</span>
                      <input
                        type="range"
                        min={15}
                        max={100}
                        value={Math.min(100, Math.max(15, ov.opacity))}
                        onChange={(e) => updateOverlay({ opacity: Number(e.target.value) })}
                        className="w-16 accent-[var(--accent)]"
                      />
                      <span className="w-8 font-mono text-[10px] text-[var(--ink-primary)]">
                        {ov.opacity}%
                      </span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <label className="inline-flex cursor-pointer items-center gap-1">
                      <input
                        type="checkbox"
                        checked={ov.showBackground}
                        onChange={(e) => updateOverlay({ showBackground: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      <span>Dark BG</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1">
                      <input
                        type="checkbox"
                        checked={osdState.showRunBadge}
                        onChange={(e) =>
                          setOsdState((p) => ({ ...p, showRunBadge: e.target.checked }))
                        }
                        className="accent-[var(--accent)]"
                      />
                      <span>Run Label</span>
                    </label>
                    {osdState.showRunBadge && (
                      <label className="inline-flex cursor-pointer items-center gap-1">
                        <input
                          type="checkbox"
                          checked={osdState.showAbPrefix}
                          onChange={(e) =>
                            setOsdState((p) => ({ ...p, showAbPrefix: e.target.checked }))
                          }
                          className="accent-[var(--accent)]"
                        />
                        <span>A/B Prefix</span>
                      </label>
                    )}
                    {videoLayout !== "wipe" && (
                      <label className="inline-flex cursor-pointer items-center gap-1">
                        <input
                          type="checkbox"
                          checked={linkOsdPos}
                          onChange={(e) => setLinkOsdPos(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        <span>{t("compare.linkOsdPos")}</span>
                      </label>
                    )}
                    <button
                      type="button"
                      onClick={syncFromSettings}
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-2 py-0.5 text-[var(--ink-primary)] hover:border-[var(--accent-border)] hover:text-[var(--accent-ink)]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {t("compare.syncFromSettings")}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateOverlay({
                          rowOrder: [...DEFAULT_OVERLAY_ROW_ORDER],
                          verticalRowOrder: [...DEFAULT_OVERLAY_ROW_ORDER],
                          metricOrders: {
                            cpu: [...DEFAULT_OVERLAY_METRIC_ORDERS.cpu],
                            gpu: [...DEFAULT_OVERLAY_METRIC_ORDERS.gpu],
                            ram: [...DEFAULT_OVERLAY_METRIC_ORDERS.ram],
                            disk: [...DEFAULT_OVERLAY_METRIC_ORDERS.disk],
                            network: [...DEFAULT_OVERLAY_METRIC_ORDERS.network],
                            fps: [...DEFAULT_OVERLAY_METRIC_ORDERS.fps],
                            bottleneck: [...DEFAULT_OVERLAY_METRIC_ORDERS.bottleneck],
                            lsfg: [...DEFAULT_OVERLAY_METRIC_ORDERS.lsfg],
                          },
                          verticalGroups: {
                            cpu: DEFAULT_OVERLAY_VERTICAL_GROUPS.cpu.map((r) => [...r]),
                            gpu: DEFAULT_OVERLAY_VERTICAL_GROUPS.gpu.map((r) => [...r]),
                            ram: DEFAULT_OVERLAY_VERTICAL_GROUPS.ram.map((r) => [...r]),
                            disk: DEFAULT_OVERLAY_VERTICAL_GROUPS.disk.map((r) => [...r]),
                            network: DEFAULT_OVERLAY_VERTICAL_GROUPS.network.map((r) => [...r]),
                            fps: DEFAULT_OVERLAY_VERTICAL_GROUPS.fps.map((r) => [...r]),
                            bottleneck: DEFAULT_OVERLAY_VERTICAL_GROUPS.bottleneck.map((r) => [...r]),
                            lsfg: DEFAULT_OVERLAY_VERTICAL_GROUPS.lsfg.map((r) => [...r]),
                          },
                        })
                      }
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {t("overlay.resetOrder")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (videoLayout === "wipe" && runs.length === 2) {
                          savedWipePosRef.current = [
                            { xPct: 3, yPct: 4 },
                            { xPct: 60, yPct: 4 },
                          ];
                          setHudPositions([
                            { xPct: 3, yPct: 4 },
                            { xPct: 60, yPct: 4 },
                          ]);
                        } else {
                          savedHudPosRef.current = { xPct: 3, yPct: 4 };
                          setHudPositions(runs.map(() => ({ xPct: 3, yPct: 4 })));
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reset Pos
                    </button>
                  </div>
                </div>

                {/* Drag-Reorderable Visible Metrics Rows */}
                <div className="mt-2.5 space-y-1">
                  {editableRowOrder.map((rowKey) => {
                    const g = getGroupConfig(rowKey);
                    if (!g) return null;
                    const isRowDragging = draggingRowKey === rowKey;
                    const isVertical = ov.layout === "vertical";
                    return (
                      <div
                        key={rowKey}
                        ref={(el) => {
                          osdRowRefs.current[rowKey] = el;
                        }}
                        className={`flex flex-wrap items-start gap-2 rounded-md border px-2 py-1.5 ${
                          isRowDragging
                            ? "relative z-20 border-[var(--accent)] bg-[var(--surface-elevated)] shadow-lg"
                            : "border-[var(--border-subtle)] bg-[var(--surface-well)]"
                        }`}
                      >
                        <div className="flex w-28 shrink-0 items-center gap-1.5 pt-0.5">
                          <div
                            onPointerDown={(e) => handleOsdRowDragStart(rowKey, e)}
                            title={t("compare.dragRowHint")}
                            className="cursor-grab rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] active:cursor-grabbing"
                          >
                            <GripVertical className="h-3.5 w-3.5" />
                          </div>
                          <label
                            className={`flex cursor-pointer items-center gap-1.5 font-mono text-[11px] font-bold ${g.colorClass}`}
                          >
                            <input
                              type="checkbox"
                              checked={g.enabled}
                              onChange={(e) => g.onToggleGroup(e.target.checked)}
                              className="h-3.5 w-3.5 accent-[var(--accent)]"
                            />
                            {g.title}
                          </label>
                        </div>

                        <div className="min-w-0 flex-1">
                          {rowKey === "graph" ? (
                            <span className="inline-block pt-0.5 text-[11px] text-[var(--ink-muted)]">
                              Frametime graph
                            </span>
                          ) : g.groupKey ? (
                            isVertical ? (
                              (() => {
                                const grp = g.groupKey!;
                                const visibleSubs = ov.verticalGroups[grp]
                                  .map((sub) => sub.filter((k) => Boolean(g.chips[k])))
                                  .filter((sub) => sub.length > 0);
                                const subLblMap: Record<string, string> = {
                                  "cpu:usage": "CPU Usage",
                                  "cpu:temp": "CPU Temp",
                                  "cpu:clock": "CPU Clock",
                                  "cpu:power": "CPU Power",
                                  "cpu:cores": "CPU Cores",
                                  "gpu:usage": "GPU Usage",
                                  "gpu:temp": "GPU Temp",
                                  "gpu:vram": "VRAM",
                                  "gpu:clock": "GPU Clock",
                                  "gpu:power": "GPU Power",
                                  "ram:game": "Game RAM",
                                  "ram:system": "Sys RAM",
                                  "disk:speed": "Disk I/O",
                                  "disk:temp": "Disk Temp",
                                  "disk:active": "Disk Active",
                                  "disk:response": "Disk Lat",
                                  "network:down": "Download",
                                  "network:up": "Upload",
                                  "fps:fps": "FPS",
                                  "fps:framegen": "FrameGen",
                                  "fps:avg": "Avg FPS",
                                  "fps:low1": "1% Low",
                                  "fps:low01": "0.1% Low",
                                  "fps:frametime": "Frametime",
                                  "fps:latency": "Latency",
                                  "bottleneck:busy": "GPU Busy",
                                  "bottleneck:frametime": "Frametime",
                                  "lsfg:fps": "LSFG FPS",
                                  "lsfg:res": "LSFG Res",
                                };
                                return (
                                  <div className="flex flex-col gap-1">
                                    {visibleSubs.map((sub, subIdx) => {
                                      const isTargetInto =
                                        osdVDropTarget?.group === grp &&
                                        osdVDropTarget.spec.kind === "into" &&
                                        osdVDropTarget.spec.rowIdx === subIdx;
                                      const showInsertBefore =
                                        osdVDropTarget?.group === grp &&
                                        osdVDropTarget.spec.kind === "between" &&
                                        osdVDropTarget.spec.insertRowIdx === subIdx;
                                      const showInsertAfterLast =
                                        subIdx === visibleSubs.length - 1 &&
                                        osdVDropTarget?.group === grp &&
                                        osdVDropTarget.spec.kind === "between" &&
                                        osdVDropTarget.spec.insertRowIdx === visibleSubs.length;
                                      const subLbl =
                                        sub.length > 1 && grp === "ram"
                                          ? "RAM"
                                          : sub.length > 1 && grp === "network"
                                            ? "Network"
                                            : sub.length > 1 && grp === "bottleneck"
                                              ? "Bottleneck"
                                              : (subLblMap[`${grp}:${sub[0]}`] ?? g.title);
                                      return (
                                        <Fragment key={`${rowKey}-sub-${subIdx}`}>
                                          {showInsertBefore && (
                                            <div
                                              className="mx-1 h-0.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
                                              aria-hidden="true"
                                            />
                                          )}
                                          <div
                                            ref={(el) => {
                                              osdSubRowRefs.current[`${grp}:${subIdx}`] = el;
                                            }}
                                            className={`flex flex-wrap items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors ${
                                              isTargetInto
                                                ? "bg-[var(--accent-soft)]/55 ring-1 ring-emerald-400/75"
                                                : "bg-[var(--surface-panel)]/55"
                                            }`}
                                          >
                                            <span
                                              className="w-[84px] shrink-0 font-mono text-[10.5px] font-semibold tracking-tight text-[var(--ink-muted)] select-none"
                                              title={t("overlay.verticalSubRowHint")}
                                            >
                                              {subLbl} :
                                            </span>
                                            {sub.map((k) =>
                                              renderDraggableChip(grp, g.chips[k], g.enabled, subIdx),
                                            )}
                                            {sub.length >= MAX_VERTICAL_ROW_ITEMS && (
                                              <span
                                                title={t("overlay.verticalRowFullHint")}
                                                className="ml-auto shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-amber-400 select-none"
                                              >
                                                {t("overlay.verticalRowFull", {
                                                  max: MAX_VERTICAL_ROW_ITEMS,
                                                })}
                                              </span>
                                            )}
                                          </div>
                                          {showInsertAfterLast && (
                                            <div
                                              className="mx-1 h-0.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
                                              aria-hidden="true"
                                            />
                                          )}
                                        </Fragment>
                                      );
                                    })}
                                    <div
                                      ref={(el) => {
                                        osdSubRowRefs.current[`${grp}:new`] = el;
                                      }}
                                      className={`rounded-md border border-dashed px-2 text-[10px] font-medium transition-all ${
                                        draggingVertGroup === grp
                                          ? osdVDropTarget?.group === grp &&
                                            osdVDropTarget.spec.kind === "between" &&
                                            osdVDropTarget.spec.insertRowIdx === visibleSubs.length
                                            ? "border-emerald-400 bg-[var(--accent-soft)]/70 py-1 text-[var(--accent-ink)]"
                                            : "border-[var(--border-strong)] bg-[var(--surface-panel)]/40 py-1 text-[var(--ink-secondary)]"
                                          : "h-0 overflow-hidden border-transparent py-0 opacity-0"
                                      }`}
                                    >
                                      + {t("overlay.dropNewRow")}
                                    </div>
                                  </div>
                                );
                              })()
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {ov.metricOrders[g.groupKey]
                                  .filter((k) => Boolean(g.chips[k]))
                                  .map((k) =>
                                    renderDraggableChip(g.groupKey!, g.chips[k], g.enabled, null),
                                  )}
                              </div>
                            )
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Playback Controls */}
            <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={exportingVideo}
                onClick={syncPlayPause}
                className="igt-btn-primary !px-3 !py-1.5"
              >
                {isPlaying ? (
                  <Pause className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" fill="currentColor" />
                )}
                {isPlaying ? t("compare.pause") : t("compare.play")}
              </button>

              <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                {fmtTime(currentTime)} / {fmtTime(duration)}
              </span>

              <input
                type="range"
                min={0}
                max={Math.max(1, duration)}
                step={0.1}
                disabled={exportingVideo}
                value={Math.min(currentTime, duration)}
                onChange={(e) => handleSeek(Number(e.target.value))}
                className="min-w-[140px] flex-1 accent-[var(--accent)]"
              />

              <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-0.5 font-mono text-[11px]">
                {[0.5, 1, 2].map((r) => (
                  <button
                    key={r}
                    type="button"
                    disabled={exportingVideo}
                    onClick={() => setPlaybackRate(r)}
                    className={`rounded px-2 py-0.5 ${
                      playbackRate === r
                        ? "bg-[var(--surface-elevated)] font-bold text-[var(--ink-primary)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {r}×
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-0.5 text-[11px]">
                <button
                  type="button"
                  disabled={exportingVideo}
                  onClick={() => setAudioSource("mute")}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono ${
                    audioSource === "mute"
                      ? "bg-[var(--surface-elevated)] font-bold text-[var(--ink-primary)]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <VolumeX className="h-3 w-3" />
                  Mute
                </button>
                {runs.map((_, i) => (
                  <button
                    key={`aud-${i}`}
                    type="button"
                    disabled={exportingVideo || !hasVideo[i]}
                    onClick={() => setAudioSource(i)}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono disabled:opacity-35 ${
                      audioSource === i
                        ? "bg-[var(--surface-elevated)] font-bold text-[var(--ink-primary)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <Volume2 className="h-3 w-3" />
                    {RUN_BADGES[i] ?? `${i + 1}`}
                  </button>
                ))}
              </div>
            </div>

            {/* Video Start Offsets (A/B/C/D) & Export Trim Range */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[var(--ink-secondary)]">
                  {t("compare.videoStartPoints")}:
                </span>
                {runs.map((run, idx) => {
                  if (!hasVideo[idx]) return null;
                  const color = RUN_ACCENT_COLORS[idx] ?? "#10b981";
                  const badge = RUN_BADGES[idx] ?? `${idx + 1}`;
                  const off = offsets[idx] ?? 0;
                  return (
                    <div
                      key={`off-${run.id}`}
                      className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5"
                      style={{ borderColor: `${color}55`, backgroundColor: `${color}15` }}
                    >
                      <span className="font-mono font-bold" style={{ color }}>
                        {badge}
                      </span>
                      <button
                        type="button"
                        disabled={exportingVideo}
                        onClick={() => applyOffset(idx, off - 0.5)}
                        className="rounded px-1 font-mono text-[10px] hover:bg-black/20"
                      >
                        -0.5s
                      </button>
                      <input
                        key={`offIn-${idx}-${off}`}
                        type="text"
                        disabled={exportingVideo}
                        defaultValue={fmtTimePrecise(off)}
                        onBlur={(e) => {
                          const parsed = parseTimeInput(e.target.value);
                          if (parsed != null) applyOffset(idx, parsed);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            const parsed = parseTimeInput(e.currentTarget.value);
                            if (parsed != null) applyOffset(idx, parsed);
                            e.currentTarget.blur();
                          }
                        }}
                        className="w-11 rounded bg-black/25 px-1 py-0.5 text-center font-mono text-[10px] text-[var(--ink-primary)] outline-none"
                      />
                      <button
                        type="button"
                        disabled={exportingVideo}
                        onClick={() => applyOffset(idx, off + 0.5)}
                        className="rounded px-1 font-mono text-[10px] hover:bg-black/20"
                      >
                        +0.5s
                      </button>
                      <button
                        type="button"
                        disabled={exportingVideo}
                        onClick={() => {
                          const rawT = videoRefs.current[idx]?.currentTime ?? off + currentTime;
                          applyOffset(idx, rawT);
                          setCurrentTime(0);
                        }}
                        title={t("compare.setStartHereHint")}
                        style={{ backgroundColor: `${color}30`, color }}
                        className="rounded px-1.5 py-0.5 text-[10px] font-semibold hover:opacity-90"
                      >
                        {t("compare.setHere")}
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Export Trim Range */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--ink-secondary)]">
                  <Scissors className="h-3 w-3" />
                  {t("compare.exportRange")}:
                </span>
                <input
                  key={`expS-${exportStart}`}
                  type="text"
                  disabled={exportingVideo}
                  defaultValue={fmtTime(exportStart)}
                  onBlur={(e) => {
                    const parsed = parseTimeInput(e.target.value);
                    if (parsed != null) {
                      setExportStart(Math.max(0, Math.min(parsed, Math.max(0, exportEnd - 1))));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  className="w-12 rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-1.5 py-0.5 text-center font-mono text-[10px] text-[var(--ink-primary)] outline-none"
                />
                <button
                  type="button"
                  disabled={exportingVideo}
                  onClick={() =>
                    setExportStart(Math.max(0, Math.floor(Math.min(currentTime, Math.max(0, exportEnd - 1)))))
                  }
                  className="rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-1.5 py-0.5 text-[10px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  {t("compare.setIn")}
                </button>
                <span className="text-[var(--ink-muted)]">→</span>
                <input
                  key={`expE-${exportEnd}`}
                  type="text"
                  disabled={exportingVideo}
                  defaultValue={fmtTime(exportEnd)}
                  onBlur={(e) => {
                    const parsed = parseTimeInput(e.target.value);
                    if (parsed != null) {
                      setExportEnd(Math.max(exportStart + 1, Math.min(parsed, duration)));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  className="w-12 rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-1.5 py-0.5 text-center font-mono text-[10px] text-[var(--ink-primary)] outline-none"
                />
                <button
                  type="button"
                  disabled={exportingVideo}
                  onClick={() =>
                    setExportEnd(Math.ceil(Math.max(exportStart + 1, Math.min(currentTime, duration))))
                  }
                  className="rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-1.5 py-0.5 text-[10px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  {t("compare.setOut")}
                </button>
                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-ink)]">
                  {fmtTime(Math.max(0, exportEnd - exportStart))}
                </span>
                <button
                  type="button"
                  disabled={exportingVideo}
                  onClick={() => {
                    setOffsets(runs.map(() => 0));
                    setExportStart(0);
                    setExportEnd(duration);
                  }}
                  title={t("compare.resetTrim")}
                  className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* KPI Delta Table (2 runs: dedicated Delta column; 3–4 runs: inline % delta vs Baseline A) */}
        <div className="igt-well mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[11px] font-semibold text-[var(--ink-muted)]">
                <th className="px-4 py-2.5">{t("compare.colMetric")}</th>
                {runs.map((run, idx) => {
                  const color = RUN_ACCENT_COLORS[idx] ?? "#10b981";
                  const isBase =
                    runs.length === 2 ? (deltaDir === "b_vs_a" ? idx === 0 : idx === 1) : idx === 0;
                  return (
                    <th key={run.id} className="px-3 py-2.5 text-right" style={{ color }}>
                      <div className="truncate">{labels[idx] || RUN_BADGES[idx]}</div>
                      <div className="font-mono text-[9px] font-normal uppercase opacity-75">
                        {isBase ? t("compare.roleBaseline") : t("compare.roleCompare")}
                      </div>
                    </th>
                  );
                })}
                {runs.length === 2 && (
                  <th className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => setDeltaDir((d) => (d === "b_vs_a" ? "a_vs_b" : "b_vs_a"))}
                      title={
                        deltaDir === "b_vs_a"
                          ? t("compare.deltaHintBvsA")
                          : t("compare.deltaHintAvsB")
                      }
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ink-primary)] hover:border-[var(--accent-border)] hover:text-[var(--accent-ink)]"
                    >
                      <ArrowLeftRight className="h-3 w-3" />
                      {deltaDir === "b_vs_a" ? t("compare.colDelta") : t("compare.colDeltaAvsB")}
                    </button>
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] font-mono">
              {kpiSpecs.map((spec) => {
                const baseRun = runs.length === 2 && deltaDir === "a_vs_b" ? runs[1] : runs[0];
                const twoRunDelta =
                  runs.length === 2
                    ? computeDelta(
                        spec.val(baseRun),
                        spec.val(deltaDir === "b_vs_a" ? runs[1] : runs[0]),
                        spec.higherIsBetter,
                      )
                    : null;
                return (
                  <tr key={spec.label} className="hover:bg-[var(--surface-elevated)]/50">
                    <td className="px-4 py-2 font-sans font-medium text-[var(--ink-primary)]">
                      {spec.label}
                    </td>
                    {runs.map((run, idx) => {
                      const d =
                        runs.length > 2 && idx > 0
                          ? computeDelta(spec.val(runs[0]), spec.val(run), spec.higherIsBetter)
                          : null;
                      return (
                        <td key={run.id} className="px-3 py-2 text-right text-[var(--ink-primary)]">
                          <span>{spec.fmt(run)}</span>
                          {d && d.label !== "--" && (
                            <span
                              className={`ml-1.5 text-[10px] font-bold ${
                                d.tone === "good"
                                  ? "text-emerald-400"
                                  : d.tone === "bad"
                                    ? "text-rose-400"
                                    : "text-[var(--ink-muted)]"
                              }`}
                            >
                              ({d.label})
                            </span>
                          )}
                        </td>
                      );
                    })}
                    {runs.length === 2 && twoRunDelta && (
                      <td className="px-4 py-2 text-right font-bold">
                        <span
                          className={
                            twoRunDelta.tone === "good"
                              ? "text-emerald-400"
                              : twoRunDelta.tone === "bad"
                                ? "text-rose-400"
                                : "text-[var(--ink-muted)]"
                          }
                        >
                          {twoRunDelta.label}
                        </span>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Multi-Series Overlaid Timeline Chart */}
        <div className="igt-well mt-4 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="igt-label">{t("compare.timelineTitle")}</div>
            {hasAnySamples && (
              <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-0.5 text-xs">
                {chartTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setChartMode(tab.id)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      chartMode === tab.id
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
          {hasAnySamples ? (
            <div ref={chartElRef} className="h-64 w-full" />
          ) : (
            <div className="flex h-32 items-center justify-center text-xs text-[var(--ink-secondary)]">
              {t("compare.noSamples")}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
