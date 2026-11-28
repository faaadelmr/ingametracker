import {
  BenchmarkRecord,
  BenchmarkSamplePoint,
  fetchImageDataUrl,
  HardwareInfo,
} from "./tauri";

const FONT_SANS = "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif";
const FONT_MONO = "'IBM Plex Mono', 'Consolas', monospace";

// Carbon Graphite Precision Telemetry Instrument tokens (aligned with src/index.css)
const PALETTE = {
  bgTop: "#090C11",
  bgBottom: "#0D1118",
  surface: "#11161F",
  surfaceElevated: "#151B26",
  well: "#0B0E14",
  border: "rgba(226, 232, 240, 0.10)",
  borderStrong: "rgba(226, 232, 240, 0.18)",
  hairline: "rgba(226, 232, 240, 0.08)",
  inkPrimary: "#F1F5F9",
  inkSecondary: "#94A3B8",
  inkMuted: "#64748B",
  fps: "#34D399",
  fpsStroke: "#10B981",
  low1: "#F59E0B",
  low01: "#FB923C",
  cpu: "#38BDF8",
  gpu: "#F59E0B",
  vram: "#A78BFA",
  ram: "#22D3EE",
} as const;

export function fmt1(v: number | null | undefined, suffix = ""): string {
  return v != null && Number.isFinite(v) ? `${v.toFixed(1)}${suffix}` : "--";
}

export function fmt0(v: number | null | undefined, suffix = ""): string {
  return v != null && Number.isFinite(v) ? `${Math.round(v)}${suffix}` : "--";
}

function formatTotalRamGb(ramTotalMb: number | null | undefined): string | null {
  if (!ramTotalMb || ramTotalMb < 512) return null;
  const gb = Math.round(ramTotalMb / 1024);
  return `${gb} GB`;
}

export function formatVramUsage(
  vramUsedMb: number | null | undefined,
  hardware: HardwareInfo | null | undefined,
): { text: string; pct: number | null; totalMb: number | null } {
  if (vramUsedMb == null || !Number.isFinite(vramUsedMb)) {
    return { text: "--", pct: null, totalMb: null };
  }
  const used = Math.round(vramUsedMb);
  const total = hardware?.primaryGpuVramMb ?? 0;
  if (total >= 512 && used <= total * 1.2) {
    const pct = Math.min(100, Math.round((used / total) * 100));
    return { text: `${used} / ${total} MB`, pct, totalMb: total };
  }
  return { text: `${used} MB`, pct: null, totalMb: null };
}

export function resolveSysRamMaxMb(
  b: BenchmarkRecord,
  samples: BenchmarkSamplePoint[],
): number | null {
  if (b.sysRamMaxMb != null && Number.isFinite(b.sysRamMaxMb)) {
    return b.sysRamMaxMb;
  }
  let maxVal: number | null = null;
  for (const s of samples) {
    if (s.sysRamMb != null && Number.isFinite(s.sysRamMb)) {
      maxVal = maxVal == null ? s.sysRamMb : Math.max(maxVal, s.sysRamMb);
    }
  }
  return maxVal;
}

