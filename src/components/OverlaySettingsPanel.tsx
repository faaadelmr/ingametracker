import { Fragment, ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Eye, FolderOpen, GripVertical, RotateCcw, Trophy } from "lucide-react";
import {
  ActiveSessionSnapshot,
  DEFAULT_OVERLAY_CONFIG,
  DEFAULT_OVERLAY_METRIC_ORDERS,
  DEFAULT_OVERLAY_ROW_ORDER,
  DEFAULT_OVERLAY_VERTICAL_GROUPS,
  detectHardware,
  enableCpuTempService,
  getActiveOverlayRowOrder,
  getOverlayConfig,
  HardwareInfo,
  MAX_VERTICAL_ROW_ITEMS,
  normalizeOverlayLayout,
  normalizeOverlayMetricOrders,
  normalizeOverlayRowOrder,
  normalizeOverlayVerticalGroups,
  onOverlayConfigUpdated,
  OverlayConfig,
  OverlayLayout,
  OverlayMetricOrders,
  OverlayRowKey,
  OverlayVerticalGroups,
  PermissionStatus,
  pickVideoSaveDir,
  saveOverlayConfig,
  SensorReading,
  setCelebrationPreview,
  setOverlayPreview,
} from "../lib/tauri";
import ShortcutText from "./ShortcutText";

const INLINE_WAVE_MS = [
  11.1, 10.9, 11.2, 11.4, 10.8, 11.0, 11.3, 12.1,
  11.2, 10.9, 10.7, 11.1, 11.5, 11.2, 10.8, 11.0,
  11.6, 13.8, 11.9, 11.0, 10.9, 11.2, 11.1, 10.8,
  11.3, 11.5, 11.0, 10.9, 11.1, 11.4, 10.7, 10.9,
  11.2, 12.4, 17.6, 13.2, 11.3, 11.0, 10.8, 11.1,
  11.4, 11.0, 10.9, 11.2, 11.1, 10.8, 11.3, 11.0,
];

export interface OverlaySettingsPanelProps {
  perms: PermissionStatus | null;
  liveSensors: SensorReading | null;
  activeSession: ActiveSessionSnapshot | null;
  onPermsChange: (next: PermissionStatus) => void;
}

