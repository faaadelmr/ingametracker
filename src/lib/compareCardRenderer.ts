import { BenchmarkRecord, BenchmarkSamplePoint } from "./tauri";
import { RUN_ACCENT_COLORS, RUN_BADGES } from "./compareVideoRenderer";

export interface CompareCardRunItem {
  bench: BenchmarkRecord;
  label: string;
  samples: BenchmarkSamplePoint[];
}

export interface CompareCardInput {
  runs: CompareCardRunItem[];
  bannerTitle?: string;
  bannerSubtitle?: string;
}

function fmt1(v: number | null | undefined): string {
  return v != null && Number.isFinite(v) ? v.toFixed(1) : "--";
}

function fmt0(v: number | null | undefined, suffix = ""): string {
  return v != null && Number.isFinite(v) ? `${Math.round(v)}${suffix}` : "--";
}

function deltaText(
  base: number | null | undefined,
  target: number | null | undefined,
  higherIsBetter: boolean,
): { text: string; color: string } {
  if (
    base == null ||
    target == null ||
    !Number.isFinite(base) ||
    !Number.isFinite(target) ||
    Math.abs(base) < 0.001
  ) {
    return { text: "", color: "#64748b" };
  }
  const pct = ((target - base) / Math.abs(base)) * 100;
  if (Math.abs(pct) < 0.1) return { text: "0%", color: "#94a3b8" };
  const sign = pct > 0 ? "+" : "";
  const good = higherIsBetter ? pct > 0 : pct < 0;
  return {
    text: `${sign}${pct.toFixed(1)}%`,
    color: good ? "#34d399" : "#f87171",
  };
}

function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Renders a 1600×900 Carbon Graphite Benchmark Comparison PNG supporting 2–4 runs.
 */
