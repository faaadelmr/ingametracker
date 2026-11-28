import {
  BenchmarkRecord,
  BenchmarkSamplePoint,
  fetchImageDataUrl,
  HardwareInfo,
} from "./tauri";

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
        primaryText: `${gameText}`,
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

function drawFpsSparkline(
  ctx: CanvasRenderingContext2D,
  samples: BenchmarkSamplePoint[],
  fpsAvg: number | null,
  x: number,
  y: number,
  w: number,
  h: number,
  scale = 1,
) {
  const r = Math.round(16 * scale);
  drawRoundedRect(ctx, x, y, w, h, r);
  ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = Math.max(1, scale);
  ctx.stroke();

  ctx.fillStyle = "#94a3b8";
  ctx.font = `700 ${Math.round(12 * scale)}px 'Segoe UI', sans-serif`;
  ctx.fillText("FPS TIMELINE", x + Math.round(20 * scale), y + Math.round(26 * scale));

  const fpsPoints = samples
    .map((s) => s.fps)
    .filter((v): v is number => v != null && Number.isFinite(v));

  if (fpsPoints.length >= 2) {
    const gx = x + Math.round(48 * scale);
    const gy = y + Math.round(42 * scale);
    const gw = w - Math.round(70 * scale);
    const gh = h - Math.round(64 * scale);
    const maxVal = Math.max(...fpsPoints, 60) * 1.08;
    const minVal = 0;

    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = Math.max(1, scale);
    ctx.fillStyle = "#64748b";
    ctx.font = `600 ${Math.round(11 * scale)}px 'Consolas', monospace`;
    ctx.textAlign = "right";
    for (let i = 0; i <= 3; i++) {
      const ly = gy + (gh * i) / 3;
      const tickVal = Math.round(maxVal - (maxVal * i) / 3);
      ctx.beginPath();
      ctx.moveTo(gx, ly);
      ctx.lineTo(gx + gw, ly);
      ctx.stroke();
      ctx.fillText(String(tickVal), gx - Math.round(8 * scale), ly + Math.round(4 * scale));
    }
    ctx.textAlign = "left";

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
    fillGrad.addColorStop(0, "rgba(16, 185, 129, 0.36)");
    fillGrad.addColorStop(1, "rgba(16, 185, 129, 0.02)");
    ctx.fillStyle = fillGrad;
    ctx.fill();

    ctx.beginPath();
    fpsPoints.forEach((v, i) => {
      const px = gx + (gw * i) / (fpsPoints.length - 1);
      const py = gy + gh - ((v - minVal) / (maxVal - minVal)) * gh;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = "#10b981";
    ctx.lineWidth = Math.max(2.5, 2.5 * scale);
    ctx.stroke();

    if (fpsAvg != null) {
      const avgY = gy + gh - ((fpsAvg - minVal) / (maxVal - minVal)) * gh;
      ctx.save();
      ctx.setLineDash([Math.round(6 * scale), Math.round(6 * scale)]);
      ctx.strokeStyle = "rgba(52, 211, 153, 0.78)";
      ctx.lineWidth = Math.max(1.5, 1.5 * scale);
      ctx.beginPath();
      ctx.moveTo(gx, avgY);
      ctx.lineTo(gx + gw, avgY);
      ctx.stroke();
      ctx.restore();
    }
  } else {
    ctx.fillStyle = "#64748b";
    ctx.font = `500 ${Math.round(14 * scale)}px 'Segoe UI', sans-serif`;
    ctx.fillText(
      "Summary-only run (per-second curve recorded on newer runs)",
      x + Math.round(20 * scale),
      y + h / 2 + Math.round(6 * scale),
    );
  }
}

/** Punches an exact alpha=0 transparent cutout rectangle for a video overlay and frames its outer edge. */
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

  // Draw crisp framing border strictly outside the transparent cutout so zero video pixels are obscured
  ctx.save();
  ctx.strokeStyle = "rgba(52, 211, 153, 0.55)";
  ctx.lineWidth = 2;
  ctx.strokeRect(vx - 1, vy - 1, vw + 2, vh + 2);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.strokeRect(vx - 3, vy - 3, vw + 6, vh + 6);
  ctx.restore();
}

function buildHwTiles(
  b: BenchmarkRecord,
  samples: BenchmarkSamplePoint[],
  hardware: HardwareInfo | null | undefined,
) {
  const vram = formatVramUsage(b.vramMaxMb, hardware);
  const sysRamMax = resolveSysRamMaxMb(b, samples);
  const ramPeak = formatRamPeakDisplay(b.gameRamMaxMb, sysRamMax, hardware);

  return [
    {
      label: "CPU MAX / POWER",
      val: `${fmt0(b.cpuTempMax, "°C")}${b.cpuPowerAvg != null ? ` / ${Math.round(b.cpuPowerAvg)}W` : ""}`,
      sub: b.cpuTempAvg != null ? `Avg Temp ${Math.round(b.cpuTempAvg)}°C` : "Package Telemetry",
      color: "#38bdf8",
      barPct: null as number | null,
    },
    {
      label: "GPU MAX / POWER",
      val: `${fmt0(b.gpuTempMax, "°C")}${b.gpuPowerAvg != null ? ` / ${Math.round(b.gpuPowerAvg)}W` : ""}`,
      sub: b.gpuTempAvg != null ? `Avg Temp ${Math.round(b.gpuTempAvg)}°C` : "Core Telemetry",
      color: "#f59e0b",
      barPct: null as number | null,
    },
    {
      label: "VRAM PEAK",
      val: vram.text,
      sub:
        vram.pct != null
          ? `${vram.pct}% of ${vram.totalMb} MB dedicated`
          : "Peak GPU Video Memory",
      color: "#c084fc",
      barPct: vram.pct,
    },
    {
      label: "RAM PEAK (GAME / SYS)",
      val: ramPeak.primaryText,
      sub: ramPeak.sysLine,
      color: "#22d3ee",
      barPct: ramPeak.pct,
    },
  ];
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

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#080c13");
  bg.addColorStop(0.55, "#0d1522");
  bg.addColorStop(1, "#081214");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const heroBg = bannerImg ?? coverImg;
  if (heroBg) {
    ctx.save();
    ctx.globalAlpha = 0.22;
    drawCoverImage(ctx, heroBg, 0, 0, W, includeVideoSlot ? 240 : 400);
    ctx.restore();

    const fadeH = includeVideoSlot ? 250 : 420;
    const fade = ctx.createLinearGradient(0, 0, 0, fadeH);
    fade.addColorStop(0, "rgba(8, 12, 19, 0.35)");
    fade.addColorStop(0.75, "rgba(11, 18, 29, 0.90)");
    fade.addColorStop(1, "rgba(13, 21, 34, 1.0)");
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, W, fadeH);
  }

  const glow1 = ctx.createRadialGradient(340, 200, 20, 340, 200, 640);
  glow1.addColorStop(0, "rgba(16, 185, 129, 0.14)");
  glow1.addColorStop(1, "rgba(16, 185, 129, 0)");
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, W, H);

  const glow2 = ctx.createRadialGradient(1660, 860, 20, 1660, 860, 600);
  glow2.addColorStop(0, "rgba(245, 158, 11, 0.10)");
  glow2.addColorStop(1, "rgba(245, 158, 11, 0)");
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);

  const accentBar = ctx.createLinearGradient(0, 0, W, 0);
  accentBar.addColorStop(0, "#10b981");
  accentBar.addColorStop(0.5, "#34d399");
  accentBar.addColorStop(1, "#f59e0b");
  ctx.fillStyle = accentBar;
  ctx.fillRect(0, 0, W, 8);

  const totalRamLabel = formatTotalRamGb(hardware?.ramTotalMb);
  const ramSpec = totalRamLabel
    ? `RAM: ${totalRamLabel}${hardware?.ramShortLabel ? ` ${hardware.ramShortLabel}` : ""}`
    : null;
  const specsRaw = [
    b.cpuName ? `CPU: ${b.cpuName}` : null,
    b.gpuName ? `GPU: ${b.gpuName}` : null,
    ramSpec,
  ]
    .filter(Boolean)
    .join("   ·   ");

  const hwTiles = buildHwTiles(b, samples, hardware);

  // --- MODE A: Desktop 1080p Studio Frame with exact 1280x720 (720p) Transparent Video Cutout ---
  if (includeVideoSlot) {
    const pad = 48;
    const innerW = W - pad * 2; // 1824

    // Compact Top Header (y: 30..150)
    const coverX = pad;
    const coverY = 32;
    const coverW = 224;
    const coverH = 112;
    ctx.save();
    drawRoundedRect(ctx, coverX, coverY, coverW, coverH, 14);
    ctx.clip();
    if (coverImg) {
      drawCoverImage(ctx, coverImg, coverX, coverY, coverW, coverH);
    } else {
      const fb = ctx.createLinearGradient(coverX, coverY, coverX + coverW, coverY + coverH);
      fb.addColorStop(0, "#112220");
      fb.addColorStop(1, "#1e293b");
      ctx.fillStyle = fb;
      ctx.fillRect(coverX, coverY, coverW, coverH);
      const initials =
        b.gameName
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0]?.toUpperCase() ?? "")
          .join("") || "IGT";
      ctx.fillStyle = "rgba(52, 211, 153, 0.9)";
      ctx.font = "800 40px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(initials, coverX + coverW / 2, coverY + coverH / 2 + 14);
      ctx.textAlign = "left";
    }
    ctx.restore();
    drawRoundedRect(ctx, coverX, coverY, coverW, coverH, 14);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const headX = coverX + coverW + 24;
    drawRoundedRect(ctx, headX, 34, 240, 30, 8);
    ctx.fillStyle = "rgba(16, 185, 129, 0.16)";
    ctx.fill();
    ctx.strokeStyle = "rgba(16, 185, 129, 0.45)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#34d399";
    ctx.font = "700 13px 'Segoe UI', sans-serif";
    ctx.fillText("IGT · BENCHMARK REPORT", headX + 18, 54);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "800 42px 'Segoe UI', sans-serif";
    const maxTitleW = W - headX - pad;
    let title = b.gameName;
    while (ctx.measureText(title).width > maxTitleW && title.length > 4) {
      title = `${title.slice(0, -2)}…`;
    }
    ctx.fillText(title, headX, 108);

    const pills = [
      `${b.durationS}s Run`,
      b.graphicsApi || null,
      b.resolution || null,
      b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms avg frametime` : null,
    ].filter((x): x is string => Boolean(x));
    let pillX = headX;
    const pillY = 120;
    ctx.font = "700 14px 'Consolas', 'Segoe UI', monospace";
    for (const text of pills) {
      const pw = ctx.measureText(text).width + 22;
      drawRoundedRect(ctx, pillX, pillY, pw, 28, 7);
      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.14)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(text, pillX + 11, pillY + 19);
      pillX += pw + 10;
    }

    // Right Telemetry Sidebar (x: 1358..1872, w: 514, y: 176..896, h: 720 — matches 720p video height)
    const sx = 1358;
    const sw = 514;

    // 1. AVG FPS Hero Card (514 x 200)
    const avgY = 176;
    const avgH = 200;
    drawRoundedRect(ctx, sx, avgY, sw, avgH, 18);
    ctx.fillStyle = "rgba(16, 185, 129, 0.10)";
    ctx.fill();
    ctx.strokeStyle = "rgba(16, 185, 129, 0.40)";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "700 15px 'Segoe UI', sans-serif";
    ctx.fillText("AVERAGE FPS", sx + 26, avgY + 36);

    ctx.fillStyle = "#10b981";
    ctx.font = "800 84px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(fmt1(b.fpsAvg), sx + 26, avgY + 128);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 16px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(`Min ${fmt0(b.fpsMin)}  ·  Max ${fmt0(b.fpsMax)}`, sx + 26, avgY + 170);

    ctx.textAlign = "right";
    ctx.fillStyle = "#34d399";
    ctx.font = "600 16px 'Consolas', monospace";
    ctx.fillText(
      b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms avg` : `${b.durationS}s`,
      sx + sw - 26,
      avgY + 170,
    );
    ctx.textAlign = "left";

    // 2. 1% Low & 0.1% Low Side-by-Side (248 x 148 each)
    const lowY = 396;
    const lowH = 148;
    const lowW = (sw - 18) / 2; // 248
    const lowCards = [
      {
        label: "1% LOW FPS",
        val: fmt1(b.fpsLow1),
        sub: "99th pct frametime",
        color: "#f59e0b",
        bg: "rgba(245, 158, 11, 0.09)",
        border: "rgba(245, 158, 11, 0.34)",
      },
      {
        label: "0.1% LOW FPS",
        val: fmt1(b.fpsLow01),
        sub: "Micro-stutter floor",
        color: "#fb923c",
        bg: "rgba(251, 146, 60, 0.09)",
        border: "rgba(251, 146, 60, 0.34)",
      },
    ];
    lowCards.forEach((c, idx) => {
      const cx = sx + idx * (lowW + 18);
      drawRoundedRect(ctx, cx, lowY, lowW, lowH, 16);
      ctx.fillStyle = c.bg;
      ctx.fill();
      ctx.strokeStyle = c.border;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = "#cbd5e1";
      ctx.font = "700 13px 'Segoe UI', sans-serif";
      ctx.fillText(c.label, cx + 20, lowY + 32);

      ctx.fillStyle = c.color;
      ctx.font = "800 50px 'Consolas', 'Segoe UI', monospace";
      ctx.fillText(c.val, cx + 20, lowY + 96);

      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 13px 'Segoe UI', sans-serif";
      ctx.fillText(c.sub, cx + 20, lowY + 126);
    });

    // 3. FPS Timeline Sparkline (514 x 332, bottoms out cleanly at y = 896)
    drawFpsSparkline(ctx, samples, b.fpsAvg, sx, 564, sw, 332, 1.12);

    // Bottom Row: 4 Full-Width Hardware Telemetry Tiles (441 x 108 each, y: 918..1026)
    const rowY = 918;
    const tileH = 108;
    const tileGap = 20;
    const tileW = (innerW - tileGap * 3) / 4; // 441
    hwTiles.forEach((tile, i) => {
      const tx = pad + i * (tileW + tileGap);
      drawRoundedRect(ctx, tx, rowY, tileW, tileH, 16);
      ctx.fillStyle = "rgba(15, 23, 42, 0.84)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.09)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = "#94a3b8";
      ctx.font = "700 12px 'Segoe UI', sans-serif";
      ctx.fillText(tile.label, tx + 20, rowY + 26);

      ctx.fillStyle = tile.color;
      ctx.font = "700 28px 'Consolas', 'Segoe UI', monospace";
      ctx.fillText(tile.val, tx + 20, rowY + 60);

      ctx.fillStyle = "#cbd5e1";
      ctx.font = "500 13px 'Segoe UI', sans-serif";
      ctx.fillText(tile.sub, tx + 20, rowY + 84);

      if (tile.barPct != null) {
        const bx = tx + 20;
        const by = rowY + 93;
        const bw = tileW - 40;
        const bh = 6;
        drawRoundedRect(ctx, bx, by, bw, bh, 3);
        ctx.fillStyle = "rgba(255,255,255,0.10)";
        ctx.fill();
        const fillW = Math.max(6, (bw * tile.barPct) / 100);
        drawRoundedRect(ctx, bx, by, fillW, bh, 3);
        ctx.fillStyle = tile.color;
        ctx.fill();
      }
    });

    // Footer Specs & Watermark (y: 1058)
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 16px 'Consolas', 'Segoe UI', monospace";
    let specs = specsRaw || "Windows PC Hardware Profile";
    const maxSpecW = innerW - 340;
    while (ctx.measureText(specs).width > maxSpecW && specs.length > 8) {
      specs = `${specs.slice(0, -2)}…`;
    }
    ctx.fillText(specs, pad, 1058);

    ctx.fillStyle = "#64748b";
    ctx.font = "600 16px 'Segoe UI', sans-serif";
    ctx.textAlign = "right";
    ctx.fillText("Recorded by In Game Tracker", W - pad, 1058);
    ctx.textAlign = "left";

    // Punch exact 1280 x 720 (720p) transparent video slot on the left (x: 48..1328, y: 176..896)
    punchTransparentVideoSlot(ctx, 48, 176, 1280, 720);

    return canvas.toDataURL("image/png");
  }

  // --- MODE B: Standard Full HD 1080p Desktop Share Card (1920 x 1080) ---
  const pad = 72;
  const innerW = W - pad * 2; // 1776

  ctx.strokeStyle = "rgba(255,255,255,0.09)";
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, 28, 30, W - 56, H - 60, 28);
  ctx.stroke();

  // Header Left: Cover Art (340 x 170)
  const coverX = pad;
  const coverY = 66;
  const coverW = 340;
  const coverH = 170;
  ctx.save();
  drawRoundedRect(ctx, coverX, coverY, coverW, coverH, 18);
  ctx.clip();
  if (coverImg) {
    drawCoverImage(ctx, coverImg, coverX, coverY, coverW, coverH);
  } else {
    const fb = ctx.createLinearGradient(coverX, coverY, coverX + coverW, coverY + coverH);
    fb.addColorStop(0, "#112220");
    fb.addColorStop(1, "#1e293b");
    ctx.fillStyle = fb;
    ctx.fillRect(coverX, coverY, coverW, coverH);

    const initials =
      b.gameName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() ?? "")
        .join("") || "IGT";
    ctx.fillStyle = "rgba(52, 211, 153, 0.9)";
    ctx.font = "800 58px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(initials, coverX + coverW / 2, coverY + coverH / 2 + 20);
    ctx.textAlign = "left";
  }
  ctx.restore();
  drawRoundedRect(ctx, coverX, coverY, coverW, coverH, 18);
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Header Right
  const headX = coverX + coverW + 36;
  drawRoundedRect(ctx, headX, 68, 280, 38, 10);
  ctx.fillStyle = "rgba(16, 185, 129, 0.16)";
  ctx.fill();
  ctx.strokeStyle = "rgba(16, 185, 129, 0.45)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#34d399";
  ctx.font = "700 16px 'Segoe UI', sans-serif";
  ctx.fillText("IGT · BENCHMARK REPORT", headX + 20, 93);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "800 58px 'Segoe UI', sans-serif";
  const maxTitleW = W - headX - pad;
  let title = b.gameName;
  while (ctx.measureText(title).width > maxTitleW && title.length > 4) {
    title = `${title.slice(0, -2)}…`;
  }
  ctx.fillText(title, headX, 174);

  const metaParts = [
    `${b.durationS}s Run`,
    b.graphicsApi || null,
    b.resolution || null,
    b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms avg frametime` : null,
  ].filter(Boolean);
  ctx.fillStyle = "#cbd5e1";
  ctx.font = "600 22px 'Consolas', 'Segoe UI', monospace";
  ctx.fillText(metaParts.join("  ·  "), headX, 222);

  // 3 Hero FPS Metric Cards (568 x 204 each)
  const heroCards = [
    {
      label: "AVG FPS",
      val: fmt1(b.fpsAvg),
      sub: `Min ${fmt0(b.fpsMin)}  ·  Max ${fmt0(b.fpsMax)}`,
      color: "#10b981",
      bg: "rgba(16, 185, 129, 0.09)",
      border: "rgba(16, 185, 129, 0.36)",
    },
    {
      label: "1% LOW FPS",
      val: fmt1(b.fpsLow1),
      sub: "99th percentile frametime",
      color: "#f59e0b",
      bg: "rgba(245, 158, 11, 0.08)",
      border: "rgba(245, 158, 11, 0.32)",
    },
    {
      label: "0.1% LOW FPS",
      val: fmt1(b.fpsLow01),
      sub: "Micro-stutter floor",
      color: "#fb923c",
      bg: "rgba(251, 146, 60, 0.08)",
      border: "rgba(251, 146, 60, 0.32)",
    },
  ];

  const cardY = 276;
  const cardGap = 36;
  const cardW = (innerW - cardGap * 2) / 3; // 568
  const cardH = 204;
  heroCards.forEach((c, idx) => {
    const cx = pad + idx * (cardW + cardGap);
    drawRoundedRect(ctx, cx, cardY, cardW, cardH, 22);
    ctx.fillStyle = c.bg;
    ctx.fill();
    ctx.strokeStyle = c.border;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "700 18px 'Segoe UI', sans-serif";
    ctx.fillText(c.label, cx + 32, cardY + 42);

    ctx.fillStyle = c.color;
    ctx.font = "800 84px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(c.val, cx + 32, cardY + 138);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 20px 'Segoe UI', sans-serif";
    ctx.fillText(c.sub, cx + 32, cardY + 178);
  });

  // Middle Row (y: 516..888, h: 372)
  const midY = 516;
  const midH = 372;
  const graphW = 1008;
  drawFpsSparkline(ctx, samples, b.fpsAvg, pad, midY, graphW, midH, 1.45);

  const hwX = pad + graphW + 32; // 1112
  const tileGap = 24;
  const tileW = (innerW - graphW - 32 - tileGap) / 2; // 356
  const tileH = (midH - tileGap) / 2; // 174

  hwTiles.forEach((tile, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const tx = hwX + col * (tileW + tileGap);
    const ty = midY + row * (tileH + tileGap);
    drawRoundedRect(ctx, tx, ty, tileW, tileH, 20);
    ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.09)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "700 15px 'Segoe UI', sans-serif";
    ctx.fillText(tile.label, tx + 24, ty + 36);

    ctx.fillStyle = tile.color;
    const fontSize = tile.val.length > 13 ? 28 : 34;
    ctx.font = `700 ${fontSize}px 'Consolas', 'Segoe UI', monospace`;
    ctx.fillText(tile.val, tx + 24, ty + 90);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "500 16px 'Segoe UI', sans-serif";
    ctx.fillText(tile.sub, tx + 24, ty + 126);

    if (tile.barPct != null) {
      const bx = tx + 24;
      const by = ty + 144;
      const bw = tileW - 48;
      const bh = 9;
      drawRoundedRect(ctx, bx, by, bw, bh, 4.5);
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      ctx.fill();
      const fillW = Math.max(8, (bw * tile.barPct) / 100);
      drawRoundedRect(ctx, bx, by, fillW, bh, 4.5);
      ctx.fillStyle = tile.color;
      ctx.fill();
    }
  });

  // Footer
  ctx.strokeStyle = "rgba(255,255,255,0.09)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad, 932);
  ctx.lineTo(W - pad, 932);
  ctx.stroke();

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "600 20px 'Consolas', 'Segoe UI', monospace";
  let specs = specsRaw || "Windows PC Hardware Profile";
  const maxSpecW = innerW - 420;
  while (ctx.measureText(specs).width > maxSpecW && specs.length > 8) {
    specs = `${specs.slice(0, -2)}…`;
  }
  ctx.fillText(specs, pad, 992);

  ctx.fillStyle = "#64748b";
  ctx.font = "600 20px 'Segoe UI', sans-serif";
  ctx.textAlign = "right";
  ctx.fillText("Recorded by In Game Tracker", W - pad, 992);
  ctx.textAlign = "left";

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

  // Base dark background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#080c13");
  bg.addColorStop(0.45, "#0c1421");
  bg.addColorStop(1, "#081214");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Top Hero Cover Banner (full-bleed 1080 x 390 logical -> 2160 x 780 physical)
  const bannerH = 390;
  if (bannerImg) {
    ctx.save();
    drawCoverImage(ctx, bannerImg, 0, 0, W, bannerH);
    ctx.restore();

    const bannerFade = ctx.createLinearGradient(0, 0, 0, bannerH + 20);
    bannerFade.addColorStop(0, "rgba(8, 12, 19, 0.55)");
    bannerFade.addColorStop(0.45, "rgba(8, 12, 19, 0.35)");
    bannerFade.addColorStop(0.82, "rgba(11, 18, 30, 0.92)");
    bannerFade.addColorStop(1, "rgba(12, 20, 33, 1.0)");
    ctx.fillStyle = bannerFade;
    ctx.fillRect(0, 0, W, bannerH + 20);
  } else {
    const glow = ctx.createRadialGradient(W / 2, 140, 20, W / 2, 140, 520);
    glow.addColorStop(0, "rgba(16, 185, 129, 0.24)");
    glow.addColorStop(1, "rgba(16, 185, 129, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, bannerH);
  }

  // Top 8px brand accent bar
  const accentBar = ctx.createLinearGradient(0, 0, W, 0);
  accentBar.addColorStop(0, "#10b981");
  accentBar.addColorStop(0.5, "#34d399");
  accentBar.addColorStop(1, "#f59e0b");
  ctx.fillStyle = accentBar;
  ctx.fillRect(0, 0, W, 8);

  // Subtle ambient lower glow
  const lowerGlow = ctx.createRadialGradient(W * 0.85, H * 0.8, 10, W * 0.85, H * 0.8, 460);
  lowerGlow.addColorStop(0, "rgba(245, 158, 11, 0.10)");
  lowerGlow.addColorStop(1, "rgba(245, 158, 11, 0)");
  ctx.fillStyle = lowerGlow;
  ctx.fillRect(0, 0, W, H);

  // Top floating badge
  drawRoundedRect(ctx, pad, 42, 268, 38, 10);
  ctx.fillStyle = "rgba(8, 12, 19, 0.72)";
  ctx.fill();
  ctx.strokeStyle = "rgba(52, 211, 153, 0.55)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#34d399";
  ctx.font = "700 15px 'Segoe UI', sans-serif";
  ctx.fillText("IGT · BENCHMARK REPORT", pad + 20, 66);

  // Game Title & Metadata Pills over bottom of hero banner
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 50px 'Segoe UI', sans-serif";
  let title = b.gameName;
  while (ctx.measureText(title).width > innerW && title.length > 4) {
    title = `${title.slice(0, -2)}…`;
  }
  ctx.fillText(title, pad, 314);

  const pills = [
    `${b.durationS}s Run`,
    b.graphicsApi || null,
    b.resolution || null,
    b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms avg` : null,
  ].filter((x): x is string => Boolean(x));

  let pillX = pad;
  const pillY = 334;
  ctx.font = "700 15px 'Consolas', 'Segoe UI', monospace";
  for (const text of pills) {
    const tw = ctx.measureText(text).width;
    const pw = tw + 26;
    drawRoundedRect(ctx, pillX, pillY, pw, 32, 8);
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(text, pillX + 13, pillY + 21);
    pillX += pw + 10;
  }

  // Hero AVG FPS Banner Card (984 x 138)
  const avgY = 404;
  const avgH = 138;
  drawRoundedRect(ctx, pad, avgY, innerW, avgH, 20);
  ctx.fillStyle = "rgba(16, 185, 129, 0.10)";
  ctx.fill();
  ctx.strokeStyle = "rgba(16, 185, 129, 0.42)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "700 15px 'Segoe UI', sans-serif";
  ctx.fillText("AVERAGE FPS", pad + 28, avgY + 36);

  ctx.fillStyle = "#10b981";
  ctx.font = "800 72px 'Consolas', 'Segoe UI', monospace";
  ctx.fillText(fmt1(b.fpsAvg), pad + 28, avgY + 112);

  // Right-side Min / Max / Frametime stats inside AVG FPS card
  const rightX = W - pad - 28;
  ctx.textAlign = "right";
  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 15px 'Segoe UI', sans-serif";
  ctx.fillText("MIN / MAX FPS", rightX, avgY + 38);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "700 28px 'Consolas', monospace";
  ctx.fillText(`${fmt0(b.fpsMin)}  /  ${fmt0(b.fpsMax)}`, rightX, avgY + 74);
  ctx.fillStyle = "#34d399";
  ctx.font = "600 16px 'Consolas', monospace";
  ctx.fillText(
    b.frametimeAvgMs != null ? `Avg Frametime: ${b.frametimeAvgMs.toFixed(1)} ms` : `${b.durationS}s capture`,
    rightX,
    avgY + 108,
  );
  ctx.textAlign = "left";

  // 1% Low & 0.1% Low Side-by-Side (480 x 118 each)
  const lowY = avgY + avgH + 20;
  const lowH = 118;
  const halfW = (innerW - 24) / 2;
  const lowCards = [
    {
      label: "1% LOW FPS",
      val: fmt1(b.fpsLow1),
      sub: "99th percentile frametime",
      color: "#f59e0b",
      bg: "rgba(245, 158, 11, 0.09)",
      border: "rgba(245, 158, 11, 0.35)",
    },
    {
      label: "0.1% LOW FPS",
      val: fmt1(b.fpsLow01),
      sub: "Micro-stutter floor",
      color: "#fb923c",
      bg: "rgba(251, 146, 60, 0.09)",
      border: "rgba(251, 146, 60, 0.35)",
    },
  ];
  lowCards.forEach((c, idx) => {
    const cx = pad + idx * (halfW + 24);
    drawRoundedRect(ctx, cx, lowY, halfW, lowH, 18);
    ctx.fillStyle = c.bg;
    ctx.fill();
    ctx.strokeStyle = c.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "700 14px 'Segoe UI', sans-serif";
    ctx.fillText(c.label, cx + 24, lowY + 32);

    ctx.fillStyle = c.color;
    ctx.font = "800 50px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(c.val, cx + 24, lowY + 86);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 13px 'Segoe UI', sans-serif";
    ctx.fillText(c.sub, cx + 24, lowY + 106);
  });

  // FPS Timeline Graph (full width 984 x 220)
  const graphY = lowY + lowH + 22;
  const graphH = 220;
  drawFpsSparkline(ctx, samples, b.fpsAvg, pad, graphY, innerW, graphH);

  // 2x2 Rich Hardware Telemetry Cards (480 x 124 each)
  const hwY = graphY + graphH + 22;
  const tileH = 124;
  const hwTiles = buildHwTiles(b, samples, hardware);

  hwTiles.forEach((tile, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const tx = pad + col * (halfW + 24);
    const ty = hwY + row * (tileH + 20);
    drawRoundedRect(ctx, tx, ty, halfW, tileH, 18);
    ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.09)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "700 13px 'Segoe UI', sans-serif";
    ctx.fillText(tile.label, tx + 24, ty + 30);

    ctx.fillStyle = tile.color;
    ctx.font = "700 32px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(tile.val, tx + 24, ty + 70);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "500 14px 'Segoe UI', sans-serif";
    ctx.fillText(tile.sub, tx + 24, ty + 96);

    if (tile.barPct != null) {
      const bx = tx + 24;
      const by = ty + 106;
      const bw = halfW - 48;
      const bh = 7;
      drawRoundedRect(ctx, bx, by, bw, bh, 3.5);
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      ctx.fill();
      const fillW = Math.max(6, (bw * tile.barPct) / 100);
      drawRoundedRect(ctx, bx, by, fillW, bh, 3.5);
      ctx.fillStyle = tile.color;
      ctx.fill();
    }
  });

  // Hardware Spec Footer Box + Brand Watermark
  const footY = hwY + tileH * 2 + 44;
  drawRoundedRect(ctx, pad, footY, innerW, 74, 14);
  ctx.fillStyle = "rgba(15, 23, 42, 0.65)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const totalRamLabel = formatTotalRamGb(hardware?.ramTotalMb);
  const ramSpec = totalRamLabel
    ? `RAM: ${totalRamLabel}${hardware?.ramShortLabel ? ` ${hardware.ramShortLabel}` : ""}`
    : null;
  const line1 = [b.cpuName ? `CPU: ${b.cpuName}` : null, b.gpuName ? `GPU: ${b.gpuName}` : null]
    .filter(Boolean)
    .join("   ·   ");
  const line2 = ramSpec || "Windows PC Hardware Profile";

  ctx.textAlign = "center";
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "600 16px 'Consolas', 'Segoe UI', monospace";
  ctx.fillText(line1 || "Windows PC Hardware Profile", W / 2, footY + 31);
  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 15px 'Consolas', 'Segoe UI', monospace";
  ctx.fillText(line2, W / 2, footY + 56);

  ctx.fillStyle = "#64748b";
  ctx.font = "600 16px 'Segoe UI', sans-serif";
  ctx.fillText("Recorded by In Game Tracker", W / 2, H - 24);
  ctx.textAlign = "left";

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

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#080c13");
  bg.addColorStop(0.5, "#0c1421");
  bg.addColorStop(1, "#071113");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Top 10px brand accent bar
  const accentBar = ctx.createLinearGradient(0, 0, W, 0);
  accentBar.addColorStop(0, "#10b981");
  accentBar.addColorStop(0.5, "#34d399");
  accentBar.addColorStop(1, "#f59e0b");

  const heroBg = bannerImg ?? coverImg;

  // --- MODE A: IG 9:16 with Centered 16:9 Transparent Video Cutout (984 x 554 logical -> 1968 x 1108 physical) ---
  if (includeVideoSlot) {
    if (heroBg) {
      ctx.save();
      ctx.globalAlpha = 0.24;
      drawCoverImage(ctx, heroBg, 0, 0, W, 380);
      ctx.restore();

      const fade = ctx.createLinearGradient(0, 0, 0, 400);
      fade.addColorStop(0, "rgba(8, 12, 19, 0.55)");
      fade.addColorStop(0.75, "rgba(11, 18, 30, 0.94)");
      fade.addColorStop(1, "rgba(12, 20, 33, 1.0)");
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, W, 400);
    }

    ctx.fillStyle = accentBar;
    ctx.fillRect(0, 0, W, 10);

    const lowerGlow = ctx.createRadialGradient(W * 0.82, H * 0.8, 20, W * 0.82, H * 0.8, 500);
    lowerGlow.addColorStop(0, "rgba(245, 158, 11, 0.10)");
    lowerGlow.addColorStop(1, "rgba(245, 158, 11, 0)");
    ctx.fillStyle = lowerGlow;
    ctx.fillRect(0, 0, W, H);

    // Safe-zone top badge (below IG Story header bar)
    drawRoundedRect(ctx, pad, 108, 274, 38, 10);
    ctx.fillStyle = "rgba(8, 12, 19, 0.78)";
    ctx.fill();
    ctx.strokeStyle = "rgba(52, 211, 153, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = "#34d399";
    ctx.font = "700 15px 'Segoe UI', sans-serif";
    ctx.fillText("IGT · BENCHMARK REPORT", pad + 22, 132);

    // Compact Cover Art (224 x 112) + Game Title + Meta Pills (y: 168..280)
    const coverX = pad;
    const coverY = 168;
    const coverW = 224;
    const coverH = 112;
    ctx.save();
    drawRoundedRect(ctx, coverX, coverY, coverW, coverH, 14);
    ctx.clip();
    if (coverImg) {
      drawCoverImage(ctx, coverImg, coverX, coverY, coverW, coverH);
    } else {
      const fb = ctx.createLinearGradient(coverX, coverY, coverX + coverW, coverY + coverH);
      fb.addColorStop(0, "#112220");
      fb.addColorStop(1, "#1e293b");
      ctx.fillStyle = fb;
      ctx.fillRect(coverX, coverY, coverW, coverH);
      const initials =
        b.gameName
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0]?.toUpperCase() ?? "")
          .join("") || "IGT";
      ctx.fillStyle = "rgba(52, 211, 153, 0.9)";
      ctx.font = "800 40px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(initials, coverX + coverW / 2, coverY + coverH / 2 + 14);
      ctx.textAlign = "left";
    }
    ctx.restore();
    drawRoundedRect(ctx, coverX, coverY, coverW, coverH, 14);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const headX = coverX + coverW + 24;
    const maxTitleW = W - pad - headX;
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 44px 'Segoe UI', sans-serif";
    let title = b.gameName;
    while (ctx.measureText(title).width > maxTitleW && title.length > 4) {
      title = `${title.slice(0, -2)}…`;
    }
    ctx.fillText(title, headX, 224);

    const pills = [
      `${b.durationS}s Run`,
      b.graphicsApi || null,
      b.resolution || null,
    ].filter((x): x is string => Boolean(x));
    let pillX = headX;
    const pillY = 244;
    ctx.font = "700 15px 'Consolas', 'Segoe UI', monospace";
    for (const text of pills) {
      const pw = ctx.measureText(text).width + 24;
      if (pillX + pw > W - pad) break;
      drawRoundedRect(ctx, pillX, pillY, pw, 32, 8);
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(text, pillX + 12, pillY + 21);
      pillX += pw + 10;
    }

    // Hero AVG FPS Banner Card (y: 302..446, h: 144)
    const avgY = 302;
    const avgH = 144;
    drawRoundedRect(ctx, pad, avgY, innerW, avgH, 20);
    ctx.fillStyle = "rgba(16, 185, 129, 0.11)";
    ctx.fill();
    ctx.strokeStyle = "rgba(16, 185, 129, 0.44)";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "700 15px 'Segoe UI', sans-serif";
    ctx.fillText("AVERAGE FPS", pad + 28, avgY + 36);

    ctx.fillStyle = "#10b981";
    ctx.font = "800 76px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(fmt1(b.fpsAvg), pad + 28, avgY + 116);

    const rightX = W - pad - 28;
    ctx.textAlign = "right";
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 15px 'Segoe UI', sans-serif";
    ctx.fillText("MIN / MAX FPS", rightX, avgY + 40);
    ctx.fillStyle = "#f8fafc";
    ctx.font = "700 30px 'Consolas', monospace";
    ctx.fillText(`${fmt0(b.fpsMin)}  /  ${fmt0(b.fpsMax)}`, rightX, avgY + 80);
    ctx.fillStyle = "#34d399";
    ctx.font = "600 17px 'Consolas', monospace";
    ctx.fillText(
      b.frametimeAvgMs != null ? `Avg Frametime: ${b.frametimeAvgMs.toFixed(1)} ms` : `${b.durationS}s capture`,
      rightX,
      avgY + 116,
    );
    ctx.textAlign = "left";

    // 1% Low & 0.1% Low Side-by-Side (y: 468..602, h: 134)
    const lowY = 468;
    const lowH = 134;
    const halfW = (innerW - 24) / 2;
    const lowCards = [
      {
        label: "1% LOW FPS",
        val: fmt1(b.fpsLow1),
        sub: "99th percentile frametime",
        color: "#f59e0b",
        bg: "rgba(245, 158, 11, 0.09)",
        border: "rgba(245, 158, 11, 0.36)",
      },
      {
        label: "0.1% LOW FPS",
        val: fmt1(b.fpsLow01),
        sub: "Micro-stutter floor",
        color: "#fb923c",
        bg: "rgba(251, 146, 60, 0.09)",
        border: "rgba(251, 146, 60, 0.36)",
      },
    ];
    lowCards.forEach((c, idx) => {
      const cx = pad + idx * (halfW + 24);
      drawRoundedRect(ctx, cx, lowY, halfW, lowH, 18);
      ctx.fillStyle = c.bg;
      ctx.fill();
      ctx.strokeStyle = c.border;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = "#cbd5e1";
      ctx.font = "700 14px 'Segoe UI', sans-serif";
      ctx.fillText(c.label, cx + 24, lowY + 32);

      ctx.fillStyle = c.color;
      ctx.font = "800 54px 'Consolas', 'Segoe UI', monospace";
      ctx.fillText(c.val, cx + 24, lowY + 94);

      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 14px 'Segoe UI', sans-serif";
      ctx.fillText(c.sub, cx + 24, lowY + 118);
    });

    // --- CENTER 16:9 VIDEO SLOT: x = 48, y = 640, w = 984, h = 554 (bottom = 1194) ---

    // Below Video Slot: FPS Timeline Graph (y: 1224..1396, h: 172)
    drawFpsSparkline(ctx, samples, b.fpsAvg, pad, 1224, innerW, 172, 1.0);

    // 2x2 Hardware Telemetry Tiles (y: 1418..1674, h: 118 each)
    const hwY = 1418;
    const tileH = 118;
    const hwTiles = buildHwTiles(b, samples, hardware);
    hwTiles.forEach((tile, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const tx = pad + col * (halfW + 24);
      const ty = hwY + row * (tileH + 20);
      drawRoundedRect(ctx, tx, ty, halfW, tileH, 18);
      ctx.fillStyle = "rgba(15, 23, 42, 0.84)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.09)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = "#94a3b8";
      ctx.font = "700 13px 'Segoe UI', sans-serif";
      ctx.fillText(tile.label, tx + 24, ty + 28);

      ctx.fillStyle = tile.color;
      ctx.font = "700 30px 'Consolas', 'Segoe UI', monospace";
      ctx.fillText(tile.val, tx + 24, ty + 66);

      ctx.fillStyle = "#cbd5e1";
      ctx.font = "500 14px 'Segoe UI', sans-serif";
      ctx.fillText(tile.sub, tx + 24, ty + 90);

      if (tile.barPct != null) {
        const bx = tx + 24;
        const by = ty + 100;
        const bw = halfW - 48;
        const bh = 7;
        drawRoundedRect(ctx, bx, by, bw, bh, 3.5);
        ctx.fillStyle = "rgba(255,255,255,0.10)";
        ctx.fill();
        const fillW = Math.max(6, (bw * tile.barPct) / 100);
        drawRoundedRect(ctx, bx, by, fillW, bh, 3.5);
        ctx.fillStyle = tile.color;
        ctx.fill();
      }
    });

    // Hardware Spec Footer Box + Watermark (kept above IG Story reply bar)
    const footY = 1696;
    drawRoundedRect(ctx, pad, footY, innerW, 88, 16);
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.09)";
    ctx.lineWidth = 1;
    ctx.stroke();

    const totalRamLabel = formatTotalRamGb(hardware?.ramTotalMb);
    const ramSpec = totalRamLabel
      ? `RAM: ${totalRamLabel}${hardware?.ramShortLabel ? ` ${hardware.ramShortLabel}` : ""}`
      : null;
    const line1 = [b.cpuName ? `CPU: ${b.cpuName}` : null, b.gpuName ? `GPU: ${b.gpuName}` : null]
      .filter(Boolean)
      .join("   ·   ");
    const line2 = ramSpec || "Windows PC Hardware Profile";

    ctx.textAlign = "center";
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 17px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(line1 || "Windows PC Hardware Profile", W / 2, footY + 36);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 16px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(line2, W / 2, footY + 68);

    ctx.fillStyle = "#64748b";
    ctx.font = "600 17px 'Segoe UI', sans-serif";
    ctx.fillText("Recorded by In Game Tracker", W / 2, footY + 126);
    ctx.textAlign = "left";

    // Punch centered 16:9 transparent video cutout (984 x 554) right in the middle
    punchTransparentVideoSlot(ctx, pad, 640, innerW, 554);

    return canvas.toDataURL("image/png");
  }

  // --- MODE B: Standard IG 9:16 Share Card (no video slot) ---
  // Full-bleed Hero Cover Banner (1080 x 560 logical -> 2160 x 1120 physical)
  const bannerH = 560;
  if (heroBg) {
    ctx.save();
    drawCoverImage(ctx, heroBg, 0, 0, W, bannerH);
    ctx.restore();

    const bannerFade = ctx.createLinearGradient(0, 0, 0, bannerH + 24);
    bannerFade.addColorStop(0, "rgba(8, 12, 19, 0.65)");
    bannerFade.addColorStop(0.45, "rgba(8, 12, 19, 0.35)");
    bannerFade.addColorStop(0.82, "rgba(11, 18, 30, 0.94)");
    bannerFade.addColorStop(1, "rgba(12, 20, 33, 1.0)");
    ctx.fillStyle = bannerFade;
    ctx.fillRect(0, 0, W, bannerH + 24);
  } else {
    const glow = ctx.createRadialGradient(W / 2, 240, 20, W / 2, 240, 560);
    glow.addColorStop(0, "rgba(16, 185, 129, 0.24)");
    glow.addColorStop(1, "rgba(16, 185, 129, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, bannerH);
  }

  ctx.fillStyle = accentBar;
  ctx.fillRect(0, 0, W, 10);

  // Ambient lower glow
  const lowerGlow = ctx.createRadialGradient(W * 0.82, H * 0.72, 20, W * 0.82, H * 0.72, 520);
  lowerGlow.addColorStop(0, "rgba(245, 158, 11, 0.10)");
  lowerGlow.addColorStop(1, "rgba(245, 158, 11, 0)");
  ctx.fillStyle = lowerGlow;
  ctx.fillRect(0, 0, W, H);

  // Safe-zone top badge (below IG Story header bar)
  drawRoundedRect(ctx, pad, 116, 274, 40, 10);
  ctx.fillStyle = "rgba(8, 12, 19, 0.76)";
  ctx.fill();
  ctx.strokeStyle = "rgba(52, 211, 153, 0.55)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#34d399";
  ctx.font = "700 15px 'Segoe UI', sans-serif";
  ctx.fillText("IGT · BENCHMARK REPORT", pad + 22, 141);

  // Game Title & Metadata Pills
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 56px 'Segoe UI', sans-serif";
  let title = b.gameName;
  while (ctx.measureText(title).width > innerW && title.length > 4) {
    title = `${title.slice(0, -2)}…`;
  }
  ctx.fillText(title, pad, 448);

  const pills = [
    `${b.durationS}s Run`,
    b.graphicsApi || null,
    b.resolution || null,
    b.frametimeAvgMs != null ? `${b.frametimeAvgMs.toFixed(1)} ms avg` : null,
  ].filter((x): x is string => Boolean(x));

  let pillX = pad;
  const pillY = 474;
  ctx.font = "700 16px 'Consolas', 'Segoe UI', monospace";
  for (const text of pills) {
    const tw = ctx.measureText(text).width;
    const pw = tw + 28;
    drawRoundedRect(ctx, pillX, pillY, pw, 36, 9);
    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(text, pillX + 14, pillY + 23);
    pillX += pw + 12;
  }

  // Hero AVG FPS Banner Card (984 x 162)
  const avgY = 550;
  const avgH = 162;
  drawRoundedRect(ctx, pad, avgY, innerW, avgH, 22);
  ctx.fillStyle = "rgba(16, 185, 129, 0.11)";
  ctx.fill();
  ctx.strokeStyle = "rgba(16, 185, 129, 0.44)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "700 16px 'Segoe UI', sans-serif";
  ctx.fillText("AVERAGE FPS", pad + 30, avgY + 40);

  ctx.fillStyle = "#10b981";
  ctx.font = "800 84px 'Consolas', 'Segoe UI', monospace";
  ctx.fillText(fmt1(b.fpsAvg), pad + 30, avgY + 130);

  const rightX = W - pad - 30;
  ctx.textAlign = "right";
  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 16px 'Segoe UI', sans-serif";
  ctx.fillText("MIN / MAX FPS", rightX, avgY + 44);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "700 32px 'Consolas', monospace";
  ctx.fillText(`${fmt0(b.fpsMin)}  /  ${fmt0(b.fpsMax)}`, rightX, avgY + 88);
  ctx.fillStyle = "#34d399";
  ctx.font = "600 18px 'Consolas', monospace";
  ctx.fillText(
    b.frametimeAvgMs != null ? `Avg Frametime: ${b.frametimeAvgMs.toFixed(1)} ms` : `${b.durationS}s capture`,
    rightX,
    avgY + 128,
  );
  ctx.textAlign = "left";

  // 1% Low & 0.1% Low Side-by-Side (480 x 140 each)
  const lowY = avgY + avgH + 24;
  const lowH = 140;
  const halfW = (innerW - 24) / 2;
  const lowCards = [
    {
      label: "1% LOW FPS",
      val: fmt1(b.fpsLow1),
      sub: "99th percentile frametime",
      color: "#f59e0b",
      bg: "rgba(245, 158, 11, 0.09)",
      border: "rgba(245, 158, 11, 0.36)",
    },
    {
      label: "0.1% LOW FPS",
      val: fmt1(b.fpsLow01),
      sub: "Micro-stutter floor",
      color: "#fb923c",
      bg: "rgba(251, 146, 60, 0.09)",
      border: "rgba(251, 146, 60, 0.36)",
    },
  ];
  lowCards.forEach((c, idx) => {
    const cx = pad + idx * (halfW + 24);
    drawRoundedRect(ctx, cx, lowY, halfW, lowH, 20);
    ctx.fillStyle = c.bg;
    ctx.fill();
    ctx.strokeStyle = c.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "700 15px 'Segoe UI', sans-serif";
    ctx.fillText(c.label, cx + 26, lowY + 36);

    ctx.fillStyle = c.color;
    ctx.font = "800 58px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(c.val, cx + 26, lowY + 100);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 14px 'Segoe UI', sans-serif";
    ctx.fillText(c.sub, cx + 26, lowY + 124);
  });

  // Tall FPS Timeline Graph (984 x 310)
  const graphY = lowY + lowH + 28;
  const graphH = 310;
  drawFpsSparkline(ctx, samples, b.fpsAvg, pad, graphY, innerW, graphH);

  // 2x2 Rich Hardware Telemetry Cards (480 x 154 each)
  const hwY = graphY + graphH + 28;
  const tileH = 154;
  const hwTiles = buildHwTiles(b, samples, hardware);

  hwTiles.forEach((tile, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const tx = pad + col * (halfW + 24);
    const ty = hwY + row * (tileH + 24);
    drawRoundedRect(ctx, tx, ty, halfW, tileH, 20);
    ctx.fillStyle = "rgba(15, 23, 42, 0.84)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.09)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "700 14px 'Segoe UI', sans-serif";
    ctx.fillText(tile.label, tx + 26, ty + 34);

    ctx.fillStyle = tile.color;
    ctx.font = "700 36px 'Consolas', 'Segoe UI', monospace";
    ctx.fillText(tile.val, tx + 26, ty + 84);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "500 16px 'Segoe UI', sans-serif";
    ctx.fillText(tile.sub, tx + 26, ty + 116);

    if (tile.barPct != null) {
      const bx = tx + 26;
      const by = ty + 130;
      const bw = halfW - 52;
      const bh = 8;
      drawRoundedRect(ctx, bx, by, bw, bh, 4);
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      ctx.fill();
      const fillW = Math.max(8, (bw * tile.barPct) / 100);
      drawRoundedRect(ctx, bx, by, fillW, bh, 4);
      ctx.fillStyle = tile.color;
      ctx.fill();
    }
  });

  // Safe-zone Hardware Spec Footer Box & Watermark (kept above IG Story reply bar)
  const footY = hwY + tileH * 2 + 56;
  drawRoundedRect(ctx, pad, footY, innerW, 108, 18);
  ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.09)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const totalRamLabel = formatTotalRamGb(hardware?.ramTotalMb);
  const ramSpec = totalRamLabel
    ? `RAM: ${totalRamLabel}${hardware?.ramShortLabel ? ` ${hardware.ramShortLabel}` : ""}`
    : null;
  const line1 = [b.cpuName ? `CPU: ${b.cpuName}` : null, b.gpuName ? `GPU: ${b.gpuName}` : null]
    .filter(Boolean)
    .join("   ·   ");
  const line2 = ramSpec || "Windows PC Hardware Profile";

  ctx.textAlign = "center";
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "600 18px 'Consolas', 'Segoe UI', monospace";
  ctx.fillText(line1 || "Windows PC Hardware Profile", W / 2, footY + 44);
  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 17px 'Consolas', 'Segoe UI', monospace";
  ctx.fillText(line2, W / 2, footY + 80);

  ctx.fillStyle = "#64748b";
  ctx.font = "600 18px 'Segoe UI', sans-serif";
  ctx.fillText("Recorded by In Game Tracker", W / 2, footY + 150);
  ctx.textAlign = "left";

  return canvas.toDataURL("image/png");
}
