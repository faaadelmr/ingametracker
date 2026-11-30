import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const tauriConfPath = path.join(rootDir, "src-tauri", "tauri.conf.json");
const nsisDir = path.join(rootDir, "src-tauri", "nsis");

const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
const version = String(tauriConf.version || "0.2.0").replace(/[<>&"']/g, "");

/**
 * Encodes an RGBA pixel buffer (top-down) into an uncompressed 24-bit Windows BMP (bottom-up BGR).
 */
function encodeBmp24(rgba, width, height, bgRgb = [255, 255, 255]) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelArraySize = rowStride * height;
  const headerSize = 14 + 40;
  const fileSize = headerSize + pixelArraySize;
  const buf = Buffer.alloc(fileSize);

  // BITMAPFILEHEADER (14 bytes)
  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(headerSize, 10);

  // BITMAPINFOHEADER (40 bytes)
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive height = bottom-up rows (required by NSIS LoadImage)
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // 24 bpp BI_RGB
  buf.writeUInt32LE(0, 30); // BI_RGB
  buf.writeUInt32LE(pixelArraySize, 34);
  buf.writeInt32LE(2835, 38); // 72 DPI
  buf.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 4;
    const dstRow = headerSize + y * rowStride;
    for (let x = 0; x < width; x++) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 3;
      const a = rgba[si + 3] / 255;
      const inv = 1 - a;
      const r = Math.round(rgba[si] * a + bgRgb[0] * inv);
      const g = Math.round(rgba[si + 1] * a + bgRgb[1] * inv);
      const b = Math.round(rgba[si + 2] * a + bgRgb[2] * inv);
      buf[di] = b;
      buf[di + 1] = g;
      buf[di + 2] = r;
    }
  }

  return buf;
}

const assets = [
  { svg: "sidebar.svg", bmp: "sidebar.bmp", bg: [10, 13, 18] },
  { svg: "header.svg", bmp: "header.bmp", bg: [255, 255, 255] },
];

for (const item of assets) {
  const svgRaw = fs.readFileSync(path.join(nsisDir, item.svg), "utf8");
  const svgResolved = svgRaw.replace(/\{\{VERSION\}\}/g, version);
  const resvg = new Resvg(svgResolved, {
    font: {
      loadSystemFonts: true,
      defaultFontFamily: "Segoe UI",
    },
  });
  const rendered = resvg.render();
  const bmpBuf = encodeBmp24(rendered.pixels, rendered.width, rendered.height, item.bg);
  const outPath = path.join(nsisDir, item.bmp);
  fs.writeFileSync(outPath, bmpBuf);
  console.log(
    `Generated ${path.relative(rootDir, outPath)} (${rendered.width}x${rendered.height}, v${version})`,
  );
}