export function renderComparisonShareCardPng(input: CompareCardInput): string | null {
  const { runs, bannerTitle, bannerSubtitle } = input;
  if (runs.length < 2) return null;

  const W = 1600;
  const H = 900;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#0b0f17");
  bg.addColorStop(1, "#111827");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, W - 48, H - 48);

  // Header
  ctx.fillStyle = "#10b981";
  ctx.font = '700 16px "IBM Plex Mono", Consolas, monospace';
  ctx.fillText("IN GAME TRACKER · BENCHMARK COMPARISON", 56, 66);

  if (bannerTitle) {
    ctx.fillStyle = "#f8fafc";
    ctx.font = '700 22px "Segoe UI", Inter, sans-serif';
    ctx.textAlign = "right";
    ctx.fillText(bannerTitle, W - 56, 64, 640);
    if (bannerSubtitle) {
      ctx.fillStyle = "#94a3b8";
      ctx.font = '500 13px "IBM Plex Mono", Consolas, monospace';
      ctx.fillText(bannerSubtitle, W - 56, 84, 640);
    }
    ctx.textAlign = "left";
  }

  // Run Pills (2–4 evenly spaced)
  const pillGap = 16;
  const totalPillW = W - 112;
  const pillW = Math.floor((totalPillW - pillGap * (runs.length - 1)) / runs.length);
  runs.forEach((item, idx) => {
    const px = 56 + idx * (pillW + pillGap);
    const color = RUN_ACCENT_COLORS[idx] ?? "#10b981";
    const badge = RUN_BADGES[idx] ?? `${idx + 1}`;
    fillRoundRect(ctx, px, 96, pillW, 74, 12);
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = '700 13px "IBM Plex Mono", Consolas, monospace';
    ctx.fillText(idx === 0 ? `${badge} · BASELINE` : `${badge} · COMPARE`, px + 18, 120);

    ctx.fillStyle = "#f8fafc";
    ctx.font = '700 19px "Segoe UI", Inter, sans-serif';
    ctx.fillText(item.label, px + 18, 149, pillW - 36);
  });

  // KPI Table
  const tableX = 56;
  const tableY = 192;
  const tableW = W - 112;
  const rowH = 38;

  type MetricSpec = {
    label: string;
    higherIsBetter: boolean;
    val: (b: BenchmarkRecord) => number | null | undefined;
    fmt: (b: BenchmarkRecord) => string;
  };

  const metrics: MetricSpec[] = [
    { label: "Avg FPS", higherIsBetter: true, val: (b) => b.fpsAvg, fmt: (b) => fmt1(b.fpsAvg) },
    { label: "1% Low FPS", higherIsBetter: true, val: (b) => b.fpsLow1, fmt: (b) => fmt1(b.fpsLow1) },
    { label: "0.1% Low FPS", higherIsBetter: true, val: (b) => b.fpsLow01, fmt: (b) => fmt1(b.fpsLow01) },
    {
      label: "Avg Frametime",
      higherIsBetter: false,
      val: (b) => b.frametimeAvgMs,
      fmt: (b) => (b.frametimeAvgMs != null ? `${fmt1(b.frametimeAvgMs)} ms` : "--"),
    },
    { label: "GPU Temp Max", higherIsBetter: false, val: (b) => b.gpuTempMax, fmt: (b) => fmt0(b.gpuTempMax, "°C") },
    {
      label: "GPU Power Avg",
      higherIsBetter: false,
      val: (b) => b.gpuPowerAvg,
      fmt: (b) => (b.gpuPowerAvg != null ? `${fmt1(b.gpuPowerAvg)} W` : "--"),
    },
    { label: "CPU Temp Max", higherIsBetter: false, val: (b) => b.cpuTempMax, fmt: (b) => fmt0(b.cpuTempMax, "°C") },
    { label: "VRAM Peak", higherIsBetter: false, val: (b) => b.vramMaxMb, fmt: (b) => fmt0(b.vramMaxMb, " MB") },
    { label: "Game RAM Peak", higherIsBetter: false, val: (b) => b.gameRamMaxMb, fmt: (b) => fmt0(b.gameRamMaxMb, " MB") },
  ];

  fillRoundRect(ctx, tableX, tableY, tableW, rowH * (metrics.length + 1), 12);
  ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const metricColW = 280;
  const runColW = (tableW - metricColW - 24) / runs.length;

  ctx.fillStyle = "#94a3b8";
  ctx.font = '700 13px "IBM Plex Mono", Consolas, monospace';
  ctx.fillText("METRIC", tableX + 20, tableY + 24);
  ctx.textAlign = "right";
  runs.forEach((item, idx) => {
    const colRight = tableX + metricColW + (idx + 1) * runColW;
    ctx.fillStyle = RUN_ACCENT_COLORS[idx] ?? "#10b981";
    ctx.fillText(item.label.slice(0, 22), colRight, tableY + 24, runColW - 14);
  });
  ctx.textAlign = "left";

  const baseBench = runs[0].bench;
  metrics.forEach((m, rIdx) => {
    const ry = tableY + rowH * (rIdx + 1);
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.beginPath();
    ctx.moveTo(tableX, ry);
    ctx.lineTo(tableX + tableW, ry);
    ctx.stroke();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = '600 14px "Segoe UI", Inter, sans-serif';
    ctx.fillText(m.label, tableX + 20, ry + 24);

    ctx.textAlign = "right";
    runs.forEach((item, cIdx) => {
      const colRight = tableX + metricColW + (cIdx + 1) * runColW;
      const valText = m.fmt(item.bench);
      if (cIdx === 0) {
        ctx.fillStyle = "#f8fafc";
        ctx.font = '600 15px "IBM Plex Mono", Consolas, monospace';
        ctx.fillText(valText, colRight, ry + 24);
      } else {
        const d = deltaText(m.val(baseBench), m.val(item.bench), m.higherIsBetter);
        ctx.fillStyle = "#f8fafc";
        ctx.font = '600 15px "IBM Plex Mono", Consolas, monospace';
        const dW = d.text ? ctx.measureText(` (${d.text})`).width : 0;
        ctx.fillText(valText, colRight - dW, ry + 24);
        if (d.text) {
          ctx.fillStyle = d.color;
          ctx.font = '700 13px "IBM Plex Mono", Consolas, monospace';
          ctx.fillText(` (${d.text})`, colRight, ry + 24);
        }
      }
    });
    ctx.textAlign = "left";
  });

  // Multi-series FPS Timeline Chart
  const chartX = 56;
  const chartY = 596;
  const chartW = W - 112;
  const chartH = 248;

  fillRoundRect(ctx, chartX, chartY, chartW, chartH, 12);
  ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.stroke();

  ctx.fillStyle = "#94a3b8";
  ctx.font = '700 13px "IBM Plex Mono", Consolas, monospace';
  ctx.fillText("FPS TIMELINE", chartX + 20, chartY + 26);

  const allFps = runs.flatMap((r) =>
    r.samples.map((s) => s.fps).filter((v): v is number => v != null && Number.isFinite(v)),
  );
  if (allFps.length >= 2) {
    const maxFps = Math.max(60, Math.ceil(Math.max(...allFps) / 20) * 20);
    const maxT = Math.max(
      1,
      ...runs.map((r) => r.samples[r.samples.length - 1]?.t ?? 0),
    );
    const gx = chartX + 64;
    const gy = chartY + 42;
    const gw = chartW - 88;
    const gh = chartH - 68;

    for (let i = 0; i <= 4; i += 1) {
      const y = gy + (gh * i) / 4;
      const val = Math.round(maxFps * (1 - i / 4));
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.beginPath();
      ctx.moveTo(gx, y);
      ctx.lineTo(gx + gw, y);
      ctx.stroke();
      ctx.fillStyle = "#64748b";
      ctx.font = '500 11px "IBM Plex Mono", Consolas, monospace';
      ctx.textAlign = "right";
      ctx.fillText(`${val}`, gx - 10, y + 4);
    }
    ctx.textAlign = "left";

    runs.forEach((item, idx) => {
      const pts = item.samples.filter((s) => s.fps != null);
      if (pts.length < 2) return;
      ctx.beginPath();
      ctx.strokeStyle = RUN_ACCENT_COLORS[idx] ?? "#10b981";
      ctx.lineWidth = 2.6;
      pts.forEach((s, i) => {
        const px = gx + (s.t / maxT) * gw;
        const py = gy + gh - Math.min(1, (s.fps as number) / maxFps) * gh;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    });
  }

  return canvas.toDataURL("image/png");
}