export function formatRamPeakDisplay(
  gameRamMaxMb: number | null | undefined,
  sysRamMaxMb: number | null | undefined,
  hardware: HardwareInfo | null | undefined,
): {
  primaryText: string;
  sysLine: string;
  pct: number | null;
} {
  const totalMb = hardware?.ramTotalMb ?? 0;
  const totalGb = totalMb >= 512 ? Math.round(totalMb / 1024) : null;
  const gameText =
    gameRamMaxMb != null && Number.isFinite(gameRamMaxMb)
      ? `${Math.round(gameRamMaxMb)} MB`
      : "--";

  if (sysRamMaxMb != null && Number.isFinite(sysRamMaxMb)) {
    const usedGb = (sysRamMaxMb / 1024).toFixed(1);
    if (totalGb) {
      const pct = Math.min(100, Math.round((sysRamMaxMb / totalMb) * 100));
      return {
        primaryText: gameText,
        sysLine: `Sys ${usedGb} / ${totalGb} GB (${pct}%)`,
        pct,
      };
    }
    return {
      primaryText: gameText,
      sysLine: `Sys ${usedGb} GB`,
      pct: null,
    };
  }

  if (totalGb) {
    return {
      primaryText: gameText,
      sysLine: `Sys -- / ${totalGb} GB`,
      pct: null,
    };
  }
  return {
    primaryText: gameText,
    sysLine: "Game Process Memory",
    pct: null,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let out = text;
  while (ctx.measureText(`${out}…`).width > maxW && out.length > 3) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

const SHARE_CARD_SCALE = 2;

function createHiDpiCanvas(
  logicalW: number,
  logicalH: number,
  scale = SHARE_CARD_SCALE,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(logicalW * scale);
  canvas.height = Math.round(logicalH * scale);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.scale(scale, scale);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
  }
  return { canvas, ctx };
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function fetchFirstAvailableImage(urls: string[]): Promise<HTMLImageElement | null> {
  for (const url of urls) {
    const dataUri = await fetchImageDataUrl(url);
    if (dataUri) {
      const img = await loadImageElement(dataUri);
      if (img && img.naturalWidth > 0) return img;
    }
  }
  return null;
}

/** Resolves crisp HD Steam hero/capsule artwork when available, falling back to the stored cover URL. */
export async function loadShareCardArtwork(coverUrl?: string | null): Promise<{
  thumbImg: HTMLImageElement | null;
  bannerImg: HTMLImageElement | null;
}> {
  if (!coverUrl) return { thumbImg: null, bannerImg: null };

  const steamMatch = coverUrl.match(/\/steam\/apps\/(\d+)\//i);
  if (steamMatch) {
    const appId = steamMatch[1];
    const base = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}`;
    const [bannerImg, thumbImg] = await Promise.all([
      fetchFirstAvailableImage([
        `${base}/library_hero_2x.jpg`,
        `${base}/library_hero.jpg`,
        `${base}/capsule_616x353.jpg`,
        coverUrl,
      ]),
      fetchFirstAvailableImage([
        `${base}/capsule_616x353.jpg`,
        `${base}/header_2x.jpg`,
        coverUrl,
      ]),
    ]);
    return {
      thumbImg: thumbImg ?? bannerImg,
      bannerImg: bannerImg ?? thumbImg,
    };
  }

  const single = await fetchFirstAvailableImage([coverUrl]);
  return { thumbImg: single, bannerImg: single };
}

function drawCarbonCanvasBackdrop(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  heroBg: HTMLImageElement | null,
  bannerH: number,
  fullBleedBanner = false,
) {
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, PALETTE.bgTop);
  bg.addColorStop(1, PALETTE.bgBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  if (heroBg) {
    ctx.save();
    ctx.globalAlpha = fullBleedBanner ? 0.42 : 0.22;
    drawCoverImage(ctx, heroBg, 0, 0, W, bannerH);
    ctx.restore();

    const fade = ctx.createLinearGradient(0, 0, 0, bannerH + 28);
    if (fullBleedBanner) {
      fade.addColorStop(0, "rgba(9, 12, 17, 0.56)");
      fade.addColorStop(0.45, "rgba(9, 12, 17, 0.34)");
      fade.addColorStop(0.82, "rgba(9, 12, 17, 0.92)");
      fade.addColorStop(1, PALETTE.bgTop);
    } else {
      fade.addColorStop(0, "rgba(9, 12, 17, 0.48)");
      fade.addColorStop(0.72, "rgba(9, 12, 17, 0.90)");
      fade.addColorStop(1, PALETTE.bgTop);
    }
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, W, bannerH + 28);
  }

  // Subtle architectural 2px emerald telemetry rule along top edge (replaces loud rainbow bar)
  ctx.fillStyle = "rgba(16, 185, 129, 0.72)";
  ctx.fillRect(0, 0, W, 3);
}

function drawCoverThumbnail(
  ctx: CanvasRenderingContext2D,
  coverImg: HTMLImageElement | null,
  gameName: string,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.clip();
  if (coverImg) {
    drawCoverImage(ctx, coverImg, x, y, w, h);
  } else {
    const fb = ctx.createLinearGradient(x, y, x + w, y + h);
    fb.addColorStop(0, "#121A24");
    fb.addColorStop(1, "#0B1018");
    ctx.fillStyle = fb;
    ctx.fillRect(x, y, w, h);
    const initials =
      gameName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((word) => word[0]?.toUpperCase() ?? "")
        .join("") || "IGT";
    ctx.fillStyle = "rgba(52, 211, 153, 0.88)";
    ctx.font = `700 ${Math.round(h * 0.34)}px ${FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.fillText(initials, x + w / 2, y + h / 2 + Math.round(h * 0.12));
    ctx.textAlign = "left";
  }
  ctx.restore();

  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.strokeStyle = PALETTE.borderStrong;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

interface MetaChip {
  text: string;
  accent?: string;
}

function buildMetaChips(b: BenchmarkRecord, opts?: { runSuffix?: boolean; frametimeLabel?: string | null }): MetaChip[] {
  const out: MetaChip[] = [{ text: opts?.runSuffix ? `${b.durationS}s Run` : `${b.durationS}s` }];
  if (b.graphicsApi) out.push({ text: b.graphicsApi, accent: PALETTE.cpu });
  if (b.resolution) out.push({ text: b.resolution });
  if (opts?.frametimeLabel && b.frametimeAvgMs != null) {
    out.push({ text: `${b.frametimeAvgMs.toFixed(1)} ${opts.frametimeLabel}` });
  }
  return out;
}

function drawMetaChips(
  ctx: CanvasRenderingContext2D,
  chips: MetaChip[],
  startX: number,
  y: number,
  maxRight: number,
  fontSize: number,
  chipH: number,
) {
  let cx = startX;
  ctx.font = `600 ${fontSize}px ${FONT_MONO}`;
  for (const chip of chips) {
    const padX = Math.round(fontSize * 0.85);
    const pw = Math.ceil(ctx.measureText(chip.text).width) + padX * 2;
    if (cx + pw > maxRight) break;
    drawRoundedRect(ctx, cx, y, pw, chipH, 6);
    ctx.fillStyle = "rgba(17, 22, 31, 0.88)";
    ctx.fill();
    ctx.strokeStyle = chip.accent ? "rgba(56, 189, 248, 0.34)" : PALETTE.borderStrong;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = chip.accent ?? "#CBD5E1";
    ctx.fillText(chip.text, cx + padX, y + Math.round(chipH * 0.67));
    cx += pw + 10;
  }
}

function drawSignalDot(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBrandSignature(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  align: "left" | "right" | "center",
  fontSize: number,
) {
  const label = "IN GAME TRACKER";
  ctx.save();
  ctx.font = `700 ${fontSize}px ${FONT_SANS}`;
  const tw = ctx.measureText(label).width;
  const dotR = Math.max(3, Math.round(fontSize * 0.24));
  const gap = Math.round(fontSize * 0.55);
  const totalW = dotR * 2 + gap + tw;

  let startX = x;
  if (align === "right") startX = x - totalW;
  else if (align === "center") startX = x - totalW / 2;

  drawSignalDot(ctx, startX + dotR, y - Math.round(fontSize * 0.32), dotR, PALETTE.fps);
  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.textAlign = "left";
  ctx.fillText(label, startX + dotR * 2 + gap, y);
  ctx.restore();
}

function drawFpsTimeline(
  ctx: CanvasRenderingContext2D,
  samples: BenchmarkSamplePoint[],
  fpsAvg: number | null,
  durationS: number,
  x: number,
  y: number,
  w: number,
  h: number,
  scale = 1,
) {
  const r = Math.round(14 * scale);
  drawRoundedRect(ctx, x, y, w, h, r);
  ctx.fillStyle = PALETTE.well;
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  const headerPadX = Math.round(22 * scale);
  const headerY = y + Math.round(26 * scale);
  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `600 ${Math.round(11 * scale)}px ${FONT_SANS}`;
  ctx.fillText("FPS TIMELINE", x + headerPadX, headerY);

  const fpsPoints = samples
    .map((s) => s.fps)
    .filter((v): v is number => v != null && Number.isFinite(v));

  if (fpsPoints.length >= 2) {
    const minSample = Math.min(...fpsPoints);
    const maxSample = Math.max(...fpsPoints);

    ctx.textAlign = "right";
    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 ${Math.round(11 * scale)}px ${FONT_MONO}`;
    ctx.fillText(
      `0s — ${durationS}s  ·  ${Math.round(minSample)}–${Math.round(maxSample)} FPS`,
      x + w - headerPadX,
      headerY,
    );
    ctx.textAlign = "left";

    const gx = x + Math.round(52 * scale);
    const gy = y + Math.round(44 * scale);
    const gw = w - Math.round(74 * scale);
    const gh = h - Math.round(64 * scale);
    const maxVal = Math.max(maxSample, 60) * 1.12;
    const minVal = 0;

    // Horizontal precision gridlines
    ctx.strokeStyle = "rgba(226, 232, 240, 0.06)";
    ctx.lineWidth = 1;
    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 ${Math.round(10.5 * scale)}px ${FONT_MONO}`;
    ctx.textAlign = "right";
    for (let i = 0; i <= 3; i++) {
      const ly = gy + (gh * i) / 3;
      const tickVal = Math.round(maxVal - (maxVal * i) / 3);
      ctx.beginPath();
      ctx.moveTo(gx, ly);
      ctx.lineTo(gx + gw, ly);
      ctx.stroke();
      ctx.fillText(String(tickVal), gx - Math.round(10 * scale), ly + Math.round(3.5 * scale));
    }
    ctx.textAlign = "left";

    // Smooth emerald area fill
    ctx.beginPath();
    fpsPoints.forEach((v, i) => {
      const px = gx + (gw * i) / (fpsPoints.length - 1);
      const py = gy + gh - ((v - minVal) / (maxVal - minVal)) * gh;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.lineTo(gx + gw, gy + gh);
    ctx.lineTo(gx, gy + gh);
    ctx.closePath();
    const fillGrad = ctx.createLinearGradient(0, gy, 0, gy + gh);
    fillGrad.addColorStop(0, "rgba(16, 185, 129, 0.28)");
    fillGrad.addColorStop(1, "rgba(16, 185, 129, 0.01)");
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Crisp FPS stroke
    ctx.beginPath();
    fpsPoints.forEach((v, i) => {
      const px = gx + (gw * i) / (fpsPoints.length - 1);
      const py = gy + gh - ((v - minVal) / (maxVal - minVal)) * gh;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = PALETTE.fps;
    ctx.lineWidth = Math.max(2, 2.2 * scale);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // Dashed AVG reference line + clean clamped pill tag
    if (fpsAvg != null && Number.isFinite(fpsAvg)) {
      const avgY = gy + gh - ((fpsAvg - minVal) / (maxVal - minVal)) * gh;
      ctx.save();
      ctx.setLineDash([Math.round(5 * scale), Math.round(5 * scale)]);
      ctx.strokeStyle = "rgba(52, 211, 153, 0.58)";
      ctx.lineWidth = Math.max(1.2, 1.2 * scale);
      ctx.beginPath();
      ctx.moveTo(gx, avgY);
      ctx.lineTo(gx + gw, avgY);
      ctx.stroke();
      ctx.restore();

      const tag = `AVG ${fpsAvg.toFixed(1)}`;
      ctx.font = `600 ${Math.round(10 * scale)}px ${FONT_MONO}`;
      const tagW = Math.ceil(ctx.measureText(tag).width) + Math.round(14 * scale);
      const tagH = Math.round(19 * scale);
      const tagX = gx + gw - tagW - Math.round(4 * scale);
      const tagY = Math.max(gy + 2, Math.min(gy + gh - tagH - 2, avgY - tagH / 2));
      drawRoundedRect(ctx, tagX, tagY, tagW, tagH, Math.round(5 * scale));
      ctx.fillStyle = "rgba(11, 14, 20, 0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(52, 211, 153, 0.42)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = PALETTE.fps;
      ctx.fillText(tag, tagX + Math.round(7 * scale), tagY + Math.round(13.5 * scale));
    }
  } else {
    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 ${Math.round(13 * scale)}px ${FONT_SANS}`;
    ctx.fillText(
      "Summary-only benchmark run (per-second curve captured on newer runs)",
      x + headerPadX,
      y + h / 2 + Math.round(5 * scale),
    );
  }
}

/** Punches an exact alpha=0 transparent cutout rectangle for a video overlay and frames its outer edge
 *  with crisp broadcast corner registration brackets strictly outside the cutout (0 video pixels obscured). */
function punchTransparentVideoSlot(
  ctx: CanvasRenderingContext2D,
  vx: number,
  vy: number,
  vw: number,
  vh: number,
) {
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000000";
  ctx.fillRect(vx, vy, vw, vh);
  ctx.restore();

  ctx.save();
  // Subtle full perimeter hairline strictly outside cutout
  ctx.strokeStyle = "rgba(226, 232, 240, 0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(vx - 1.5, vy - 1.5, vw + 3, vh + 3);

  // Subtle emerald studio corner registration ticks strictly outside the 1px hairline
  const len = 18;
  const o = 3.5;
  ctx.strokeStyle = "rgba(52, 211, 153, 0.72)";
  ctx.lineWidth = 2;
  ctx.lineCap = "square";
  const corners: Array<[number, number, number, number]> = [
    [vx - o, vy - o, 1, 1],
    [vx + vw + o, vy - o, -1, 1],
    [vx - o, vy + vh + o, 1, -1],
    [vx + vw + o, vy + vh + o, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * len, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * len);
    ctx.stroke();
  }
  ctx.restore();
}

interface HwMetricCell {
  label: string;
  val: string;
  sub: string;
  color: string;
  barPct: number | null;
}

function buildHwTiles(
  b: BenchmarkRecord,
  samples: BenchmarkSamplePoint[],
  hardware: HardwareInfo | null | undefined,
): HwMetricCell[] {
  const vram = formatVramUsage(b.vramMaxMb, hardware);
  const sysRamMax = resolveSysRamMaxMb(b, samples);
  const ramPeak = formatRamPeakDisplay(b.gameRamMaxMb, sysRamMax, hardware);

  return [
    {
      label: "CPU MAX / POWER",
      val: `${fmt0(b.cpuTempMax, "°C")}${b.cpuPowerAvg != null ? ` · ${Math.round(b.cpuPowerAvg)}W` : ""}`,
      sub: b.cpuTempAvg != null ? `Avg ${Math.round(b.cpuTempAvg)}°C` : "Package Telemetry",
      color: PALETTE.cpu,
      barPct: null,
    },
    {
      label: "GPU MAX / POWER",
      val: `${fmt0(b.gpuTempMax, "°C")}${b.gpuPowerAvg != null ? ` · ${Math.round(b.gpuPowerAvg)}W` : ""}`,
      sub: b.gpuTempAvg != null ? `Avg ${Math.round(b.gpuTempAvg)}°C` : "Core Telemetry",
      color: PALETTE.gpu,
      barPct: null,
    },
    {
      label: "VRAM PEAK",
      val: vram.text,
      sub:
        vram.pct != null
          ? `${vram.pct}% of ${vram.totalMb} MB dedicated`
          : "Dedicated Video Memory",
      color: PALETTE.vram,
      barPct: vram.pct,
    },
    {
      label: "RAM PEAK",
      val: ramPeak.primaryText,
      sub: ramPeak.sysLine,
      color: PALETTE.ram,
      barPct: ramPeak.pct,
    },
  ];
}

/** Draws a unified Carbon Graphite hardware telemetry ledger (either 4x1 strip or 2x2 architectural grid)
 *  separated internally by crisp 1px hairlines — eliminating disconnected card soup. */
function drawHardwareLedger(
  ctx: CanvasRenderingContext2D,
  tiles: HwMetricCell[],
  x: number,
  y: number,
  w: number,
  h: number,
  cols: 2 | 4,
  scale = 1,
) {
  const rows = cols === 4 ? 1 : 2;
  const r = Math.round(14 * scale);

  drawRoundedRect(ctx, x, y, w, h, r);
  ctx.fillStyle = PALETTE.surface;
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  const cellW = w / cols;
  const cellH = h / rows;

  // Internal 1px hairlines
  ctx.strokeStyle = PALETTE.hairline;
  ctx.lineWidth = 1;
  for (let c = 1; c < cols; c++) {
    const vx = Math.round(x + c * cellW) + 0.5;
    ctx.beginPath();
    ctx.moveTo(vx, y + 14);
    ctx.lineTo(vx, y + h - 14);
    ctx.stroke();
  }
  if (rows === 2) {
    const hy = Math.round(y + cellH) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x + 14, hy);
    ctx.lineTo(x + w - 14, hy);
    ctx.stroke();
  }

  tiles.forEach((tile, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const tx = x + col * cellW;
    const ty = y + row * cellH;
    const padX = Math.round(22 * scale);

    // Signal dot + uppercase channel label
    const lblY = ty + Math.round(28 * scale);
    drawSignalDot(ctx, tx + padX + 4, lblY - Math.round(4 * scale), Math.max(3.5, 3.8 * scale), tile.color);
    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `600 ${Math.round(11.5 * scale)}px ${FONT_SANS}`;
    ctx.fillText(tile.label, tx + padX + Math.round(14 * scale), lblY);

    // Primary monospace reading (auto-scales cleanly for wide VRAM strings)
    const baseValPx = cols === 4 ? 26 : 28;
    const valPx = Math.round((tile.val.length > 14 ? baseValPx - 4 : baseValPx) * scale);
    ctx.fillStyle = PALETTE.inkPrimary;
    ctx.font = `700 ${valPx}px ${FONT_MONO}`;
    const valY = ty + Math.round((cols === 4 ? 62 : 68) * scale);
    ctx.fillText(fitText(ctx, tile.val, cellW - padX * 2), tx + padX, valY);

    // Secondary detail
    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 ${Math.round(12.5 * scale)}px ${FONT_SANS}`;
    const subY = ty + Math.round((cols === 4 ? 85 : 95) * scale);
    ctx.fillText(fitText(ctx, tile.sub, cellW - padX * 2), tx + padX, subY);

    // Precision 4px bar for VRAM / RAM percentage
    if (tile.barPct != null) {
      const bx = tx + padX;
      const by = ty + cellH - Math.round(15 * scale);
      const bw = cellW - padX * 2;
      const bh = Math.max(4, Math.round(5 * scale));
      drawRoundedRect(ctx, bx, by, bw, bh, bh / 2);
      ctx.fillStyle = "rgba(226, 232, 240, 0.08)";
      ctx.fill();
      const fillW = Math.max(bh, (bw * tile.barPct) / 100);
      drawRoundedRect(ctx, bx, by, fillW, bh, bh / 2);
      ctx.fillStyle = tile.color;
      ctx.fill();
    }
  });
}

function formatRigSpecLine(b: BenchmarkRecord, hardware: HardwareInfo | null | undefined): string {
  const totalRamLabel = formatTotalRamGb(hardware?.ramTotalMb);
  const ramSpec = totalRamLabel
    ? `${totalRamLabel}${hardware?.ramShortLabel ? ` ${hardware.ramShortLabel}` : ""}`
    : null;
  return (
    [b.cpuName || null, b.gpuName || null, ramSpec].filter(Boolean).join("   ·   ") ||
    "Windows PC Hardware Profile"
  );
}

/** Desktop Landscape 4K UHD Share Card (3840 x 2160 native 2x HiDPI of 1920 x 1080 layout).
 *  When `includeVideoSlot` is true, punches an exact 16:9 transparent cutout (2560 x 1440 native / 1280 x 720 at 1080p)
 *  for dropping in recorded gameplay video in CapCut / Premiere / DaVinci / OBS. */
export function renderDesktopShareCardPng(
  b: BenchmarkRecord,
  samples: BenchmarkSamplePoint[],
  hardware: HardwareInfo | null | undefined,
  coverImg: HTMLImageElement | null,
  bannerImg: HTMLImageElement | null,
  includeVideoSlot = false,
): string {
  const W = 1920;
  const H = 1080;
  const { canvas, ctx } = createHiDpiCanvas(W, H);
  if (!ctx) return "";

  const heroBg = bannerImg ?? coverImg;
  drawCarbonCanvasBackdrop(ctx, W, H, heroBg, includeVideoSlot ? 220 : 380, false);

  const hwTiles = buildHwTiles(b, samples, hardware);
  const specsRaw = formatRigSpecLine(b, hardware);

  // --- MODE A: Desktop 4K Studio Frame with exact 1280x720 (720p) Transparent Video Cutout ---
  if (includeVideoSlot) {
    const pad = 48;
    const innerW = W - pad * 2; // 1824

    // Compact Editorial Header (y: 30..146) — Title leads directly, zero kicker pill
    const coverX = pad;
    const coverY = 32;
    const coverW = 204;
    const coverH = 108;
    drawCoverThumbnail(ctx, coverImg, b.gameName, coverX, coverY, coverW, coverH, 12);

    const headX = coverX + coverW + 24;
    ctx.fillStyle = PALETTE.inkPrimary;
    ctx.font = `700 44px ${FONT_SANS}`;
    const maxTitleW = W - headX - pad - 240;
    ctx.fillText(fitText(ctx, b.gameName, maxTitleW), headX, 80);

    // Top-right understated brand signature
    drawBrandSignature(ctx, W - pad, 62, "right", 13);

    const chips = buildMetaChips(b, { frametimeLabel: "ms avg" });
    drawMetaChips(ctx, chips, headX, 102, W - pad, 13.5, 28);

    // Right Telemetry Sidebar (x: 1358..1872, w: 514, y: 176..896, h: 720 — flush with 720p video slot)
    const sx = 1358;
    const sw = 514;

    // Unified Performance Panel (AVG FPS + 1% Low + 0.1% Low divided by 1px hairlines)
    const perfY = 176;
    const perfH = 368;
    drawRoundedRect(ctx, sx, perfY, sw, perfH, 16);
    ctx.fillStyle = PALETTE.surface;
    ctx.fill();
    ctx.strokeStyle = PALETTE.border;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Top section: Hero AVG FPS
    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `600 12px ${FONT_SANS}`;
    ctx.fillText("AVERAGE FPS", sx + 26, perfY + 34);

    ctx.fillStyle = PALETTE.fps;
    ctx.font = `700 88px ${FONT_MONO}`;
    ctx.fillText(fmt1(b.fpsAvg), sx + 24, perfY + 132);

    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `500 15px ${FONT_MONO}`;
    ctx.fillText(`MIN ${fmt0(b.fpsMin)}   ·   MAX ${fmt0(b.fpsMax)}`, sx + 26, perfY + 174);

    ctx.textAlign = "right";
    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 14px ${FONT_MONO}`;
    ctx.fillText(
      b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms` : `${b.durationS}s`,
      sx + sw - 26,
      perfY + 174,
    );
    ctx.textAlign = "left";

    // Horizontal hairline separating AVG from 1% / 0.1%
    const splitY = perfY + 206;
    ctx.strokeStyle = PALETTE.hairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sx + 20, splitY + 0.5);
    ctx.lineTo(sx + sw - 20, splitY + 0.5);
    ctx.stroke();

    // Vertical hairline between 1% Low and 0.1% Low
    const midX = sx + sw / 2;
    ctx.beginPath();
    ctx.moveTo(midX + 0.5, splitY + 18);
    ctx.lineTo(midX + 0.5, perfY + perfH - 18);
    ctx.stroke();

    const lowMetrics = [
      { label: "1% LOW", val: fmt1(b.fpsLow1), sub: "99th pct floor", color: PALETTE.low1 },
      { label: "0.1% LOW", val: fmt1(b.fpsLow01), sub: "Stutter floor", color: PALETTE.low01 },
    ];
    lowMetrics.forEach((m, idx) => {
      const mx = sx + idx * (sw / 2) + 26;
      ctx.fillStyle = PALETTE.inkSecondary;
      ctx.font = `600 12px ${FONT_SANS}`;
      ctx.fillText(m.label, mx, splitY + 34);

      ctx.fillStyle = m.color;
      ctx.font = `700 50px ${FONT_MONO}`;
      ctx.fillText(m.val, mx, splitY + 98);

      ctx.fillStyle = PALETTE.inkMuted;
      ctx.font = `500 12.5px ${FONT_SANS}`;
      ctx.fillText(m.sub, mx, splitY + 130);
    });

    // Precision FPS Timeline (bottoms out flush at y = 896)
    drawFpsTimeline(ctx, samples, b.fpsAvg, b.durationS, sx, 564, sw, 332, 1.05);

    // Bottom Unified 4x1 Hardware Telemetry Ledger (y: 916..1024)
    drawHardwareLedger(ctx, hwTiles, pad, 916, innerW, 108, 4, 0.96);

    // Clean Footer Rig Line
    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `500 14.5px ${FONT_MONO}`;
    ctx.fillText(fitText(ctx, specsRaw, innerW - 260), pad, 1058);

    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 13.5px ${FONT_SANS}`;
    ctx.textAlign = "right";
    ctx.fillText("BENCHMARK TELEMETRY · 4K STUDIO FRAME", W - pad, 1058);
    ctx.textAlign = "left";

    // Punch exact 1280 x 720 (720p) transparent video slot on the left (x: 48..1328, y: 176..896)
    punchTransparentVideoSlot(ctx, 48, 176, 1280, 720);

    return canvas.toDataURL("image/png");
  }

  // --- MODE B: Standard 4K UHD Desktop Editorial Telemetry Sheet (1920 x 1080 logical @ 2x) ---
  const pad = 72;
  const innerW = W - pad * 2; // 1776

  // Subtle architectural outer frame
  ctx.strokeStyle = PALETTE.hairline;
  ctx.lineWidth = 1.5;
  drawRoundedRect(ctx, 28, 28, W - 56, H - 56, 22);
  ctx.stroke();

  // Header Left: Cover Art (316 x 158)
  const coverX = pad;
  const coverY = 66;
  const coverW = 316;
  const coverH = 158;
  drawCoverThumbnail(ctx, coverImg, b.gameName, coverX, coverY, coverW, coverH, 16);

  // Header Right: Game Title leads directly (zero kicker/eyebrow pill above heading!)
  const headX = coverX + coverW + 36;
  ctx.fillStyle = PALETTE.inkPrimary;
  ctx.font = `700 58px ${FONT_SANS}`;
  ctx.fillText(fitText(ctx, b.gameName, W - headX - pad - 240), headX, 134);

  // Top-right understated IGT brand signature
  drawBrandSignature(ctx, W - pad, 102, "right", 14);

  const metaChips = buildMetaChips(b, { runSuffix: true, frametimeLabel: "ms avg frametime" });
  drawMetaChips(ctx, metaChips, headX, 170, W - pad, 16, 36);

  // Unified Architectural Performance Strip (1776 x 208) divided by 1px vertical hairlines
  const perfY = 266;
  const perfH = 208;
  drawRoundedRect(ctx, pad, perfY, innerW, perfH, 18);
  ctx.fillStyle = PALETTE.surface;
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // Asymmetric editorial proportions: AVG FPS gets 44% width, 1% Low 28%, 0.1% Low 28%
  const col1W = Math.round(innerW * 0.44);
  const col2W = Math.round(innerW * 0.28);
  const div1X = pad + col1W;
  const div2X = div1X + col2W;

  ctx.strokeStyle = PALETTE.hairline;
  ctx.lineWidth = 1;
  for (const dx of [div1X, div2X]) {
    ctx.beginPath();
    ctx.moveTo(dx + 0.5, perfY + 26);
    ctx.lineTo(dx + 0.5, perfY + perfH - 26);
    ctx.stroke();
  }

  // Col 1: Dominant AVERAGE FPS hero
  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `600 14px ${FONT_SANS}`;
  ctx.fillText("AVERAGE FPS", pad + 36, perfY + 42);

  ctx.fillStyle = PALETTE.fps;
  ctx.font = `700 98px ${FONT_MONO}`;
  ctx.fillText(fmt1(b.fpsAvg), pad + 34, perfY + 148);

  // Right-aligned Min / Max / Frametime stats inside Col 1
  const col1Right = div1X - 36;
  ctx.textAlign = "right";
  ctx.fillStyle = PALETTE.inkMuted;
  ctx.font = `600 13px ${FONT_SANS}`;
  ctx.fillText("MIN / MAX", col1Right, perfY + 62);
  ctx.fillStyle = PALETTE.inkPrimary;
  ctx.font = `600 28px ${FONT_MONO}`;
  ctx.fillText(`${fmt0(b.fpsMin)} / ${fmt0(b.fpsMax)}`, col1Right, perfY + 102);
  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `500 16px ${FONT_MONO}`;
  ctx.fillText(
    b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms frametime` : `${b.durationS}s capture`,
    col1Right,
    perfY + 144,
  );
  ctx.textAlign = "left";

  // Col 2 & Col 3: 1% Low & 0.1% Low
  const lowCols = [
    {
      x: div1X,
      label: "1% LOW FPS",
      val: fmt1(b.fpsLow1),
      sub: "99th percentile frametime",
      color: PALETTE.low1,
    },
    {
      x: div2X,
      label: "0.1% LOW FPS",
      val: fmt1(b.fpsLow01),
      sub: "Micro-stutter floor",
      color: PALETTE.low01,
    },
  ];
  for (const lc of lowCols) {
    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `600 14px ${FONT_SANS}`;
    ctx.fillText(lc.label, lc.x + 36, perfY + 42);

    ctx.fillStyle = lc.color;
    ctx.font = `700 76px ${FONT_MONO}`;
    ctx.fillText(lc.val, lc.x + 34, perfY + 136);

    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 15px ${FONT_SANS}`;
    ctx.fillText(lc.sub, lc.x + 36, perfY + 174);
  }

  // Middle Row (y: 506..896, h: 390): Precision FPS Timeline + Unified 2x2 Hardware Telemetry Ledger
  const midY = 506;
  const midH = 390;
  const graphW = 1012;
  drawFpsTimeline(ctx, samples, b.fpsAvg, b.durationS, pad, midY, graphW, midH, 1.32);

  const hwX = pad + graphW + 28;
  const hwW = innerW - graphW - 28; // 736
  drawHardwareLedger(ctx, hwTiles, hwX, midY, hwW, midH, 2, 1.24);

  // Footer
  ctx.strokeStyle = PALETTE.hairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, 934);
  ctx.lineTo(W - pad, 934);
  ctx.stroke();

  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `500 18px ${FONT_MONO}`;
  ctx.fillText(fitText(ctx, specsRaw, innerW - 320), pad, 986);

  drawBrandSignature(ctx, W - pad, 986, "right", 15);

  return canvas.toDataURL("image/png");
}

/** Mobile / Instagram Portrait Share Card (2160 x 2700 — 2x Ultra-HD 4:5 Instagram Feed). */
export function renderMobileShareCardPng(
  b: BenchmarkRecord,
  samples: BenchmarkSamplePoint[],
  hardware: HardwareInfo | null | undefined,
  bannerImg: HTMLImageElement | null,
): string {
  const W = 1080;
  const H = 1350;
  const pad = 48;
  const innerW = W - pad * 2; // 984

  const { canvas, ctx } = createHiDpiCanvas(W, H);
  if (!ctx) return "";

  drawCarbonCanvasBackdrop(ctx, W, H, bannerImg, 360, true);

  // Top-right understated brand signature (no kicker pill above title)
  drawBrandSignature(ctx, W - pad, 56, "right", 13);

  // Game Title & Metadata Chips anchored cleanly over lower vignette of hero banner
  ctx.fillStyle = PALETTE.inkPrimary;
  ctx.font = `700 52px ${FONT_SANS}`;
  ctx.fillText(fitText(ctx, b.gameName, innerW), pad, 294);

  const chips = buildMetaChips(b, { runSuffix: true, frametimeLabel: "ms avg" });
  drawMetaChips(ctx, chips, pad, 316, W - pad, 14.5, 32);

  // Unified Architectural Performance Panel (AVG FPS top + 1% / 0.1% bottom, 984 x 276)
  const perfY = 382;
  const perfH = 276;
  drawRoundedRect(ctx, pad, perfY, innerW, perfH, 16);
  ctx.fillStyle = PALETTE.surface;
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // Top Band: Dominant AVG FPS + Min/Max/Frametime
  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `600 13px ${FONT_SANS}`;
  ctx.fillText("AVERAGE FPS", pad + 28, perfY + 34);

  ctx.fillStyle = PALETTE.fps;
  ctx.font = `700 84px ${FONT_MONO}`;
  ctx.fillText(fmt1(b.fpsAvg), pad + 26, perfY + 122);

  const rightX = W - pad - 28;
  ctx.textAlign = "right";
  ctx.fillStyle = PALETTE.inkMuted;
  ctx.font = `600 12.5px ${FONT_SANS}`;
  ctx.fillText("MIN / MAX FPS", rightX, perfY + 42);
  ctx.fillStyle = PALETTE.inkPrimary;
  ctx.font = `600 28px ${FONT_MONO}`;
  ctx.fillText(`${fmt0(b.fpsMin)} / ${fmt0(b.fpsMax)}`, rightX, perfY + 78);
  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `500 15px ${FONT_MONO}`;
  ctx.fillText(
    b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms avg frametime` : `${b.durationS}s capture`,
    rightX,
    perfY + 114,
  );
  ctx.textAlign = "left";

  // Hairline dividers for 1% Low / 0.1% Low band
  const lowSplitY = perfY + 150;
  ctx.strokeStyle = PALETTE.hairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad + 20, lowSplitY + 0.5);
  ctx.lineTo(W - pad - 20, lowSplitY + 0.5);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(W / 2 + 0.5, lowSplitY + 16);
  ctx.lineTo(W / 2 + 0.5, perfY + perfH - 16);
  ctx.stroke();

  const lowPairs = [
    { x: pad, label: "1% LOW FPS", val: fmt1(b.fpsLow1), sub: "99th percentile", color: PALETTE.low1 },
    { x: W / 2, label: "0.1% LOW FPS", val: fmt1(b.fpsLow01), sub: "Stutter floor", color: PALETTE.low01 },
  ];
  for (const lp of lowPairs) {
    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `600 12.5px ${FONT_SANS}`;
    ctx.fillText(lp.label, lp.x + 28, lowSplitY + 32);

    ctx.fillStyle = lp.color;
    ctx.font = `700 46px ${FONT_MONO}`;
    ctx.fillText(lp.val, lp.x + 26, lowSplitY + 86);

    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 13px ${FONT_SANS}`;
    ctx.fillText(lp.sub, lp.x + 28, lowSplitY + 110);
  }

  // Precision FPS Timeline (y: 680..908, h: 228)
  drawFpsTimeline(ctx, samples, b.fpsAvg, b.durationS, pad, 680, innerW, 228, 1.0);

  // Unified 2x2 Hardware Telemetry Ledger (y: 930..1186, h: 256)
  const hwTiles = buildHwTiles(b, samples, hardware);
  drawHardwareLedger(ctx, hwTiles, pad, 930, innerW, 256, 2, 1.05);

  // Clean Footer
  ctx.strokeStyle = PALETTE.hairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, 1218);
  ctx.lineTo(W - pad, 1218);
  ctx.stroke();

  const specsRaw = formatRigSpecLine(b, hardware);
  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `500 15px ${FONT_MONO}`;
  ctx.textAlign = "center";
  ctx.fillText(fitText(ctx, specsRaw, innerW), W / 2, 1256);
  ctx.textAlign = "left";

  drawBrandSignature(ctx, W / 2, 1304, "center", 13.5);

  return canvas.toDataURL("image/png");
}

/** Mobile / Instagram Story & Reels Share Card (2160 x 3840 — 4K Vertical 9:16 with IG safe zones).
 *  When `includeVideoSlot` is true, reserves a centered 16:9 transparent cutout (1968 x 1108 physical) in the middle. */
export function renderStoryShareCardPng(
  b: BenchmarkRecord,
  samples: BenchmarkSamplePoint[],
  hardware: HardwareInfo | null | undefined,
  coverImg: HTMLImageElement | null,
  bannerImg: HTMLImageElement | null,
  includeVideoSlot = false,
): string {
  const W = 1080;
  const H = 1920;
  const pad = 48;
  const innerW = W - pad * 2; // 984

  const { canvas, ctx } = createHiDpiCanvas(W, H);
  if (!ctx) return "";

  const heroBg = bannerImg ?? coverImg;
  const hwTiles = buildHwTiles(b, samples, hardware);
  const specsRaw = formatRigSpecLine(b, hardware);

  // --- MODE A: IG 9:16 with Centered 16:9 Transparent Video Cutout (984 x 554 logical -> 1968 x 1108 physical) ---
  if (includeVideoSlot) {
    drawCarbonCanvasBackdrop(ctx, W, H, heroBg, 340, false);

    // Safe-zone top brand signature (below IG Story header bar, y = 122)
    drawBrandSignature(ctx, W - pad, 126, "right", 13);

    // Compact Cover Art + Game Title + Meta Chips (y: 146..260)
    drawCoverThumbnail(ctx, coverImg, b.gameName, pad, 148, 212, 108, 12);
    const headX = pad + 212 + 24;
    ctx.fillStyle = PALETTE.inkPrimary;
    ctx.font = `700 44px ${FONT_SANS}`;
    ctx.fillText(fitText(ctx, b.gameName, W - pad - headX), headX, 200);

    const chips = buildMetaChips(b);
    drawMetaChips(ctx, chips, headX, 220, W - pad, 14, 30);

    // Unified Architectural Performance Panel (y: 284..598, h: 314)
    const perfY = 284;
    const perfH = 314;
    drawRoundedRect(ctx, pad, perfY, innerW, perfH, 16);
    ctx.fillStyle = PALETTE.surface;
    ctx.fill();
    ctx.strokeStyle = PALETTE.border;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `600 13px ${FONT_SANS}`;
    ctx.fillText("AVERAGE FPS", pad + 28, perfY + 36);

    ctx.fillStyle = PALETTE.fps;
    ctx.font = `700 88px ${FONT_MONO}`;
    ctx.fillText(fmt1(b.fpsAvg), pad + 26, perfY + 130);

    const rightX = W - pad - 28;
    ctx.textAlign = "right";
    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `600 13px ${FONT_SANS}`;
    ctx.fillText("MIN / MAX FPS", rightX, perfY + 46);
    ctx.fillStyle = PALETTE.inkPrimary;
    ctx.font = `600 30px ${FONT_MONO}`;
    ctx.fillText(`${fmt0(b.fpsMin)} / ${fmt0(b.fpsMax)}`, rightX, perfY + 86);
    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `500 16px ${FONT_MONO}`;
    ctx.fillText(
      b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms avg frametime` : `${b.durationS}s capture`,
      rightX,
      perfY + 122,
    );
    ctx.textAlign = "left";

    const splitY = perfY + 168;
    ctx.strokeStyle = PALETTE.hairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad + 20, splitY + 0.5);
    ctx.lineTo(W - pad - 20, splitY + 0.5);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(W / 2 + 0.5, splitY + 18);
    ctx.lineTo(W / 2 + 0.5, perfY + perfH - 18);
    ctx.stroke();

    const lows = [
      { x: pad, label: "1% LOW FPS", val: fmt1(b.fpsLow1), sub: "99th percentile", color: PALETTE.low1 },
      { x: W / 2, label: "0.1% LOW FPS", val: fmt1(b.fpsLow01), sub: "Micro-stutter floor", color: PALETTE.low01 },
    ];
    for (const lp of lows) {
      ctx.fillStyle = PALETTE.inkSecondary;
      ctx.font = `600 13px ${FONT_SANS}`;
      ctx.fillText(lp.label, lp.x + 28, splitY + 34);

      ctx.fillStyle = lp.color;
      ctx.font = `700 52px ${FONT_MONO}`;
      ctx.fillText(lp.val, lp.x + 26, splitY + 94);

      ctx.fillStyle = PALETTE.inkMuted;
      ctx.font = `500 13.5px ${FONT_SANS}`;
      ctx.fillText(lp.sub, lp.x + 28, splitY + 122);
    }

    // --- CENTER 16:9 VIDEO SLOT: x = 48, y = 640, w = 984, h = 554 (bottom = 1194) ---

    // Below Video Slot: Precision FPS Timeline (y: 1224..1402, h: 178)
    drawFpsTimeline(ctx, samples, b.fpsAvg, b.durationS, pad, 1224, innerW, 178, 1.0);

    // Unified 2x2 Hardware Telemetry Ledger (y: 1424..1680, h: 256)
    drawHardwareLedger(ctx, hwTiles, pad, 1424, innerW, 256, 2, 1.05);

    // Clean Footer above IG Story reply bar
    ctx.strokeStyle = PALETTE.hairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, 1712);
    ctx.lineTo(W - pad, 1712);
    ctx.stroke();

    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `500 16px ${FONT_MONO}`;
    ctx.textAlign = "center";
    ctx.fillText(fitText(ctx, specsRaw, innerW), W / 2, 1754);
    ctx.textAlign = "left";

    drawBrandSignature(ctx, W / 2, 1806, "center", 14);

    // Punch exact centered 16:9 transparent video cutout (984 x 554 logical / 1968 x 1108 physical)
    punchTransparentVideoSlot(ctx, pad, 640, innerW, 554);

    return canvas.toDataURL("image/png");
  }

  // --- MODE B: Standard IG 9:16 Editorial Story / Reels Card (no video slot) ---
  drawCarbonCanvasBackdrop(ctx, W, H, heroBg, 540, true);

  // Safe-zone top-right brand signature (below IG Story header bar)
  drawBrandSignature(ctx, W - pad, 134, "right", 14);

  // Hero Game Title & Metadata Chips over lower banner vignette
  ctx.fillStyle = PALETTE.inkPrimary;
  ctx.font = `700 58px ${FONT_SANS}`;
  ctx.fillText(fitText(ctx, b.gameName, innerW), pad, 444);

  const chips = buildMetaChips(b, { runSuffix: true, frametimeLabel: "ms avg" });
  drawMetaChips(ctx, chips, pad, 470, W - pad, 15.5, 36);

  // Unified Architectural Performance Panel (y: 544..882, h: 338)
  const perfY = 544;
  const perfH = 338;
  drawRoundedRect(ctx, pad, perfY, innerW, perfH, 18);
  ctx.fillStyle = PALETTE.surface;
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `600 14px ${FONT_SANS}`;
  ctx.fillText("AVERAGE FPS", pad + 32, perfY + 40);

  ctx.fillStyle = PALETTE.fps;
  ctx.font = `700 96px ${FONT_MONO}`;
  ctx.fillText(fmt1(b.fpsAvg), pad + 30, perfY + 144);

  const rightX = W - pad - 32;
  ctx.textAlign = "right";
  ctx.fillStyle = PALETTE.inkMuted;
  ctx.font = `600 13.5px ${FONT_SANS}`;
  ctx.fillText("MIN / MAX FPS", rightX, perfY + 50);
  ctx.fillStyle = PALETTE.inkPrimary;
  ctx.font = `600 32px ${FONT_MONO}`;
  ctx.fillText(`${fmt0(b.fpsMin)} / ${fmt0(b.fpsMax)}`, rightX, perfY + 94);
  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `500 17px ${FONT_MONO}`;
  ctx.fillText(
    b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms avg frametime` : `${b.durationS}s capture`,
    rightX,
    perfY + 134,
  );
  ctx.textAlign = "left";

  const splitY = perfY + 182;
  ctx.strokeStyle = PALETTE.hairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad + 22, splitY + 0.5);
  ctx.lineTo(W - pad - 22, splitY + 0.5);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(W / 2 + 0.5, splitY + 18);
  ctx.lineTo(W / 2 + 0.5, perfY + perfH - 18);
  ctx.stroke();

  const lows = [
    { x: pad, label: "1% LOW FPS", val: fmt1(b.fpsLow1), sub: "99th percentile frametime", color: PALETTE.low1 },
    { x: W / 2, label: "0.1% LOW FPS", val: fmt1(b.fpsLow01), sub: "Micro-stutter floor", color: PALETTE.low01 },
  ];
  for (const lp of lows) {
    ctx.fillStyle = PALETTE.inkSecondary;
    ctx.font = `600 13.5px ${FONT_SANS}`;
    ctx.fillText(lp.label, lp.x + 32, splitY + 38);

    ctx.fillStyle = lp.color;
    ctx.font = `700 56px ${FONT_MONO}`;
    ctx.fillText(lp.val, lp.x + 30, splitY + 104);

    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 14px ${FONT_SANS}`;
    ctx.fillText(lp.sub, lp.x + 32, splitY + 132);
  }

  // Precision FPS Timeline (y: 912..1260, h: 348)
  drawFpsTimeline(ctx, samples, b.fpsAvg, b.durationS, pad, 912, innerW, 348, 1.18);

  // Unified 2x2 Hardware Telemetry Ledger (y: 1290..1622, h: 332)
  drawHardwareLedger(ctx, hwTiles, pad, 1290, innerW, 332, 2, 1.2);

  // Clean Footer above IG Story reply bar
  ctx.strokeStyle = PALETTE.hairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, 1666);
  ctx.lineTo(W - pad, 1666);
  ctx.stroke();

  ctx.fillStyle = PALETTE.inkSecondary;
  ctx.font = `500 17px ${FONT_MONO}`;
  ctx.textAlign = "center";
  ctx.fillText(fitText(ctx, specsRaw, innerW), W / 2, 1714);
  ctx.textAlign = "left";

  drawBrandSignature(ctx, W / 2, 1776, "center", 15);

  return canvas.toDataURL("image/png");
}