export default function OverlaySettingsPanel({
  perms,
  liveSensors,
  activeSession,
  onPermsChange,
}: OverlaySettingsPanelProps) {
  const { t } = useTranslation();
  const [config, setConfig] = useState<OverlayConfig>(DEFAULT_OVERLAY_CONFIG);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [durationDraft, setDurationDraft] = useState<string>(
    String(DEFAULT_OVERLAY_CONFIG.benchmarkDurationS),
  );
  const [bitrateDraft, setBitrateDraft] = useState<string>(
    String(DEFAULT_OVERLAY_CONFIG.benchmarkVideoBitrateMbps),
  );
  const [previewing, setPreviewing] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  const [waveTick, setWaveTick] = useState(0);
  const [enablingCpu, setEnablingCpu] = useState(false);
  const [cpuEnableError, setCpuEnableError] = useState<string | null>(null);
  const [draggedRow, setDraggedRow] = useState<OverlayRowKey | null>(null);
  const [draggedChip, setDraggedChip] = useState<{
    group: keyof OverlayMetricOrders;
    key: string;
  } | null>(null);
  type VDropTargetSpec =
    | { kind: "into"; rowIdx: number }
    | { kind: "between"; insertRowIdx: number };

  const [vDropTarget, setVDropTarget] = useState<{
    group: keyof OverlayVerticalGroups;
    spec: VDropTargetSpec;
  } | null>(null);
  const metricRowRefs = useRef<Partial<Record<OverlayRowKey, HTMLDivElement | null>>>({});
  const chipRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const subRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const suppressChipClickRef = useRef(false);
  const vChipDragSessionRef = useRef<{
    group: keyof OverlayVerticalGroups;
    chipKey: string;
    fromRowIdx: number;
    rows: string[][];
    startClientX: number;
    startClientY: number;
    activated: boolean;
    target: VDropTargetSpec;
    rowRects: { idx: number; top: number; bottom: number }[];
    newZoneRect: { top: number; bottom: number } | null;
    chipMidXByRow: Record<number, { key: string; midX: number }[]>;
  } | null>(null);
  const chipDragSessionRef = useRef<{
    group: keyof OverlayMetricOrders;
    chipKey: string;
    order: string[];
    fromIdx: number;
    toIdx: number;
    startClientX: number;
    activated: boolean;
    minDx: number;
    maxDx: number;
    shiftW: number;
    rects: { left: number; width: number; midX: number }[];
  } | null>(null);
  const rowDragSessionRef = useRef<{
    rowKey: OverlayRowKey;
    order: OverlayRowKey[];
    fromIdx: number;
    toIdx: number;
    startClientY: number;
    minDy: number;
    maxDy: number;
    draggedH: number;
    rects: { top: number; height: number; midY: number }[];
  } | null>(null);

  const activeLayout: OverlayLayout = normalizeOverlayLayout(config.layout);
  const horizontalRowOrder = normalizeOverlayRowOrder(config.rowOrder);
  const verticalRowOrder = normalizeOverlayRowOrder(
    config.verticalRowOrder && config.verticalRowOrder.length > 0
      ? config.verticalRowOrder
      : horizontalRowOrder,
  );
  const orderedRows = activeLayout === "vertical" ? verticalRowOrder : horizontalRowOrder;
  const metricOrders = normalizeOverlayMetricOrders(config.metricOrders);
  const verticalGroups = normalizeOverlayVerticalGroups(config.verticalGroups);
  const isCustomRowOrder =
    horizontalRowOrder.some((key, idx) => key !== DEFAULT_OVERLAY_ROW_ORDER[idx]) ||
    verticalRowOrder.some((key, idx) => key !== DEFAULT_OVERLAY_ROW_ORDER[idx]) ||
    (Object.keys(DEFAULT_OVERLAY_METRIC_ORDERS) as (keyof OverlayMetricOrders)[]).some((grp) =>
      metricOrders[grp].some((k, idx) => k !== DEFAULT_OVERLAY_METRIC_ORDERS[grp][idx]),
    ) ||
    (Object.keys(DEFAULT_OVERLAY_VERTICAL_GROUPS) as (keyof OverlayVerticalGroups)[]).some(
      (grp) =>
        JSON.stringify(verticalGroups[grp]) !==
        JSON.stringify(DEFAULT_OVERLAY_VERTICAL_GROUPS[grp]),
    );

  const handleVChipPointerDown = (
    group: keyof OverlayVerticalGroups,
    chipKey: string,
    fromRowIdx: number,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    const rows = verticalGroups[group].map((r) => [...r]);
    vChipDragSessionRef.current = {
      group,
      chipKey,
      fromRowIdx,
      rows,
      startClientX: e.clientX,
      startClientY: e.clientY,
      activated: false,
      target: { kind: "into", rowIdx: fromRowIdx },
      rowRects: [],
      newZoneRect: null,
      chipMidXByRow: {},
    };
  };

  const handleVChipPointerMove = (
    group: keyof OverlayVerticalGroups,
    chipKey: string,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    const sess = vChipDragSessionRef.current;
    if (!sess || sess.group !== group || sess.chipKey !== chipKey) return;
    const dx = e.clientX - sess.startClientX;
    const dy = e.clientY - sess.startClientY;

    if (!sess.activated) {
      if (Math.hypot(dx, dy) < 5) return;
      const rowRects: { idx: number; top: number; bottom: number }[] = [];
      const chipMidXByRow: Record<number, { key: string; midX: number }[]> = {};
      for (let rIdx = 0; rIdx < sess.rows.length; rIdx += 1) {
        const rel = subRowRefs.current[`${group}:${rIdx}`];
        if (rel) {
          const r = rel.getBoundingClientRect();
          rowRects.push({ idx: rIdx, top: r.top, bottom: r.bottom });
        }
        chipMidXByRow[rIdx] = [];
        for (const k of sess.rows[rIdx]) {
          const cel = chipRefs.current[`v:${group}:${k}`];
          if (!cel) continue;
          const cr = cel.getBoundingClientRect();
          chipMidXByRow[rIdx].push({ key: k, midX: cr.left + cr.width / 2 });
        }
      }
      const newEl = subRowRefs.current[`${group}:new`];
      const newZoneRect = newEl
        ? (() => {
            const nr = newEl.getBoundingClientRect();
            return { top: nr.top, bottom: nr.bottom };
          })()
        : null;

      sess.rowRects = rowRects;
      sess.newZoneRect = newZoneRect;
      sess.chipMidXByRow = chipMidXByRow;
      sess.activated = true;

      const dragEl = chipRefs.current[`v:${group}:${chipKey}`];
      if (dragEl) {
        dragEl.style.willChange = "transform";
        dragEl.style.transition = "none";
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraggedChip({ group, key: chipKey });
      setVDropTarget({ group, spec: { kind: "into", rowIdx: sess.fromRowIdx } });
    }

    const dragEl = chipRefs.current[`v:${group}:${chipKey}`];
    if (dragEl) {
      dragEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }

    // 3-zone hit-test per sub-row:
    // - top 26% edge (or above first row) => insert new row BEFORE that sub-row
    // - middle 48% => merge INTO that sub-row
    // - bottom 26% edge (or gap between rows / below last row) => insert new row AFTER that sub-row
    let nextTarget: VDropTargetSpec = { kind: "into", rowIdx: sess.fromRowIdx };
    const rects = sess.rowRects;
    if (rects.length > 0) {
      const first = rects[0];
      const last = rects[rects.length - 1];
      if (e.clientY <= first.top + (first.bottom - first.top) * 0.26) {
        nextTarget = { kind: "between", insertRowIdx: 0 };
      } else if (
        (sess.newZoneRect && e.clientY >= sess.newZoneRect.top - 4) ||
        e.clientY >= last.bottom - (last.bottom - last.top) * 0.26
      ) {
        nextTarget = { kind: "between", insertRowIdx: rects.length };
      } else {
        for (let i = 0; i < rects.length; i += 1) {
          const rr = rects[i];
          const h = Math.max(1, rr.bottom - rr.top);
          const edge = h * 0.26;
          if (e.clientY < rr.top) {
            nextTarget = { kind: "between", insertRowIdx: rr.idx };
            break;
          }
          if (e.clientY <= rr.bottom) {
            const isSoloDragged = group === "cpu" && chipKey === "cores";
            const targetIsSoloRow =
              group === "cpu" && (sess.rows[rr.idx]?.includes("cores") ?? false);
            const targetRowFull =
              rr.idx !== sess.fromRowIdx &&
              (sess.rows[rr.idx]?.length ?? 0) >= MAX_VERTICAL_ROW_ITEMS;
            if (isSoloDragged || targetIsSoloRow || targetRowFull) {
              nextTarget =
                e.clientY < rr.top + h / 2
                  ? { kind: "between", insertRowIdx: rr.idx }
                  : { kind: "between", insertRowIdx: rr.idx + 1 };
            } else if (e.clientY <= rr.top + edge) {
              nextTarget = { kind: "between", insertRowIdx: rr.idx };
            } else if (e.clientY >= rr.bottom - edge) {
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
      sess.target.kind === nextTarget.kind &&
      (sess.target.kind === "into" && nextTarget.kind === "into"
        ? sess.target.rowIdx === nextTarget.rowIdx
        : sess.target.kind === "between" && nextTarget.kind === "between"
          ? sess.target.insertRowIdx === nextTarget.insertRowIdx
          : false);
    if (!sameTarget) {
      sess.target = nextTarget;
      setVDropTarget({ group, spec: nextTarget });
    }
  };

  const handleVChipPointerEnd = (
    group: keyof OverlayVerticalGroups,
    chipKey: string,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    const sess = vChipDragSessionRef.current;
    if (!sess || sess.group !== group || sess.chipKey !== chipKey) return;
    vChipDragSessionRef.current = null;
    if (!sess.activated) return;

    suppressChipClickRef.current = true;
    queueMicrotask(() => {
      suppressChipClickRef.current = false;
    });

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if pointer capture already released
    }

    const dragEl = chipRefs.current[`v:${group}:${chipKey}`];
    if (dragEl) {
      dragEl.style.transform = "";
      dragEl.style.transition = "";
      dragEl.style.willChange = "";
    }
    setDraggedChip(null);
    setVDropTarget(null);

    const nextRows = sess.rows.map((r) => [...r]);
    const srcRow = nextRows[sess.fromRowIdx];
    const srcPos = srcRow.indexOf(chipKey);
    if (srcPos === -1) return;

    if (sess.target.kind === "between") {
      const insertRowIdx = sess.target.insertRowIdx;
      srcRow.splice(srcPos, 1);
      nextRows.splice(insertRowIdx, 0, [chipKey]);
    } else {
      const targetRowIdx = sess.target.rowIdx;
      const peers = (sess.chipMidXByRow[targetRowIdx] ?? []).filter((p) => p.key !== chipKey);
      let insertAt = peers.length;
      for (let i = 0; i < peers.length; i += 1) {
        if (e.clientX < peers[i].midX) {
          insertAt = i;
          break;
        }
      }
      srcRow.splice(srcPos, 1);
      nextRows[targetRowIdx].splice(insertAt, 0, chipKey);
    }

    const compacted = nextRows.filter((r) => r.length > 0);
    if (JSON.stringify(compacted) !== JSON.stringify(sess.rows)) {
      update({
        verticalGroups: {
          ...verticalGroups,
          [group]: compacted,
        } as OverlayVerticalGroups,
      });
    }
  };

  const clearChipDragTransforms = (group: keyof OverlayMetricOrders, keys: string[]) => {
    for (const key of keys) {
      const el = chipRefs.current[`${group}:${key}`];
      if (!el) continue;
      el.style.transform = "";
      el.style.transition = "";
      el.style.willChange = "";
    }
  };

  const applySiblingChipTransforms = (
    group: keyof OverlayMetricOrders,
    order: string[],
    fromIdx: number,
    toIdx: number,
    shiftW: number,
  ) => {
    for (let i = 0; i < order.length; i += 1) {
      if (i === fromIdx) continue;
      const el = chipRefs.current[`${group}:${order[i]}`];
      if (!el) continue;
      let shiftX = 0;
      if (toIdx > fromIdx && i > fromIdx && i <= toIdx) {
        shiftX = -shiftW;
      } else if (toIdx < fromIdx && i >= toIdx && i < fromIdx) {
        shiftX = shiftW;
      }
      el.style.transform =
        shiftX === 0 ? "translate3d(0, 0, 0)" : `translate3d(${shiftX}px, 0, 0)`;
    }
  };

  const handleChipPointerDown = (
    group: keyof OverlayMetricOrders,
    chipKey: string,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    if (group === "cpu" && chipKey === "cores") return;
    const order: string[] = metricOrders[group].filter(
      (k) => !(group === "cpu" && k === "cores"),
    );
    const fromIdx = order.indexOf(chipKey);
    if (fromIdx === -1 || order.length < 2) return;
    chipDragSessionRef.current = {
      group,
      chipKey,
      order,
      fromIdx,
      toIdx: fromIdx,
      startClientX: e.clientX,
      activated: false,
      minDx: 0,
      maxDx: 0,
      shiftW: 0,
      rects: [],
    };
  };

  const handleChipPointerMove = (
    group: keyof OverlayMetricOrders,
    chipKey: string,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    const sess = chipDragSessionRef.current;
    if (!sess || sess.group !== group || sess.chipKey !== chipKey) return;
    const rawDx = e.clientX - sess.startClientX;

    if (!sess.activated) {
      if (Math.abs(rawDx) < 5) return;
      const rects: { left: number; width: number; midX: number }[] = [];
      for (const k of sess.order) {
        const el = chipRefs.current[`${group}:${k}`];
        if (!el) return;
        const r = el.getBoundingClientRect();
        rects.push({ left: r.left, width: r.width, midX: r.left + r.width / 2 });
      }
      const draggedRect = rects[sess.fromIdx];
      const firstRect = rects[0];
      const lastRect = rects[rects.length - 1];
      sess.rects = rects;
      sess.minDx = firstRect.left - draggedRect.left;
      sess.maxDx = lastRect.left + lastRect.width - (draggedRect.left + draggedRect.width);
      sess.shiftW = draggedRect.width + 6; // gap-1.5 = 6px
      sess.activated = true;

      for (let i = 0; i < sess.order.length; i += 1) {
        const el = chipRefs.current[`${group}:${sess.order[i]}`];
        if (!el) continue;
        el.style.willChange = "transform";
        el.style.transition =
          i === sess.fromIdx ? "none" : "transform 140ms cubic-bezier(0.2, 0, 0, 1)";
        el.style.transform = "translate3d(0, 0, 0)";
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraggedChip({ group, key: chipKey });
    }

    const clampedDx = Math.max(sess.minDx, Math.min(sess.maxDx, rawDx));
    const draggedEl = chipRefs.current[`${group}:${chipKey}`];
    if (draggedEl) {
      draggedEl.style.transform = `translate3d(${clampedDx}px, 0, 0)`;
    }

    const dragMidX = sess.rects[sess.fromIdx].midX + clampedDx;
    let nextToIdx = sess.fromIdx;
    if (clampedDx > 0) {
      for (let i = sess.fromIdx + 1; i < sess.rects.length; i += 1) {
        if (dragMidX > sess.rects[i].midX) {
          nextToIdx = i;
        } else {
          break;
        }
      }
    } else if (clampedDx < 0) {
      for (let i = sess.fromIdx - 1; i >= 0; i -= 1) {
        if (dragMidX < sess.rects[i].midX) {
          nextToIdx = i;
        } else {
          break;
        }
      }
    }

    if (nextToIdx !== sess.toIdx) {
      sess.toIdx = nextToIdx;
      applySiblingChipTransforms(group, sess.order, sess.fromIdx, nextToIdx, sess.shiftW);
    }
  };

  const handleChipPointerEnd = (
    group: keyof OverlayMetricOrders,
    chipKey: string,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    const sess = chipDragSessionRef.current;
    if (!sess || sess.group !== group || sess.chipKey !== chipKey) return;
    chipDragSessionRef.current = null;
    if (!sess.activated) return;

    suppressChipClickRef.current = true;
    queueMicrotask(() => {
      suppressChipClickRef.current = false;
    });

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if capture already released
    }
    clearChipDragTransforms(group, sess.order);
    setDraggedChip(null);

    if (sess.toIdx !== sess.fromIdx) {
      const next = [...sess.order];
      next.splice(sess.fromIdx, 1);
      next.splice(sess.toIdx, 0, sess.chipKey);
      if (group === "cpu" && !next.includes("cores")) {
        next.push("cores");
      }
      update({
        metricOrders: {
          ...metricOrders,
          [group]: next,
        } as OverlayMetricOrders,
      });
    }
  };

  const clearRowDragTransforms = (keys: OverlayRowKey[]) => {
    for (const key of keys) {
      const el = metricRowRefs.current[key];
      if (!el) continue;
      el.style.transform = "";
      el.style.transition = "";
      el.style.willChange = "";
    }
  };

  const applySiblingRowTransforms = (
    order: OverlayRowKey[],
    fromIdx: number,
    toIdx: number,
    draggedH: number,
  ) => {
    for (let i = 0; i < order.length; i += 1) {
      if (i === fromIdx) continue;
      const el = metricRowRefs.current[order[i]];
      if (!el) continue;
      let shiftY = 0;
      if (toIdx > fromIdx && i > fromIdx && i <= toIdx) {
        shiftY = -draggedH;
      } else if (toIdx < fromIdx && i >= toIdx && i < fromIdx) {
        shiftY = draggedH;
      }
      el.style.transform = shiftY === 0 ? "translate3d(0, 0, 0)" : `translate3d(0, ${shiftY}px, 0)`;
    }
  };

  const handleGripPointerDown = (
    rowKey: OverlayRowKey,
    e: React.PointerEvent<HTMLSpanElement>,
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const order = [...orderedRows];
    const fromIdx = order.indexOf(rowKey);
    if (fromIdx === -1) return;

    const rects: { top: number; height: number; midY: number }[] = [];
    for (const key of order) {
      const el = metricRowRefs.current[key];
      if (!el) return;
      const r = el.getBoundingClientRect();
      rects.push({ top: r.top, height: r.height, midY: r.top + r.height / 2 });
    }

    const draggedRect = rects[fromIdx];
    const firstRect = rects[0];
    const lastRect = rects[rects.length - 1];
    const minDy = firstRect.top - draggedRect.top;
    const maxDy = lastRect.top + lastRect.height - (draggedRect.top + draggedRect.height);

    // Prepare GPU-composited transforms once at drag start (0 layout reads during pointermove)
    for (let i = 0; i < order.length; i += 1) {
      const el = metricRowRefs.current[order[i]];
      if (!el) continue;
      el.style.willChange = "transform";
      if (i === fromIdx) {
        el.style.transition = "none";
        el.style.transform = "translate3d(0, 0, 0)";
      } else {
        el.style.transition = "transform 150ms cubic-bezier(0.2, 0, 0, 1)";
        el.style.transform = "translate3d(0, 0, 0)";
      }
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    rowDragSessionRef.current = {
      rowKey,
      order,
      fromIdx,
      toIdx: fromIdx,
      startClientY: e.clientY,
      minDy,
      maxDy,
      draggedH: draggedRect.height,
      rects,
    };
    setDraggedRow(rowKey);
  };

  const handleGripPointerMove = (
    rowKey: OverlayRowKey,
    e: React.PointerEvent<HTMLSpanElement>,
  ) => {
    const sess = rowDragSessionRef.current;
    if (!sess || sess.rowKey !== rowKey) return;

    const rawDy = e.clientY - sess.startClientY;
    const clampedDy = Math.max(sess.minDy, Math.min(sess.maxDy, rawDy));
    const draggedEl = metricRowRefs.current[rowKey];
    if (draggedEl) {
      draggedEl.style.transform = `translate3d(0, ${clampedDy}px, 0)`;
    }

    const dragMidY = sess.rects[sess.fromIdx].midY + clampedDy;
    let nextToIdx = sess.fromIdx;
    if (clampedDy > 0) {
      for (let i = sess.fromIdx + 1; i < sess.rects.length; i += 1) {
        if (dragMidY > sess.rects[i].midY) {
          nextToIdx = i;
        } else {
          break;
        }
      }
    } else if (clampedDy < 0) {
      for (let i = sess.fromIdx - 1; i >= 0; i -= 1) {
        if (dragMidY < sess.rects[i].midY) {
          nextToIdx = i;
        } else {
          break;
        }
      }
    }

    if (nextToIdx !== sess.toIdx) {
      sess.toIdx = nextToIdx;
      applySiblingRowTransforms(sess.order, sess.fromIdx, nextToIdx, sess.draggedH);
    }
  };

  const handleGripPointerEnd = (
    rowKey: OverlayRowKey,
    e: React.PointerEvent<HTMLSpanElement>,
  ) => {
    const sess = rowDragSessionRef.current;
    if (!sess || sess.rowKey !== rowKey) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if pointer capture already released
    }
    rowDragSessionRef.current = null;
    clearRowDragTransforms(sess.order);
    setDraggedRow(null);

    if (sess.toIdx !== sess.fromIdx) {
      const next = [...sess.order];
      next.splice(sess.fromIdx, 1);
      next.splice(sess.toIdx, 0, sess.rowKey);
      if (activeLayout === "vertical") {
        update({ verticalRowOrder: next });
      } else {
        update({ rowOrder: next });
      }
    }
  };

  useEffect(() => {
    getOverlayConfig().then((cfg) => {
      setConfig(cfg);
      setDurationDraft(String(cfg.benchmarkDurationS || 60));
      setBitrateDraft(String(cfg.benchmarkVideoBitrateMbps || 24));
    });
    detectHardware()
      .then((snap) => setHardware(snap?.live ?? null))
      .catch(() => { });
    let unlistenCfg: (() => void) | undefined;
    onOverlayConfigUpdated((updated) => {
      setConfig(updated);
      setDurationDraft(String(updated.benchmarkDurationS || 60));
      setBitrateDraft(String(updated.benchmarkVideoBitrateMbps || 24));
    }).then((fn) => {
      unlistenCfg = fn;
    });
    return () => {
      unlistenCfg?.();
      setOverlayPreview(false);
      setCelebrationPreview(false);
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      if (
        rowDragSessionRef.current ||
        chipDragSessionRef.current?.activated ||
        vChipDragSessionRef.current?.activated
      ) {
        return;
      }
      setWaveTick((n) => (n + 1) % INLINE_WAVE_MS.length);
    }, 800);
    return () => clearInterval(timer);
  }, []);

  async function update(patch: Partial<OverlayConfig>) {
    const next = { ...config, ...patch };
    setConfig(next);
    if (patch.benchmarkDurationS !== undefined) {
      setDurationDraft(String(patch.benchmarkDurationS));
    }
    if (patch.benchmarkVideoBitrateMbps !== undefined) {
      setBitrateDraft(String(patch.benchmarkVideoBitrateMbps));
    }
    await saveOverlayConfig(next);
  }

  function commitBenchmarkDuration(raw: string) {
    const parsed = parseInt(raw, 10);
    const clamped = Number.isFinite(parsed)
      ? Math.min(3600, Math.max(5, parsed))
      : config.benchmarkDurationS || 60;
    setDurationDraft(String(clamped));
    if (clamped !== config.benchmarkDurationS) {
      update({ benchmarkDurationS: clamped });
    }
  }

  function commitVideoBitrate(raw: string) {
    const parsed = parseInt(raw, 10);
    const clamped = Number.isFinite(parsed)
      ? Math.min(120, Math.max(4, parsed))
      : config.benchmarkVideoBitrateMbps || 24;
    setBitrateDraft(String(clamped));
    if (clamped !== config.benchmarkVideoBitrateMbps) {
      update({ benchmarkVideoBitrateMbps: clamped });
    }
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

  const cpuHelperOff = Boolean(
    perms !== null &&
    (!perms.cpuSensorEnabled || (!perms.isElevated && !perms.sensorPipeActive)),
  );
  const cpuTempUnavailable = Boolean(
    cpuHelperOff || (liveSensors !== null && liveSensors.cpuTemp == null),
  );
  const framegenEtwDetected = Boolean(activeSession?.liveFramegenTech);
  const showCpuHelperBanner = Boolean(config.showCpu && config.showCpuTemp && cpuHelperOff);

  async function handleEnableCpuTemp() {
    setEnablingCpu(true);
    setCpuEnableError(null);
    try {
      const updated = await enableCpuTempService();
      onPermsChange(updated);
    } catch (err) {
      setCpuEnableError(String(err));
    } finally {
      setEnablingCpu(false);
    }
  }

  return (
    <section className="igt-panel space-y-5 p-5">
      {/* Header + Action Preview Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-sm font-semibold">{t("overlay.title")}</h2>
          <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
            {t("overlay.subtitle")}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleCelebratePreview}
            className={
              celebrating
                ? "inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-[var(--signal-gpu)]"
                : "igt-btn-secondary"
            }
          >
            <Trophy className="h-3.5 w-3.5" />
            {celebrating ? t("overlay.stopCelebrate") : t("overlay.previewCelebrate")}
          </button>
          <button
            type="button"
            onClick={togglePreview}
            className={
              previewing
                ? "inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)]"
                : "igt-btn-secondary"
            }
          >
            <Eye className="h-3.5 w-3.5" />
            {previewing ? t("overlay.stopPreview") : t("overlay.preview")}
          </button>
        </div>
      </div>

      {/* Block 1: Master Activation, Shortcuts & Quick Presets */}
      <div className="igt-well divide-y divide-[var(--border-subtle)] overflow-hidden">
        <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-[var(--surface-elevated)]/35">
          <div className="min-w-0">
            <div className="text-xs font-semibold">{t("overlay.enable")}</div>
            <div className="mt-1 flex flex-wrap items-center gap-y-1 text-[11px] text-[var(--ink-secondary)]">
              <ShortcutText text={t("overlay.hotkeyHint")} />
            </div>
          </div>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => update({ enabled: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-emerald-500"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2.5 bg-[var(--surface-elevated)]/25 px-4 py-2.5">
          <span className="text-xs font-medium text-[var(--ink-secondary)]">
            {t("overlay.presetsLabel")}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                update({
                  playtimeMode: "both",
                  showCpu: true,
                  showCpuUsage: true,
                  showCpuTemp: true,
                  showCpuClock: true,
                  showCpuPower: true,
                  showCpuCores: false,
                  showGpu: true,
                  showGpuUsage: true,
                  showGpuTemp: true,
                  showGpuVram: true,
                  showGpuClock: true,
                  showGpuPower: true,
                  showRam: true,
                  showRamGame: true,
                  showRamSystem: true,
                  showDisk: false,
                  showDiskSpeed: true,
                  showDiskTemp: true,
                  showDiskActive: true,
                  showDiskResponse: false,
                  showNetwork: false,
                  showNetDown: true,
                  showNetUp: true,
                  showFps: true,
                  showFpsFramegen: true,
                  showFpsAvg: true,
                  showFpsLow1: true,
                  showFpsLow01: false,
                  showFpsFrametime: true,
                  showFpsLatency: false,
                  showBottleneck: false,
                  showBottleneckBusy: true,
                  showBottleneckFrametime: true,
                  showLsfg: true,
                  showLsfgFps: true,
                  showLsfgRes: true,
                  showFrametimeGraph: true,
                })
              }
              className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${config.playtimeMode !== "off"
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
            >
              {t("overlay.presetGamer")}
            </button>
            <button
              type="button"
              onClick={() =>
                update({
                  playtimeMode: "off",
                  showCpu: true,
                  showCpuUsage: true,
                  showCpuTemp: true,
                  showCpuClock: true,
                  showCpuPower: true,
                  showCpuCores: false,
                  showGpu: true,
                  showGpuUsage: true,
                  showGpuTemp: true,
                  showGpuVram: true,
                  showGpuClock: true,
                  showGpuPower: true,
                  showRam: true,
                  showRamGame: true,
                  showRamSystem: true,
                  showDisk: true,
                  showDiskSpeed: true,
                  showDiskTemp: true,
                  showDiskActive: true,
                  showDiskResponse: true,
                  showNetwork: true,
                  showNetDown: true,
                  showNetUp: true,
                  showFps: true,
                  showFpsFramegen: true,
                  showFpsAvg: true,
                  showFpsLow1: true,
                  showFpsLow01: true,
                  showFpsFrametime: true,
                  showFpsLatency: true,
                  showBottleneck: true,
                  showBottleneckBusy: true,
                  showBottleneckFrametime: true,
                  showLsfg: true,
                  showLsfgFps: true,
                  showLsfgRes: true,
                  showFrametimeGraph: true,
                })
              }
              className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${config.playtimeMode === "off"
                ? "border-sky-500/40 bg-sky-500/15 text-[var(--signal-cpu)]"
                : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
            >
              {t("overlay.presetReviewer")}
            </button>
          </div>
        </div>
      </div>

      {/* Block 2: Benchmark Duration & Gameplay Video Recorder */}
      <div className="igt-well divide-y divide-[var(--border-subtle)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <label
            htmlFor="overlay-benchmark-duration"
            className="text-xs font-semibold"
          >
            {t("overlay.benchmarkDuration")}
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative w-24">
              <input
                id="overlay-benchmark-duration"
                type="number"
                min={5}
                max={3600}
                step={5}
                value={durationDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setDurationDraft(raw);
                  const n = parseInt(raw, 10);
                  if (Number.isFinite(n) && n >= 5 && n <= 3600) {
                    const next = { ...config, benchmarkDurationS: n };
                    setConfig(next);
                    saveOverlayConfig(next);
                  }
                }}
                onBlur={() => commitBenchmarkDuration(durationDraft)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    commitBenchmarkDuration(durationDraft);
                  }
                }}
                className="igt-input w-full py-1.5 pl-2.5 pr-9 text-right font-mono text-xs"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--ink-muted)]">
                sec
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {[30, 60, 120, 300].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => update({ benchmarkDurationS: preset })}
                  className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-semibold transition-colors ${config.benchmarkDurationS === preset
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                    : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                >
                  {preset}s
                </button>
              ))}
            </div>
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-[var(--surface-elevated)]/35">
          <div className="min-w-0">
            <div className="text-xs font-semibold">{t("overlay.hideDuringBenchmark")}</div>
            <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
              {t("overlay.hideDuringBenchmarkHint")}
            </div>
          </div>
          <input
            type="checkbox"
            checked={Boolean(config.hideOverlayDuringBenchmark)}
            onChange={(e) => update({ hideOverlayDuringBenchmark: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-emerald-500"
          />
        </label>

        <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-[var(--surface-elevated)]/35">
          <div className="min-w-0">
            <div className="text-xs font-semibold">{t("overlay.recordVideo")}</div>
            <div className="mt-0.5 text-[11px] leading-snug text-[var(--ink-secondary)]">
              {t("overlay.recordVideoHint")}
            </div>
          </div>
          <input
            type="checkbox"
            checked={Boolean(config.recordBenchmarkVideo)}
            onChange={(e) => update({ recordBenchmarkVideo: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-emerald-500"
          />
        </label>

        {Boolean(config.recordBenchmarkVideo) && (
          <div className="space-y-3 bg-[var(--surface-elevated)]/20 px-4 py-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t("overlay.videoCodec")}
                </label>
                <select
                  value={config.benchmarkVideoCodec || "h264"}
                  onChange={(e) =>
                    update({ benchmarkVideoCodec: e.target.value as "h264" | "h265" })
                  }
                  className="igt-select w-full min-w-0 px-3 py-1.5 text-xs"
                >
                  <option value="h264">{t("overlay.videoCodecH264")}</option>
                  <option value="h265">{t("overlay.videoCodecH265")}</option>
                </select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t("overlay.videoFps")}
                </label>
                <select
                  value={config.benchmarkVideoFps || 60}
                  onChange={(e) =>
                    update({ benchmarkVideoFps: (Number(e.target.value) === 30 ? 30 : 60) as 30 | 60 })
                  }
                  className="igt-select w-full min-w-0 px-3 py-1.5 text-xs"
                >
                  <option value={60}>60 FPS</option>
                  <option value={30}>30 FPS</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t("overlay.videoBitrate")}
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative min-w-[96px] flex-1">
                    <input
                      type="number"
                      min={4}
                      max={120}
                      step={2}
                      value={bitrateDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setBitrateDraft(raw);
                        const n = parseInt(raw, 10);
                        if (Number.isFinite(n) && n >= 4 && n <= 120) {
                          const next = { ...config, benchmarkVideoBitrateMbps: n };
                          setConfig(next);
                          saveOverlayConfig(next);
                        }
                      }}
                      onBlur={() => commitVideoBitrate(bitrateDraft)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          commitVideoBitrate(bitrateDraft);
                        }
                      }}
                      className="igt-input w-full py-1.5 pl-3 pr-12 font-mono text-xs"
                    />
                    <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--ink-muted)]">
                      Mbps
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {[12, 20, 30, 50].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => update({ benchmarkVideoBitrateMbps: preset })}
                        className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-semibold transition-colors ${(config.benchmarkVideoBitrateMbps || 24) === preset
                          ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                          : "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                          }`}
                      >
                        {preset}M
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="min-w-0 space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t("overlay.videoDir")}
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={config.benchmarkVideoDir || ""}
                    onChange={(e) => update({ benchmarkVideoDir: e.target.value })}
                    placeholder={t("overlay.videoDirDefault")}
                    className="igt-input min-w-0 flex-1 px-3 py-1.5 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const picked = await pickVideoSaveDir();
                      if (picked) {
                        update({ benchmarkVideoDir: picked });
                      }
                    }}
                    className="igt-btn-secondary shrink-0"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t("library.browse")}
                  </button>
                  {config.benchmarkVideoDir && (
                    <button
                      type="button"
                      onClick={() => update({ benchmarkVideoDir: "" })}
                      className="igt-btn-secondary shrink-0"
                      title={t("overlay.videoDirReset")}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t("overlay.videoDirReset")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Block 3: Custom hardware display labels */}
      <div className="igt-well grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label
            htmlFor="overlay-custom-gpu"
            className="block text-xs font-medium text-[var(--ink-secondary)]"
          >
            {t("overlay.customGpuLabel")}
          </label>
          <input
            id="overlay-custom-gpu"
            type="text"
            value={config.customGpuLabel}
            onChange={(e) => update({ customGpuLabel: e.target.value })}
            placeholder={t("overlay.autoPlaceholder")}
            className="igt-input w-full px-3 py-1.5 font-mono text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <label
            htmlFor="overlay-custom-cpu"
            className="block text-xs font-medium text-[var(--ink-secondary)]"
          >
            {t("overlay.customCpuLabel")}
          </label>
          <input
            id="overlay-custom-cpu"
            type="text"
            value={config.customCpuLabel}
            onChange={(e) => update({ customCpuLabel: e.target.value })}
            placeholder={t("overlay.autoPlaceholder")}
            className="igt-input w-full px-3 py-1.5 font-mono text-xs"
          />
        </div>
      </div>

      {/* Granular per-row metric checkboxes + Full-width Live Preview below */}
      <div className="space-y-5 border-t border-[var(--border-subtle)] pt-4">
        <div className="flex flex-col gap-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="igt-label">{t("overlay.metricsTitle")}</span>
              {isCustomRowOrder && (
                <button
                  type="button"
                  onClick={() =>
                    update({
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
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t("overlay.resetOrder")}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                  {t("overlay.layoutLabel")}
                </span>
                <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-0.5">
                  {(["horizontal", "vertical"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => update({ layout: mode })}
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                        activeLayout === mode
                          ? "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {t(
                        mode === "horizontal"
                          ? "overlay.layoutHorizontal"
                          : "overlay.layoutVertical",
                      )}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2">
              <label
                htmlFor="overlay-opacity-slider"
                className="text-[11px] font-medium text-[var(--ink-secondary)]"
              >
                {t("overlay.opacity")}
              </label>
              <input
                id="overlay-opacity-slider"
                type="range"
                min={15}
                max={100}
                step={1}
                value={Math.min(100, Math.max(15, config.opacity ?? 100))}
                onChange={(e) => update({ opacity: Number(e.target.value) })}
                className="h-1.5 w-24 cursor-pointer accent-emerald-500 sm:w-28"
              />
              <span className="w-8 text-right font-mono text-[11px] font-semibold tabular-nums text-[var(--ink-primary)]">
                {Math.min(100, Math.max(15, config.opacity ?? 100))}%
              </span>
              </div>
            </div>
          </div>

          <div className="igt-well divide-y divide-[var(--border-subtle)] overflow-hidden">
            {(() => {
              const metricRowMap = {
                cpu: {
                  label: "CPU",
                  color: "var(--signal-cpu)",
                  enabled: config.showCpu,
                  onToggle: (v: boolean) => update({ showCpu: v }),
                  chips: {
                    usage: {
                      label: "Usage %",
                      checked: config.showCpuUsage,
                      unavailable: liveSensors !== null && liveSensors.cpuUsage == null,
                      onChange: (v: boolean) => update({ showCpuUsage: v }),
                    },
                    temp: {
                      label: "Temp °C",
                      checked: config.showCpuTemp,
                      unavailable: cpuTempUnavailable,
                      title: cpuHelperOff ? t("overlay.cpuTempMissingService") : undefined,
                      onChange: (v: boolean) => update({ showCpuTemp: v }),
                    },
                    clock: {
                      label: "Clock MHz",
                      checked: config.showCpuClock,
                      unavailable: liveSensors !== null && liveSensors.cpuClockMhz == null,
                      onChange: (v: boolean) => update({ showCpuClock: v }),
                    },
                    power: {
                      label: "Power W",
                      checked: config.showCpuPower,
                      unavailable: liveSensors !== null && liveSensors.cpuPowerW == null,
                      onChange: (v: boolean) => update({ showCpuPower: v }),
                    },
                    cores: {
                      label: "Cores / Threads",
                      checked: config.showCpuCores,
                      unavailable:
                        liveSensors !== null &&
                        (!liveSensors.cpuPerCoreUsage || liveSensors.cpuPerCoreUsage.length === 0),
                      onChange: (v: boolean) => update({ showCpuCores: v }),
                    },
                  },
                },
                gpu: {
                  label: "GPU",
                  color: "var(--signal-gpu)",
                  enabled: config.showGpu,
                  onToggle: (v: boolean) => update({ showGpu: v }),
                  chips: {
                    usage: {
                      label: "Usage %",
                      checked: config.showGpuUsage,
                      unavailable: liveSensors !== null && liveSensors.gpuUsage == null,
                      onChange: (v: boolean) => update({ showGpuUsage: v }),
                    },
                    temp: {
                      label: "Temp °C",
                      checked: config.showGpuTemp,
                      unavailable: liveSensors !== null && liveSensors.gpuTemp == null,
                      onChange: (v: boolean) => update({ showGpuTemp: v }),
                    },
                    vram: {
                      label: "VRAM",
                      checked: config.showGpuVram,
                      unavailable: liveSensors !== null && liveSensors.vramUsedMb == null,
                      onChange: (v: boolean) => update({ showGpuVram: v }),
                    },
                    clock: {
                      label: "Clock MHz",
                      checked: config.showGpuClock,
                      unavailable: liveSensors !== null && liveSensors.gpuClockMhz == null,
                      onChange: (v: boolean) => update({ showGpuClock: v }),
                    },
                    power: {
                      label: "Power W",
                      checked: config.showGpuPower,
                      unavailable: liveSensors !== null && liveSensors.gpuPowerW == null,
                      onChange: (v: boolean) => update({ showGpuPower: v }),
                    },
                  },
                },
                ram: {
                  label: "RAM",
                  color: "var(--signal-ram)",
                  enabled: config.showRam,
                  onToggle: (v: boolean) => update({ showRam: v }),
                  chips: {
                    game: {
                      label: "Game RAM",
                      checked: config.showRamGame,
                      onChange: (v: boolean) => update({ showRamGame: v }),
                    },
                    system: {
                      label: "System RAM",
                      checked: config.showRamSystem,
                      unavailable: liveSensors !== null && liveSensors.ramUsedMb == null,
                      onChange: (v: boolean) => update({ showRamSystem: v }),
                    },
                  },
                },
                disk: {
                  label: "DISK",
                  color: "var(--signal-disk)",
                  enabled: config.showDisk,
                  onToggle: (v: boolean) => update({ showDisk: v }),
                  chips: {
                    speed: {
                      label: "Read / Write",
                      checked: config.showDiskSpeed,
                      unavailable: liveSensors !== null && liveSensors.diskReadMbS == null,
                      onChange: (v: boolean) => update({ showDiskSpeed: v }),
                    },
                    temp: {
                      label: "Temp °C",
                      checked: config.showDiskTemp,
                      unavailable: liveSensors !== null && liveSensors.diskTemp == null,
                      onChange: (v: boolean) => update({ showDiskTemp: v }),
                    },
                    active: {
                      label: "Active %",
                      checked: config.showDiskActive,
                      unavailable: liveSensors !== null && liveSensors.diskActivePct == null,
                      onChange: (v: boolean) => update({ showDiskActive: v }),
                    },
                    response: {
                      label: "Response ms",
                      checked: config.showDiskResponse,
                      unavailable: liveSensors !== null && liveSensors.diskResponseMs == null,
                      onChange: (v: boolean) => update({ showDiskResponse: v }),
                    },
                  },
                },
                network: {
                  label: t("overlay.networkRow"),
                  color: "var(--signal-net)",
                  enabled: config.showNetwork,
                  onToggle: (v: boolean) => update({ showNetwork: v }),
                  chips: {
                    down: {
                      label: t("overlay.netDownChip"),
                      checked: config.showNetDown,
                      onChange: (v: boolean) => update({ showNetDown: v }),
                    },
                    up: {
                      label: t("overlay.netUpChip"),
                      checked: config.showNetUp,
                      onChange: (v: boolean) => update({ showNetUp: v }),
                    },
                  },
                },
                fps: {
                  label: "FPS",
                  color: "var(--accent-ink)",
                  enabled: config.showFps,
                  onToggle: (v: boolean) => update({ showFps: v }),
                  chips: {
                    fps: {
                      label: "FPS",
                      checked: true,
                      locked: true,
                      onChange: () => {},
                    },
                    framegen: {
                      label: t("overlay.fpsFramegenChip"),
                      checked: config.showFpsFramegen,
                      unavailable: !framegenEtwDetected,
                      title: t("overlay.fpsFramegenEtwUnavailable"),
                      infoTooltip: t("overlay.fpsFramegenHint"),
                      onChange: (v: boolean) => update({ showFpsFramegen: v }),
                    },
                    avg: {
                      label: "Avg FPS",
                      checked: config.showFpsAvg,
                      onChange: (v: boolean) => update({ showFpsAvg: v }),
                    },
                    low1: {
                      label: "1% Low",
                      checked: config.showFpsLow1,
                      onChange: (v: boolean) => update({ showFpsLow1: v }),
                    },
                    low01: {
                      label: "0.1% Low",
                      checked: config.showFpsLow01,
                      onChange: (v: boolean) => update({ showFpsLow01: v }),
                    },
                    frametime: {
                      label: "Frametime ms",
                      checked: config.showFpsFrametime,
                      onChange: (v: boolean) => update({ showFpsFrametime: v }),
                    },
                    latency: {
                      label: t("overlay.fpsLatencyChip"),
                      checked: config.showFpsLatency,
                      infoTooltip: t("overlay.fpsLatencyHint"),
                      onChange: (v: boolean) => update({ showFpsLatency: v }),
                    },
                  },
                },
                bottleneck: {
                  label: t("overlay.bottleneckRow"),
                  color: "var(--signal-hot)",
                  enabled: config.showBottleneck,
                  hint: t("overlay.gpuBusyHint"),
                  onToggle: (v: boolean) => update({ showBottleneck: v }),
                  chips: {
                    busy: {
                      label: t("overlay.gpuBusyChip"),
                      checked: config.showBottleneckBusy,
                      infoTooltip: t("overlay.gpuBusyHint"),
                      onChange: (v: boolean) => update({ showBottleneckBusy: v }),
                    },
                    frametime: {
                      label: "Frametime ms",
                      checked: config.showBottleneckFrametime,
                      onChange: (v: boolean) => update({ showBottleneckFrametime: v }),
                    },
                  },
                },
                lsfg: {
                  label: "LSFG",
                  color: "var(--signal-lsfg)",
                  enabled: config.showLsfg,
                  hint: t("overlay.lsfgAutoHint"),
                  onToggle: (v: boolean) => update({ showLsfg: v }),
                  chips: {
                    fps: {
                      label: t("overlay.lsfgFpsChip"),
                      checked: config.showLsfgFps,
                      onChange: (v: boolean) => update({ showLsfgFps: v }),
                    },
                    res: {
                      label: t("overlay.lsfgResChip"),
                      checked: config.showLsfgRes,
                      infoTooltip: t("overlay.lsfgResHint"),
                      onChange: (v: boolean) => update({ showLsfgRes: v }),
                    },
                  },
                },
              } as const;

              return orderedRows.map((rowKey) => {
                const isDragging = draggedRow === rowKey;
                const setRowRef = (el: HTMLDivElement | null) => {
                  metricRowRefs.current[rowKey] = el;
                };

                const rowClassName = `grid grid-cols-1 gap-1.5 px-2.5 py-1.5 sm:grid-cols-[126px_minmax(0,1fr)] sm:items-center ${
                  isDragging
                    ? "relative z-20 bg-[var(--surface-panel)] ring-1 ring-inset ring-emerald-400/80 shadow-md"
                    : "relative z-0"
                }`;

                const gripHandle = (
                  <span
                    role="button"
                    aria-label={t("overlay.dragToReorder")}
                    title={t("overlay.dragToReorder")}
                    onPointerDown={(e) => handleGripPointerDown(rowKey, e)}
                    onPointerMove={(e) => handleGripPointerMove(rowKey, e)}
                    onPointerUp={(e) => handleGripPointerEnd(rowKey, e)}
                    onPointerCancel={(e) => handleGripPointerEnd(rowKey, e)}
                    className="inline-flex shrink-0 touch-none cursor-grab items-center rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] active:cursor-grabbing"
                  >
                    <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                );

                if (rowKey === "playtime") {
                  return (
                    <div key={rowKey} ref={setRowRef} className={rowClassName}>
                      <div className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-secondary)] select-none">
                        {gripHandle}
                        <span>{t("overlay.playtimeRow")}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label={t("overlay.playtimeMode")}
                          value={config.playtimeMode}
                          onChange={(e) =>
                            update({
                              playtimeMode: e.target.value as OverlayConfig["playtimeMode"],
                            })
                          }
                          className="igt-select px-2 py-0.5 text-[11px]"
                        >
                          <option value="both">{t("overlay.ptBoth")}</option>
                          <option value="today">{t("overlay.ptToday")}</option>
                          <option value="all_time">{t("overlay.ptAllTime")}</option>
                          <option value="off">{t("overlay.ptOff")}</option>
                        </select>
                        <select
                          aria-label={t("overlay.playtimeScope")}
                          value={config.playtimeScope}
                          disabled={config.playtimeMode === "off"}
                          onChange={(e) =>
                            update({
                              playtimeScope: e.target.value as OverlayConfig["playtimeScope"],
                            })
                          }
                          className={`igt-select px-2 py-0.5 text-[11px] ${
                            config.playtimeMode === "off"
                              ? "pointer-events-none opacity-40"
                              : ""
                          }`}
                        >
                          <option value="game">{t("overlay.scopeGame")}</option>
                          <option value="all">{t("overlay.scopeAll")}</option>
                        </select>
                      </div>
                    </div>
                  );
                }

                if (rowKey === "graph") {
                  return (
                    <div key={rowKey} ref={setRowRef} className={rowClassName}>
                      <div className="inline-flex items-center gap-1.5 font-semibold select-none">
                        {gripHandle}
                        <label className="inline-flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={config.showFrametimeGraph}
                            onChange={(e) => update({ showFrametimeGraph: e.target.checked })}
                            className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
                          />
                          <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                            <span
                              className="h-1.5 w-1.5 rounded-full bg-[var(--accent-ink)]"
                              aria-hidden="true"
                            />
                            {t("overlay.graphRow")}
                          </span>
                        </label>
                      </div>
                      <span
                        className={`text-[11px] text-[var(--ink-muted)] transition-opacity ${
                          !config.showFrametimeGraph ? "opacity-40" : ""
                        }`}
                      >
                        {t("overlay.miniGraph")}
                      </span>
                    </div>
                  );
                }

                const row = metricRowMap[rowKey];
                const chipMap = row.chips as Record<
                  string,
                  {
                    label: string;
                    checked: boolean;
                    locked?: boolean;
                    unavailable?: boolean;
                    title?: string;
                    infoTooltip?: string;
                    onChange: (v: boolean) => void;
                  }
                >;

                const verticalShortLabel = (
                  grp: keyof OverlayVerticalGroups,
                  subRow: string[],
                ) => {
                  if (subRow.length > 1) {
                    if (grp === "ram") return "RAM";
                    if (grp === "network") return "Network";
                    if (grp === "bottleneck") return "Bottleneck";
                  }
                  const firstKey = subRow[0] ?? "";
                  const map: Record<string, string> = {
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
                  return map[`${grp}:${firstKey}`] ?? row.label;
                };

                return (
                  <div key={rowKey} ref={setRowRef} className={rowClassName}>
                    <div
                      className={`inline-flex items-center gap-1.5 font-semibold select-none ${
                        activeLayout === "vertical" ? "self-start pt-0.5" : ""
                      }`}
                    >
                      {gripHandle}
                      <label
                        className="inline-flex cursor-pointer items-center gap-1.5"
                        title={"hint" in row ? row.hint : undefined}
                      >
                        <input
                          type="checkbox"
                          checked={row.enabled}
                          onChange={(e) => row.onToggle(e.target.checked)}
                          className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
                        />
                        <span
                          className="inline-flex items-center gap-1.5"
                          style={{ color: row.color }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: row.color }}
                            aria-hidden="true"
                          />
                          {row.label}
                        </span>
                      </label>
                      {"hint" in row && row.hint && <InfoTooltip text={row.hint} />}
                    </div>

                    {activeLayout === "vertical" ? (
                      <div
                        className={`flex flex-col gap-1 transition-opacity ${
                          !row.enabled ? "pointer-events-none opacity-40" : ""
                        }`}
                      >
                        {verticalGroups[rowKey].map((subRow, subIdx) => {
                          const isTargetInto =
                            vDropTarget?.group === rowKey &&
                            vDropTarget.spec.kind === "into" &&
                            vDropTarget.spec.rowIdx === subIdx;
                          const showInsertBefore =
                            vDropTarget?.group === rowKey &&
                            vDropTarget.spec.kind === "between" &&
                            vDropTarget.spec.insertRowIdx === subIdx;
                          const showInsertAfterLast =
                            subIdx === verticalGroups[rowKey].length - 1 &&
                            vDropTarget?.group === rowKey &&
                            vDropTarget.spec.kind === "between" &&
                            vDropTarget.spec.insertRowIdx === verticalGroups[rowKey].length;
                          const autoLbl = verticalShortLabel(rowKey, subRow);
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
                                  subRowRefs.current[`${rowKey}:${subIdx}`] = el;
                                }}
                                className={`flex flex-wrap items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors ${
                                  isTargetInto
                                    ? "bg-[var(--accent-soft)]/55 ring-1 ring-emerald-400/75"
                                    : "bg-[var(--surface-panel)]/55"
                                }`}
                              >
                                <span
                                  className="w-[88px] shrink-0 font-mono text-[10.5px] font-semibold tracking-tight text-[var(--ink-muted)] select-none"
                                  title={t("overlay.verticalSubRowHint")}
                                >
                                  {autoLbl} :
                                </span>
                                <div className="flex flex-wrap gap-1.5">
                                  {subRow.map((chipKey) => {
                                    const chip = chipMap[chipKey];
                                    if (!chip) return null;
                                    const chipUnavailable = Boolean(chip.unavailable);
                                    const isDraggingThisChip =
                                      draggedChip?.group === rowKey && draggedChip?.key === chipKey;
                                    return (
                                      <div
                                        key={chipKey}
                                        ref={(el) => {
                                          chipRefs.current[`v:${rowKey}:${chipKey}`] = el;
                                        }}
                                        onPointerDown={(e) =>
                                          handleVChipPointerDown(rowKey, chipKey, subIdx, e)
                                        }
                                        onPointerMove={(e) =>
                                          handleVChipPointerMove(rowKey, chipKey, e)
                                        }
                                        onPointerUp={(e) =>
                                          handleVChipPointerEnd(rowKey, chipKey, e)
                                        }
                                        onPointerCancel={(e) =>
                                          handleVChipPointerEnd(rowKey, chipKey, e)
                                        }
                                        onClickCapture={(e) => {
                                          if (suppressChipClickRef.current || chip.locked) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                          }
                                        }}
                                        className={`touch-none ${
                                          isDraggingThisChip
                                            ? "relative z-30 rounded-md ring-1 ring-emerald-400/85 shadow-lg"
                                            : "relative z-0"
                                        }`}
                                      >
                                        <MetricChip
                                          label={chip.label}
                                          checked={chip.checked && !chipUnavailable}
                                          disabled={!row.enabled || chipUnavailable}
                                          neutral={rowKey === "cpu" && chipKey === "cores"}
                                          infoTooltip={chip.infoTooltip}
                                          title={
                                            chipUnavailable
                                              ? (chip.title ?? t("overlay.sensorNotDetected"))
                                              : t("overlay.dragChipVerticalHint")
                                          }
                                          onChange={chip.onChange}
                                        />
                                      </div>
                                    );
                                  })}
                                </div>
                                {subRow.length >= MAX_VERTICAL_ROW_ITEMS && (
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
                            subRowRefs.current[`${rowKey}:new`] = el;
                          }}
                          className={`rounded-md border border-dashed px-2 text-[10px] font-medium transition-all ${
                            draggedChip?.group === rowKey
                              ? vDropTarget?.group === rowKey &&
                                vDropTarget.spec.kind === "between" &&
                                vDropTarget.spec.insertRowIdx === verticalGroups[rowKey].length
                                ? "border-emerald-400 bg-[var(--accent-soft)]/70 py-1 text-[var(--accent-ink)]"
                                : "border-[var(--border-strong)] bg-[var(--surface-panel)]/40 py-1 text-[var(--ink-secondary)]"
                              : "h-0 overflow-hidden border-transparent py-0 opacity-0"
                          }`}
                        >
                          + {t("overlay.dropNewRow")}
                        </div>
                      </div>
                    ) : (
                      <div
                        className={`flex flex-wrap gap-1.5 transition-opacity ${
                          !row.enabled ? "pointer-events-none opacity-40" : ""
                        }`}
                      >
                        {metricOrders[rowKey].map((chipKey) => {
                          const chip = chipMap[chipKey];
                          if (!chip) return null;
                          const chipUnavailable = Boolean(chip.unavailable);
                          const isPinnedChip = rowKey === "cpu" && chipKey === "cores";
                          const isDraggingThisChip =
                            draggedChip?.group === rowKey && draggedChip?.key === chipKey;
                          return (
                            <div
                              key={chipKey}
                              ref={(el) => {
                                chipRefs.current[`${rowKey}:${chipKey}`] = el;
                              }}
                              onPointerDown={
                                isPinnedChip
                                  ? undefined
                                  : (e) => handleChipPointerDown(rowKey, chipKey, e)
                              }
                              onPointerMove={
                                isPinnedChip
                                  ? undefined
                                  : (e) => handleChipPointerMove(rowKey, chipKey, e)
                              }
                              onPointerUp={
                                isPinnedChip
                                  ? undefined
                                  : (e) => handleChipPointerEnd(rowKey, chipKey, e)
                              }
                              onPointerCancel={
                                isPinnedChip
                                  ? undefined
                                  : (e) => handleChipPointerEnd(rowKey, chipKey, e)
                              }
                              onClickCapture={(e) => {
                                if (suppressChipClickRef.current) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                }
                              }}
                              className={`${isPinnedChip ? "" : "touch-none"} ${
                                isDraggingThisChip
                                  ? "relative z-20 rounded-md ring-1 ring-emerald-400/80 shadow-md"
                                  : "relative z-0"
                              }`}
                            >
                              <MetricChip
                                label={chip.label}
                                checked={chip.checked && !chipUnavailable}
                                disabled={!row.enabled || chipUnavailable}
                                neutral={isPinnedChip}
                                infoTooltip={chip.infoTooltip}
                                title={
                                  chipUnavailable
                                    ? (chip.title ?? t("overlay.sensorNotDetected"))
                                    : isPinnedChip
                                      ? undefined
                                      : t("overlay.dragChipHint")
                                }
                                onChange={chip.onChange}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              });
            })()}
          </div>

          {showCpuHelperBanner && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-[var(--signal-gpu)]">
                  {perms?.isElevated || perms?.canInstallSensorService
                    ? t("overlay.cpuTempMissingService")
                    : t("overlay.cpuTempMissingPortable")}
                </p>
                {cpuEnableError && (
                  <p className="text-[11px] text-[var(--signal-danger)]">{cpuEnableError}</p>
                )}
              </div>
              {(perms?.isElevated || perms?.canInstallSensorService) && (
                <button
                  type="button"
                  disabled={enablingCpu}
                  onClick={handleEnableCpuTemp}
                  className="igt-btn-primary shrink-0"
                >
                  {perms?.isElevated
                    ? t("systemPerms.enableCpuSimple")
                    : t("systemPerms.enableCpuService")}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Inline Live Preview & Drag Positioning */}
        <InlineOverlayPreview
          config={config}
          hardware={hardware}
          waveTick={waveTick}
          cpuTempUnavailable={cpuTempUnavailable}
          framegenEtwDetected={framegenEtwDetected}
          onShowBackgroundChange={(showBackground) => update({ showBackground })}
          onFontFamilyChange={(fontFamily) => update({ fontFamily })}
          onHudSizeChange={(fontSize) => update({ fontSize })}
          onPositionCommit={(position, offsetX, offsetY) =>
            update({ position, offsetX, offsetY })
          }
          onOffsetChange={(offsetX, offsetY) => update({ offsetX, offsetY })}
        />
      </div>
    </section>
  );
}

function parseVirtualResolution(res?: string): { vw: number; vh: number } {
  if (res) {
    const m = res.match(/(\d+)\s*[x×]\s*(\d+)/i);
    if (m) {
      const w = parseInt(m[1], 10);
      const h = parseInt(m[2], 10);
      if (w >= 800 && h >= 600) return { vw: w, vh: h };
    }
  }
  return { vw: 1920, vh: 1080 };
}

let measureCanvasCtx: CanvasRenderingContext2D | null = null;
function measureCharWidthPx(fontName: string, fontPx: number): number {
  if (typeof document === "undefined") return Math.max(7, Math.round(fontPx * 0.56));
  if (!measureCanvasCtx) {
    measureCanvasCtx = document.createElement("canvas").getContext("2d");
  }
  if (!measureCanvasCtx) return Math.max(7, Math.round(fontPx * 0.56));
  measureCanvasCtx.font = `600 ${fontPx}px "${fontName}", "Segoe UI", sans-serif`;
  return Math.max(7, Math.round(measureCanvasCtx.measureText("0").width));
}

function snapBoxToCorner(
  areaW: number,
  areaH: number,
  x: number,
  y: number,
  boxW: number,
  boxH: number,
): {
  position: OverlayConfig["position"];
  cx: number;
  cy: number;
} {
  const maxX = Math.max(0, areaW - boxW);
  const maxY = Math.max(0, areaH - boxH);
  const cx = Math.max(0, Math.min(maxX, x));
  const cy = Math.max(0, Math.min(maxY, y));
  const rightHalf = cx + boxW / 2 > areaW / 2;
  const bottomHalf = cy + boxH / 2 > areaH / 2;
  const position: OverlayConfig["position"] =
    !rightHalf && !bottomHalf
      ? "top-left"
      : rightHalf && !bottomHalf
        ? "top-right"
        : !rightHalf && bottomHalf
          ? "bottom-left"
          : "bottom-right";
  return { position, cx, cy };
}

function MetricChip({
  label,
  checked,
  disabled = false,
  neutral = false,
  title,
  infoTooltip,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  neutral?: boolean;
  title?: string;
  infoTooltip?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors select-none focus-within:ring-1 focus-within:ring-[var(--accent)] ${disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
        } ${checked
          ? neutral
            ? "border-[var(--border-strong)] bg-[var(--surface-elevated)]/70 text-[var(--ink-primary)]"
            : "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--ink-primary)]"
          : "border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
        }`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="h-3 w-3 shrink-0 accent-emerald-500"
      />
      <span>{label}</span>
      {infoTooltip && <InfoTooltip text={infoTooltip} />}
    </label>
  );
}

function InfoTooltip({ text }: { text: string }) {
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);

  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const maxW = 268;
    const left = Math.max(12, Math.min(window.innerWidth - maxW - 12, r.left + r.width / 2 - maxW / 2));
    const below = r.top < 110;
    const top = below ? r.bottom + 8 : r.top - 8;
    setPos({ left, top, below });
  };

  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={text}
      onMouseEnter={(e) => show(e.currentTarget)}
      onMouseLeave={() => setPos(null)}
      onFocus={(e) => show(e.currentTarget)}
      onBlur={() => setPos(null)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (pos) setPos(null);
        else show(e.currentTarget);
      }}
      className="inline-flex shrink-0 cursor-help items-center text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)]"
    >
      <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
      {pos && (
        <span
          role="tooltip"
          style={{
            left: `${pos.left}px`,
            top: `${pos.top}px`,
            transform: pos.below ? "none" : "translateY(-100%)",
          }}
          className="pointer-events-none fixed z-50 w-[268px] whitespace-normal rounded-lg border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2.5 py-2 text-left text-[11px] font-normal leading-relaxed text-[var(--ink-primary)] shadow-xl"
        >
          {text}
        </span>
      )}
    </span>
  );
}

function cornerLabelKey(position: OverlayConfig["position"]): string {
  switch (position) {
    case "top-right":
      return "overlay.posTopRight";
    case "bottom-left":
      return "overlay.posBottomLeft";
    case "bottom-right":
      return "overlay.posBottomRight";
    default:
      return "overlay.posTopLeft";
  }
}

function InlineOverlayPreview({
  config,
  hardware,
  waveTick,
  cpuTempUnavailable,
  framegenEtwDetected,
  onShowBackgroundChange,
  onFontFamilyChange,
  onHudSizeChange,
  onPositionCommit,
  onOffsetChange,
}: {
  config: OverlayConfig;
  hardware: HardwareInfo | null;
  waveTick: number;
  cpuTempUnavailable: boolean;
  framegenEtwDetected: boolean;
  onShowBackgroundChange: (showBackground: boolean) => void;
  onFontFamilyChange: (fontFamily: string) => void;
  onHudSizeChange: (fontSize: number) => void;
  onPositionCommit: (
    position: OverlayConfig["position"],
    offsetX: number,
    offsetY: number,
  ) => void;
  onOffsetChange: (offsetX: number, offsetY: number) => void;
}) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const hudRef = useRef<HTMLDivElement | null>(null);
  const { vw: virtualW, vh: virtualH } = parseVirtualResolution(hardware?.resolution);
  const [canvasSize, setCanvasSize] = useState({ w: 720, h: Math.round((720 * virtualH) / virtualW) });
  const [nativeHudSize, setNativeHudSize] = useState({ w: 320, h: 140 });
  const [dragPos, setDragPos] = useState<{
    x: number;
    y: number;
    position: OverlayConfig["position"];
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const dragOrigin = useRef<{
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
  } | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      if (canvasRef.current) {
        setCanvasSize({
          w: Math.max(240, canvasRef.current.clientWidth),
          h: Math.max(120, canvasRef.current.clientHeight),
        });
      }
      if (hudRef.current) {
        setNativeHudSize({
          w: Math.max(120, hudRef.current.offsetWidth),
          h: Math.max(36, hudRef.current.offsetHeight),
        });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (canvasRef.current) ro.observe(canvasRef.current);
    if (hudRef.current) ro.observe(hudRef.current);
    return () => ro.disconnect();
  }, [config, hardware, cpuTempUnavailable, framegenEtwDetected]);

  const scaleX = canvasSize.w / virtualW;
  const scaleY = canvasSize.h / virtualH;
  const hudScale = scaleX;
  const scaledHudW = nativeHudSize.w * hudScale;
  const scaledHudH = nativeHudSize.h * hudScale;

  const rawLeft =
    config.position === "top-right" || config.position === "bottom-right"
      ? canvasSize.w - scaledHudW - config.offsetX * scaleX
      : config.offsetX * scaleX;
  const rawTop =
    config.position === "bottom-left" || config.position === "bottom-right"
      ? canvasSize.h - scaledHudH - config.offsetY * scaleY
      : config.offsetY * scaleY;

  const clampedX = Math.max(0, Math.min(Math.max(0, canvasSize.w - scaledHudW), rawLeft));
  const clampedY = Math.max(0, Math.min(Math.max(0, canvasSize.h - scaledHudH), rawTop));

  const renderX = dragPos ? dragPos.x : clampedX;
  const renderY = dragPos ? dragPos.y : clampedY;

  function computeOffsetsFromCanvas(x: number, y: number) {
    const snapped = snapBoxToCorner(canvasSize.w, canvasSize.h, x, y, scaledHudW, scaledHudH);
    const ox =
      snapped.position === "top-right" || snapped.position === "bottom-right"
        ? Math.round((canvasSize.w - (snapped.cx + scaledHudW)) / scaleX)
        : Math.round(snapped.cx / scaleX);
    const oy =
      snapped.position === "bottom-left" || snapped.position === "bottom-right"
        ? Math.round((canvasSize.h - (snapped.cy + scaledHudH)) / scaleY)
        : Math.round(snapped.cy / scaleY);
    return {
      x: snapped.cx,
      y: snapped.cy,
      position: snapped.position,
      offsetX: Math.max(0, ox),
      offsetY: Math.max(0, oy),
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragOrigin.current = {
      startX: e.clientX,
      startY: e.clientY,
      baseX: clampedX,
      baseY: clampedY,
    };
    setDragPos(computeOffsetsFromCanvas(clampedX, clampedY));
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragOrigin.current) return;
    const nextX = dragOrigin.current.baseX + (e.clientX - dragOrigin.current.startX);
    const nextY = dragOrigin.current.baseY + (e.clientY - dragOrigin.current.startY);
    setDragPos(computeOffsetsFromCanvas(nextX, nextY));
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragOrigin.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const final = computeOffsetsFromCanvas(
      dragOrigin.current.baseX + (e.clientX - dragOrigin.current.startX),
      dragOrigin.current.baseY + (e.clientY - dragOrigin.current.startY),
    );
    dragOrigin.current = null;
    setDragPos(null);
    onPositionCommit(final.position, final.offsetX, final.offsetY);
  }

  const cpuLabel =
    config.customCpuLabel.trim() || hardware?.cpuShortName || "CPU";
  const gpuLabel =
    config.customGpuLabel.trim() || hardware?.primaryGpuShortName || "GPU";
  const ramLabel = hardware?.ramShortLabel?.trim() || "RAM";
  const gpuVramText =
    hardware?.primaryGpuVramMb && hardware.primaryGpuVramMb >= 512
      ? `2089/${hardware.primaryGpuVramMb}MB`
      : "4820MB";
  const ramTotalGb =
    hardware?.ramTotalMb && hardware.ramTotalMb > 0
      ? Math.round(hardware.ramTotalMb / 1024)
      : 32;
  const cpuCoresLabel =
    hardware?.cpuCores && hardware?.cpuThreads
      ? `Cores (${hardware.cpuCores}C/${hardware.cpuThreads}T)`
      : "Cores";

  const waveWindow = 28;
  const samples = Array.from({ length: waveWindow }, (_, i) =>
    INLINE_WAVE_MS[(waveTick + i) % INLINE_WAVE_MS.length],
  );
  const curFt = samples[samples.length - 1] ?? 11.1;
  const curFps = Math.round(1000 / curFt);
  const peakFt = Math.max(...samples);
  const low1 = peakFt > 16 ? 73 : 76;
  const low01 = peakFt > 16 ? 59 : 63;

  // Match native Win32 renderer (native_overlay.rs) 1:1 physical pixel geometry:
  // font_px = clamp(10, 24) + 2, line_h = font_px * 1.42, span_gap = max(7, font_px / 2),
  // min_content_w = char_w * 40, plus 13px horizontal padding each side.
  const activeFontName = config.fontFamily || "Segoe UI";
  const isVertical = normalizeOverlayLayout(config.layout) === "vertical";
  const orders = normalizeOverlayMetricOrders(config.metricOrders);
  const vgroups = normalizeOverlayVerticalGroups(config.verticalGroups);
  const nativeFontPx = Math.min(24, Math.max(10, Math.round(config.fontSize || 13))) + 2;
  const nativeLineH = Math.round(nativeFontPx * 1.42);
  const spanGapPx = Math.max(7, Math.floor(nativeFontPx / 2));
  const charW = measureCharWidthPx(activeFontName, nativeFontPx);
  const minCardWidthPx = isVertical
    ? Math.max(196, charW * 22 + 26)
    : Math.max(268, charW * 40 + 26);
  const fontFamily = `"${activeFontName}", "Segoe UI", sans-serif`;

  const showTodayRow = config.playtimeMode === "both" || config.playtimeMode === "today";
  const showAllRow = config.playtimeMode === "both" || config.playtimeMode === "all_time";
  const showDiskRow =
    config.showDisk &&
    (config.showDiskSpeed ||
      config.showDiskTemp ||
      config.showDiskActive ||
      config.showDiskResponse);
  const showNetworkRow = config.showNetwork && (config.showNetDown || config.showNetUp);
  const showBottleneckRow =
    config.showBottleneck && (config.showBottleneckBusy || config.showBottleneckFrametime);
  const showLsfgRow = config.showLsfg && (config.showLsfgFps || config.showLsfgRes);
  const hasHwRows =
    config.showCpu ||
    config.showGpu ||
    config.showRam ||
    showDiskRow ||
    showNetworkRow ||
    showBottleneckRow ||
    showLsfgRow;

  const hasAnyRow =
    hasHwRows ||
    config.showFps ||
    showTodayRow ||
    showAllRow ||
    config.showFrametimeGraph;

  const svgW = 242;
  const svgH = 34;
  const pts = samples
    .map((ms, idx) => {
      const x = (idx / (samples.length - 1)) * svgW;
      const y = svgH - Math.min(1, Math.max(0.05, ms / 24)) * (svgH - 6) - 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const target60Y = (svgH - (16.67 / 24) * (svgH - 6) - 3).toFixed(1);

  const activePosition = dragPos ? dragPos.position : config.position;
  const activeOffsetX = dragPos ? dragPos.offsetX : config.offsetX;
  const activeOffsetY = dragPos ? dragPos.offsetY : config.offsetY;
  const cornerLabel = t(cornerLabelKey(activePosition));
  const dragBadgePos =
    activePosition === "bottom-right" ? "bottom-2.5 left-2.5" : "bottom-2.5 right-2.5";
  const stageMaxWidthPx = Math.round(440 * (virtualW / virtualH));
  const clampedFontSize = Math.min(24, Math.max(10, Math.round(config.fontSize || 13)));

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.deltaY === 0) return;
      e.preventDefault();
      const next = Math.min(24, Math.max(10, clampedFontSize + (e.deltaY < 0 ? 1 : -1)));
      if (next !== clampedFontSize) {
        onHudSizeChange(next);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [clampedFontSize, onHudSizeChange]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="igt-label">{t("overlay.inlinePreview")}</span>
        <div className="flex flex-wrap items-center gap-3">
          <MetricChip
            label={t("overlay.background")}
            checked={config.showBackground}
            onChange={onShowBackgroundChange}
          />
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="overlay-font-family"
              className="text-[11px] font-medium text-[var(--ink-secondary)]"
            >
              {t("overlay.fontFamily")}
            </label>
            <select
              id="overlay-font-family"
              value={config.fontFamily || "Segoe UI"}
              onChange={(e) => onFontFamilyChange(e.target.value)}
              className="igt-select px-2 py-0.5 text-[11px]"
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
          <div className="flex items-center gap-2">
            <label
              htmlFor="overlay-hud-size-slider"
              className="text-[11px] font-medium text-[var(--ink-secondary)]"
            >
              {t("overlay.fontSize")}
            </label>
            <input
              id="overlay-hud-size-slider"
              type="range"
              min={10}
              max={24}
              step={1}
              value={clampedFontSize}
              onChange={(e) => onHudSizeChange(Number(e.target.value))}
              className="h-1.5 w-24 cursor-pointer accent-emerald-500 sm:w-28"
            />
            <span className="w-8 text-right font-mono text-[11px] font-semibold tabular-nums text-[var(--ink-primary)]">
              {clampedFontSize}px
            </span>
          </div>
        </div>
      </div>

      <div className="igt-well overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] bg-[#06090f] p-2.5 sm:p-3.5">
          <div
            ref={canvasRef}
            className="relative mx-auto w-full overflow-hidden rounded border border-white/10 bg-[#090d14] select-none shadow-inner"
            style={{
              aspectRatio: `${virtualW} / ${virtualH}`,
              maxWidth: `${stageMaxWidthPx}px`,
              backgroundImage:
                "linear-gradient(to right, rgba(148,163,184,0.055) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.055) 1px, transparent 1px)",
              backgroundSize: "25% 25%",
            }}
          >
            {/* Center crosshair guide while dragging */}
            {dragPos && (
              <>
                <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-emerald-400/25" />
                <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-emerald-400/25" />
              </>
            )}

            <div
              ref={hudRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{
                left: `${renderX}px`,
                top: `${renderY}px`,
                transform: `scale(${hudScale})`,
                transformOrigin: "top left",
                fontFamily,
                fontSize: `${nativeFontPx}px`,
                lineHeight: `${nativeLineH}px`,
                minWidth: `${minCardWidthPx}px`,
                padding: "10px 13px",
                borderRadius: "10px",
                opacity: Math.min(1, Math.max(0.15, (config.opacity ?? 100) / 100)),
                textShadow: config.showBackground
                  ? undefined
                  : "-1px -1px 0 rgba(0,0,0,0.95), 1px -1px 0 rgba(0,0,0,0.95), -1px 1px 0 rgba(0,0,0,0.95), 1px 1px 0 rgba(0,0,0,0.95), 0 1px 2px rgba(0,0,0,0.95)",
              }}
              className={`absolute w-max whitespace-nowrap cursor-grab transition-shadow active:cursor-grabbing ${config.showBackground
                ? "border border-white/15 bg-[#0d1117]/92 shadow-lg"
                : "border border-dashed border-white/25 bg-transparent"
                } ${dragPos ? "ring-2 ring-emerald-400/70" : "hover:ring-1 hover:ring-white/35"}`}
            >
              {!hasAnyRow ? (
                <span className="text-[13px] text-slate-400">
                  {t("overlay.noMetricsSelected")}
                </span>
              ) : (
                <div
                  className={
                    isVertical
                      ? "grid grid-cols-[minmax(58px,max-content)_auto_max-content] items-baseline gap-x-[8px] tabular-nums"
                      : "grid grid-cols-[minmax(70px,max-content)_max-content] items-baseline gap-x-[15px] tabular-nums"
                  }
                >
                  {(() => {
                    type PreviewEntry = {
                      key: string;
                      shortLabel: string;
                      node: ReactNode;
                      soloNode?: ReactNode;
                      wide?: boolean;
                    };

                    const renderRow = (
                      rowId: string,
                      label: string,
                      labelClass: string,
                      nodes: ReactNode[],
                    ) => (
                      <Fragment key={rowId}>
                        <span className={`font-bold ${labelClass}`}>{label}</span>
                        {isVertical && (
                          <span className="font-bold text-slate-400" aria-hidden="true">
                            :
                          </span>
                        )}
                        <span
                          className="inline-flex items-baseline font-semibold text-slate-100"
                          style={{ columnGap: `${spanGapPx}px` }}
                        >
                          {nodes}
                        </span>
                      </Fragment>
                    );

                    const renderVerticalSubRows = (
                      groupKey: string,
                      primaryLabel: string | null,
                      primaryKey: string | null,
                      labelClass: string,
                      subRows: PreviewEntry[][],
                      multiFallbackLabel?: string,
                    ): ReactNode => {
                      const hasPrimaryKeyRow =
                        primaryKey !== null &&
                        subRows.some((g) => g.some((e) => e.key === primaryKey));
                      const out: ReactNode[] = [];
                      let rowIdx = 0;
                      for (const entries of subRows) {
                        if (entries.length === 0) continue;
                        const first = entries[0];
                        const isPrimary =
                          primaryLabel !== null &&
                          (primaryKey !== null && hasPrimaryKeyRow
                            ? entries.some((e) => e.key === primaryKey)
                            : rowIdx === 0);
                        const useMultiFallback =
                          !isPrimary && entries.length > 1 && multiFallbackLabel !== undefined;
                        const rowLabel = isPrimary
                          ? primaryLabel
                          : useMultiFallback
                            ? multiFallbackLabel
                            : first.shortLabel;
                        const lineNodes: ReactNode[] = [
                          <Fragment key={first.key}>
                            {isPrimary || useMultiFallback
                              ? first.node
                              : (first.soloNode ?? first.node)}
                          </Fragment>,
                        ];
                        for (let i = 1; i < entries.length; i += 1) {
                          lineNodes.push(<Fragment key={entries[i].key}>{entries[i].node}</Fragment>);
                        }
                        out.push(renderRow(`${groupKey}-${rowIdx}`, rowLabel, labelClass, lineNodes));
                        rowIdx += 1;
                      }
                      return <Fragment key={groupKey}>{out}</Fragment>;
                    };

                    const renderGroup = (
                      groupKey: string,
                      primaryLabel: string,
                      labelClass: string,
                      entries: PreviewEntry[],
                    ): ReactNode => {
                      if (entries.length === 0) return null;
                      return renderRow(
                        groupKey,
                        primaryLabel,
                        labelClass,
                        entries.map((e) => <Fragment key={e.key}>{e.node}</Fragment>),
                      );
                    };

                    return getActiveOverlayRowOrder(config).map((rowKey) => {
                      switch (rowKey) {
                        case "cpu": {
                          if (!config.showCpu) return null;
                          const makeCpuEntry = (k: string): PreviewEntry | null => {
                            if (k === "usage" && config.showCpuUsage) {
                              return { key: k, shortLabel: "CPU Usage", node: <span>38%</span> };
                            }
                            if (k === "temp" && config.showCpuTemp && !cpuTempUnavailable) {
                              return {
                                key: k,
                                shortLabel: "CPU Temp",
                                node: <span>54°C</span>,
                              };
                            }
                            if (k === "clock" && config.showCpuClock) {
                              return {
                                key: k,
                                shortLabel: "CPU Clock",
                                node: <span className="text-slate-400">4250MHz</span>,
                              };
                            }
                            if (k === "power" && config.showCpuPower) {
                              return {
                                key: k,
                                shortLabel: "CPU Power",
                                node: <span className="text-[#fbbf24]">58W</span>,
                              };
                            }
                            return null;
                          };
                          const renderCoreRows = (): ReactNode => {
                            if (!config.showCpuCores) return null;
                            const totalCores = Math.max(2, hardware?.cpuCores ?? 6);
                            const hasSmt = (hardware?.cpuThreads ?? totalCores * 2) > totalCores;
                            const perRow = isVertical ? 2 : hasSmt && totalCores > 4 ? 3 : 4;
                            const rowCount = Math.ceil(totalCores / perRow);
                            const coreRows: ReactNode[] = [];
                            for (let rIdx = 0; rIdx < rowCount; rIdx += 1) {
                              const cols: ReactNode[] = [];
                              for (let cIdx = 0; cIdx < perRow; cIdx += 1) {
                                const coreNum = rIdx * perRow + cIdx + 1;
                                if (coreNum > totalCores) break;
                                const a = 12 + ((coreNum * 13) % 48);
                                const b = 8 + ((coreNum * 11) % 36);
                                cols.push(
                                  <span key={`c-${coreNum}`}>
                                    {hasSmt ? `C${coreNum}: ${a}/${b}%` : `C${coreNum}: ${a}%`}
                                  </span>,
                                );
                              }
                              coreRows.push(
                                <Fragment key={`cpu-cores-${rIdx}`}>
                                  <span className="font-bold text-[#38bdf8]">
                                    {rIdx === 0 ? (isVertical ? "CPU Cores" : cpuCoresLabel) : ""}
                                  </span>
                                  {isVertical && (
                                    <span className="font-bold text-slate-400" aria-hidden="true">
                                      {rIdx === 0 ? ":" : ""}
                                    </span>
                                  )}
                                  <span
                                    className="grid font-semibold text-slate-300"
                                    style={{
                                      gridTemplateColumns: `repeat(${perRow}, minmax(0, max-content))`,
                                      columnGap: `${spanGapPx + 4}px`,
                                    }}
                                  >
                                    {cols}
                                  </span>
                                </Fragment>,
                              );
                            }
                            return <Fragment key="cpu-cores">{coreRows}</Fragment>;
                          };

                          if (isVertical) {
                            const hasUsageRow =
                              config.showCpuUsage &&
                              vgroups.cpu.some((r) =>
                                r.some((k) => k === "usage" && makeCpuEntry(k) !== null),
                              );
                            let cpuRowIdx = 0;
                            const out: ReactNode[] = [];
                            vgroups.cpu.forEach((r, subIdx) => {
                              const hasCores = r.includes("cores");
                              const entries = r
                                .filter((k) => k !== "cores")
                                .map(makeCpuEntry)
                                .filter((x): x is PreviewEntry => x !== null);
                              if (entries.length > 0) {
                                const first = entries[0];
                                const isPrimary = hasUsageRow
                                  ? entries.some((e) => e.key === "usage")
                                  : cpuRowIdx === 0;
                                const rowLabel = isPrimary ? cpuLabel : first.shortLabel;
                                out.push(
                                  renderRow(
                                    `cpu-v-${subIdx}`,
                                    rowLabel,
                                    "text-[#38bdf8]",
                                    entries.map((e) => <Fragment key={e.key}>{e.node}</Fragment>),
                                  ),
                                );
                                cpuRowIdx += 1;
                              }
                              if (hasCores) {
                                out.push(
                                  <Fragment key={`cpu-v-cores-${subIdx}`}>
                                    {renderCoreRows()}
                                  </Fragment>,
                                );
                              }
                            });
                            return <Fragment key="cpu">{out}</Fragment>;
                          }

                          return (
                            <Fragment key="cpu">
                              {renderGroup(
                                "cpu",
                                cpuLabel,
                                "text-[#38bdf8]",
                                orders.cpu
                                  .map(makeCpuEntry)
                                  .filter((x): x is PreviewEntry => x !== null),
                              )}
                              {renderCoreRows()}
                            </Fragment>
                          );
                        }
                        case "gpu": {
                          if (!config.showGpu) return null;
                          const makeGpuEntry = (k: string): PreviewEntry | null => {
                            if (k === "usage" && config.showGpuUsage) {
                              return { key: k, shortLabel: "GPU Usage", node: <span>96%</span> };
                            }
                            if (k === "temp" && config.showGpuTemp) {
                              return { key: k, shortLabel: "GPU Temp", node: <span>66°C</span> };
                            }
                            if (k === "vram" && config.showGpuVram) {
                              return { key: k, shortLabel: "VRAM", node: <span>{gpuVramText}</span> };
                            }
                            if (k === "clock" && config.showGpuClock) {
                              return {
                                key: k,
                                shortLabel: "GPU Clock",
                                node: <span className="text-slate-400">1890MHz</span>,
                              };
                            }
                            if (k === "power" && config.showGpuPower) {
                              return {
                                key: k,
                                shortLabel: "GPU Power",
                                node: <span className="text-[#fbbf24]">114W</span>,
                              };
                            }
                            return null;
                          };
                          return isVertical
                            ? renderVerticalSubRows(
                                "gpu",
                                gpuLabel,
                                "usage",
                                "text-[#f59e0b]",
                                vgroups.gpu.map((r) =>
                                  r
                                    .map(makeGpuEntry)
                                    .filter((x): x is PreviewEntry => x !== null),
                                ),
                              )
                            : renderGroup(
                                "gpu",
                                gpuLabel,
                                "text-[#f59e0b]",
                                orders.gpu
                                  .map(makeGpuEntry)
                                  .filter((x): x is PreviewEntry => x !== null),
                              );
                        }
                        case "ram": {
                          if (!config.showRam) return null;
                          const makeRamEntry = (k: string): PreviewEntry | null => {
                            if (k === "game" && config.showRamGame) {
                              return { key: k, shortLabel: "Game RAM", node: <span>1086MB</span> };
                            }
                            if (k === "system" && config.showRamSystem) {
                              return {
                                key: k,
                                shortLabel: "Sys RAM",
                                node: (
                                  <span className="text-slate-400">
                                    {config.showRamGame
                                      ? `(11.8/${ramTotalGb}GB)`
                                      : `11.8/${ramTotalGb}GB`}
                                  </span>
                                ),
                                soloNode: <span>{`11.8/${ramTotalGb}GB`}</span>,
                              };
                            }
                            return null;
                          };
                          return isVertical
                            ? renderVerticalSubRows(
                                "ram",
                                null,
                                null,
                                "text-[#a78bfa]",
                                vgroups.ram.map((r) =>
                                  r
                                    .map(makeRamEntry)
                                    .filter((x): x is PreviewEntry => x !== null),
                                ),
                                ramLabel,
                              )
                            : renderGroup(
                                "ram",
                                ramLabel,
                                "text-[#a78bfa]",
                                orders.ram
                                  .map(makeRamEntry)
                                  .filter((x): x is PreviewEntry => x !== null),
                              );
                        }
                        case "disk": {
                          if (!showDiskRow) return null;
                          const makeDiskEntry = (k: string): PreviewEntry | null => {
                            if (k === "speed" && config.showDiskSpeed) {
                              return {
                                key: k,
                                shortLabel: "Disk I/O",
                                node: (
                                  <>
                                    <span>R 45.2MB/s</span>
                                    <span>W 10.9MB/s</span>
                                  </>
                                ),
                              };
                            }
                            if (k === "temp" && config.showDiskTemp) {
                              return {
                                key: k,
                                shortLabel: "Disk Temp",
                                node: <span>42°C</span>,
                              };
                            }
                            if (k === "active" && config.showDiskActive) {
                              return {
                                key: k,
                                shortLabel: "Disk Active",
                                node: <span className="text-slate-400">29%</span>,
                              };
                            }
                            if (k === "response" && config.showDiskResponse) {
                              return {
                                key: k,
                                shortLabel: "Disk Lat",
                                node: <span className="text-slate-400">12ms</span>,
                              };
                            }
                            return null;
                          };
                          return isVertical
                            ? renderVerticalSubRows(
                                "disk",
                                "Disk D: SSD",
                                "speed",
                                "text-[#2dd4bf]",
                                vgroups.disk.map((r) =>
                                  r
                                    .map(makeDiskEntry)
                                    .filter((x): x is PreviewEntry => x !== null),
                                ),
                              )
                            : renderGroup(
                                "disk",
                                "Disk D: SSD",
                                "text-[#2dd4bf]",
                                orders.disk
                                  .map(makeDiskEntry)
                                  .filter((x): x is PreviewEntry => x !== null),
                              );
                        }
                        case "network": {
                          if (!showNetworkRow) return null;
                          const makeNetEntry = (k: string): PreviewEntry | null => {
                            if (k === "down" && config.showNetDown) {
                              return {
                                key: k,
                                shortLabel: "Download",
                                node: <span>↓ 1.4MB/s</span>,
                              };
                            }
                            if (k === "up" && config.showNetUp) {
                              return {
                                key: k,
                                shortLabel: "Upload",
                                node: <span className="text-slate-400">↑ 240KB/s</span>,
                              };
                            }
                            return null;
                          };
                          return isVertical
                            ? renderVerticalSubRows(
                                "network",
                                null,
                                null,
                                "text-[#60a5fa]",
                                vgroups.network.map((r) =>
                                  r
                                    .map(makeNetEntry)
                                    .filter((x): x is PreviewEntry => x !== null),
                                ),
                                "Network",
                              )
                            : renderGroup(
                                "network",
                                "Network",
                                "text-[#60a5fa]",
                                orders.network
                                  .map(makeNetEntry)
                                  .filter((x): x is PreviewEntry => x !== null),
                              );
                        }
                        case "fps": {
                          if (!config.showFps) return null;
                          const makeFpsEntry = (k: string): PreviewEntry | null => {
                            if (k === "fps") {
                              return {
                                key: "fps",
                                shortLabel: "FPS",
                                node: (
                                  <>
                                    <span className="font-bold text-[#38bdf8]">D3D12</span>
                                    <span className="font-bold text-[#34d399]">{curFps} FPS</span>
                                  </>
                                ),
                              };
                            }
                            if (k === "framegen" && config.showFpsFramegen && framegenEtwDetected) {
                              const baseSample = Math.round(curFps / 2);
                              return {
                                key: "framegen",
                                shortLabel: "FrameGen",
                                node: (
                                  <>
                                    <span className="font-bold text-[#67e8f9]">DLSS</span>
                                    <span className="font-bold text-[#34d399]">
                                      {baseSample}→{curFps}
                                    </span>
                                  </>
                                ),
                                soloNode: (
                                  <>
                                    <span className="font-bold text-[#67e8f9]">DLSS</span>
                                    <span className="font-bold text-[#34d399]">
                                      {baseSample}→{curFps} FPS
                                    </span>
                                  </>
                                ),
                              };
                            }
                            if (k === "avg" && config.showFpsAvg) {
                              return {
                                key: k,
                                shortLabel: "Avg FPS",
                                node: <span className="text-[#6ee7b7]">88(Avg)</span>,
                                soloNode: <span className="text-[#6ee7b7]">88 FPS</span>,
                              };
                            }
                            if (k === "low1" && config.showFpsLow1) {
                              return {
                                key: k,
                                shortLabel: "1% Low",
                                node: <span className="text-[#fbbf24]">{low1}(1%)</span>,
                                soloNode: <span className="text-[#fbbf24]">{low1} FPS</span>,
                              };
                            }
                            if (k === "low01" && config.showFpsLow01) {
                              return {
                                key: k,
                                shortLabel: "0.1% Low",
                                node: <span className="text-[#fb923c]">{low01}(0.1%)</span>,
                                soloNode: <span className="text-[#fb923c]">{low01} FPS</span>,
                              };
                            }
                            if (k === "frametime" && config.showFpsFrametime) {
                              return {
                                key: k,
                                shortLabel: "Frametime",
                                node: <span className="text-slate-400">{curFt.toFixed(1)}ms</span>,
                              };
                            }
                            if (k === "latency" && config.showFpsLatency) {
                              return {
                                key: k,
                                shortLabel: "Latency",
                                node: <span className="text-[#38bdf8]">18.2ms(Lat)</span>,
                                soloNode: <span className="text-[#38bdf8]">18.2ms</span>,
                              };
                            }
                            return null;
                          };
                          const gameLbl =
                            config.playtimeScope === "all" ? "All Games" : "Sample Game";
                          return isVertical
                            ? renderVerticalSubRows(
                                "fps",
                                gameLbl,
                                "fps",
                                "text-slate-100",
                                vgroups.fps.map((r) =>
                                  r
                                    .map(makeFpsEntry)
                                    .filter((x): x is PreviewEntry => x !== null),
                                ),
                              )
                            : renderGroup(
                                "fps",
                                gameLbl,
                                "text-slate-100",
                                (["fps", ...orders.fps] as string[])
                                  .map(makeFpsEntry)
                                  .filter((x): x is PreviewEntry => x !== null),
                              );
                        }
                        case "bottleneck": {
                          if (!showBottleneckRow) return null;
                          const previewBusyMs = 10.2;
                          const bnRatio = curFt > 0.1 ? previewBusyMs / curFt : 1;
                          const bnStatus =
                            bnRatio >= 0.9
                              ? { label: "GPU Bound", cls: "font-bold text-[#34d399]" }
                              : bnRatio >= 0.78
                                ? { label: "Balanced", cls: "font-bold text-[#fbbf24]" }
                                : { label: "CPU Bound", cls: "font-bold text-[#f87171]" };
                          const pairNodes = [
                            <span key="st" className={bnStatus.cls}>
                              {bnStatus.label}
                            </span>,
                            <span key="ms">
                              {previewBusyMs.toFixed(1)}/{curFt.toFixed(1)}ms
                            </span>,
                          ];
                          const busyNodes = [
                            <span key="st" className={bnStatus.cls}>
                              {bnStatus.label}
                            </span>,
                            <span key="ms">{previewBusyMs.toFixed(1)}ms</span>,
                          ];
                          const ftNodes = [<span key="ms">{curFt.toFixed(1)}ms</span>];

                          if (isVertical) {
                            const out: ReactNode[] = [];
                            vgroups.bottleneck.forEach((r, idx) => {
                              const hasBusy = config.showBottleneckBusy && r.includes("busy");
                              const hasFt =
                                config.showBottleneckFrametime && r.includes("frametime");
                              if (hasBusy && hasFt) {
                                out.push(
                                  renderRow(`bn-${idx}`, "Bottleneck", "text-[#fb923c]", pairNodes),
                                );
                              } else if (hasBusy) {
                                out.push(
                                  renderRow(`bn-${idx}`, "GPU Busy", "text-[#fb923c]", busyNodes),
                                );
                              } else if (hasFt) {
                                out.push(
                                  renderRow(`bn-${idx}`, "Frametime", "text-[#fb923c]", ftNodes),
                                );
                              }
                            });
                            return <Fragment key="bottleneck">{out}</Fragment>;
                          }

                          const hNodes =
                            config.showBottleneckBusy && config.showBottleneckFrametime
                              ? pairNodes
                              : config.showBottleneckBusy
                                ? busyNodes
                                : config.showBottleneckFrametime
                                  ? ftNodes
                                  : [];
                          return hNodes.length > 0
                            ? renderRow("bottleneck", "Bottleneck", "text-[#fb923c]", hNodes)
                            : null;
                        }
                        case "lsfg": {
                          if (!showLsfgRow) return null;
                          const makeLsfgEntry = (k: string): PreviewEntry | null => {
                            if (k === "fps" && config.showLsfgFps) {
                              return {
                                key: "fps",
                                shortLabel: "LSFG FPS",
                                node: (
                                  <>
                                    <span className="font-bold text-[#34d399]">60→120 FPS</span>
                                    <span className="font-bold text-[#f472b6]">2x</span>
                                  </>
                                ),
                              };
                            }
                            if (k === "res" && config.showLsfgRes) {
                              return {
                                key: "res",
                                shortLabel: "LSFG Res",
                                node: <span>720p→1080p</span>,
                              };
                            }
                            return null;
                          };
                          return isVertical
                            ? renderVerticalSubRows(
                                "lsfg",
                                "LSFG",
                                "fps",
                                "text-[#f472b6]",
                                vgroups.lsfg.map((r) =>
                                  r
                                    .map(makeLsfgEntry)
                                    .filter((x): x is PreviewEntry => x !== null),
                                ),
                              )
                            : renderGroup(
                                "lsfg",
                                "LSFG",
                                "text-[#f472b6]",
                                orders.lsfg
                                  .map(makeLsfgEntry)
                                  .filter((x): x is PreviewEntry => x !== null),
                              );
                        }
                        case "playtime":
                          return showTodayRow || showAllRow ? (
                            <Fragment key="playtime">
                              {showTodayRow &&
                                renderRow("pt-today", "Today", "text-slate-400", [
                                  <span key="v">10M 41S</span>,
                                ])}
                              {showAllRow &&
                                renderRow("pt-all", "All Time", "text-slate-400", [
                                  <span key="v">1H 39M 53S</span>,
                                ])}
                            </Fragment>
                          ) : null;
                        case "graph":
                          return config.showFrametimeGraph ? (
                            <div
                              key="graph"
                              className={isVertical ? "col-span-3 py-[4px]" : "col-span-2 py-[4px]"}
                            >
                              <svg
                                viewBox={`0 0 ${svgW} ${svgH}`}
                                className="h-[34px] w-full rounded border border-white/10 bg-[#070a10]/80"
                                preserveAspectRatio="none"
                                aria-hidden="true"
                              >
                                <line
                                  x1="0"
                                  y1={target60Y}
                                  x2={svgW}
                                  y2={target60Y}
                                  stroke="rgba(148,163,184,0.28)"
                                  strokeDasharray="4 4"
                                  strokeWidth="1"
                                />
                                <polyline
                                  fill="none"
                                  stroke="#34d399"
                                  strokeWidth="1.5"
                                  strokeLinejoin="round"
                                  points={pts}
                                />
                              </svg>
                            </div>
                          ) : null;
                      }
                    });
                  })()}
                </div>
              )}
            </div>

            {dragPos && (
              <div
                className={`pointer-events-none absolute ${dragBadgePos} rounded border border-emerald-400/35 bg-black/80 px-2 py-0.5 font-mono text-[10px] text-emerald-300`}
              >
                {cornerLabel} · X {dragPos.offsetX}px · Y {dragPos.offsetY}px
              </div>
            )}
          </div>
        </div>

        <div className="space-y-2 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1 text-[11px]">
              <span className="font-medium text-[var(--ink-primary)]">{cornerLabel}</span>
              <span className="text-[var(--ink-muted)]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono text-[10.5px] text-[var(--ink-secondary)]">
                {virtualW}×{virtualH}
              </span>
              <span className="text-[var(--ink-muted)]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono text-[10.5px] text-[var(--ink-secondary)]">
                HUD {Math.round(nativeHudSize.w)}×{Math.round(nativeHudSize.h)}px
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-[var(--ink-secondary)]">
              <label className="flex items-center gap-1">
                <span className="font-mono text-[10.5px] font-semibold">X</span>
                <input
                  type="number"
                  min={0}
                  max={virtualW}
                  value={activeOffsetX}
                  onChange={(e) =>
                    onOffsetChange(
                      Math.max(0, Math.round(Number(e.target.value) || 0)),
                      config.offsetY,
                    )
                  }
                  className="igt-input w-14 px-1.5 py-0.5 text-right font-mono text-[11px]"
                />
              </label>
              <label className="flex items-center gap-1">
                <span className="font-mono text-[10.5px] font-semibold">Y</span>
                <input
                  type="number"
                  min={0}
                  max={virtualH}
                  value={activeOffsetY}
                  onChange={(e) =>
                    onOffsetChange(
                      config.offsetX,
                      Math.max(0, Math.round(Number(e.target.value) || 0)),
                    )
                  }
                  className="igt-input w-14 px-1.5 py-0.5 text-right font-mono text-[11px]"
                />
              </label>
              <button
                type="button"
                onClick={() => onOffsetChange(16, 16)}
                className="igt-btn-secondary !px-2 !py-1 text-[11px]"
                title={`${t("overlay.resetPosition")} (16, 16)`}
              >
                <RotateCcw className="h-3 w-3" />
                {t("overlay.resetPosition")}
              </button>
            </div>
          </div>

          <div className="border-t border-[var(--border-subtle)] pt-2 text-[11px] leading-snug text-[var(--ink-secondary)]">
            <ShortcutText text={t("overlay.inlineDragHint")} />
          </div>
        </div>
      </div>
    </div>
  );
}
