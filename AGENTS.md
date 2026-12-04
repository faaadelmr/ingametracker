# AGENTS.md — In Game Tracker (IGT)

## Project Overview
Desktop app (Tauri 2 + React 19 + TypeScript + Tailwind v4 + Rust Win32) for automatic PC game tracking, active playtime, FPS/frametime benchmarking, and a native Win32 in-game HUD overlay (`v0.4.0`).

## Key File Map
- **Backend (`src-tauri/src/`):**
  - `sensors.rs`: `SensorHub`, `SensorReading`, NVML, PDH GPU 3D fallback, PDH LogicalDisk (`Read/Write`, `Active %`, `Response ms`) + Win32 IOCTL storage media type (`NVMe`/`SSD`/`HDD`), LibreHardwareMonitor pipe/sidecar.
  - `watcher.rs`: Game process & foreground detection, AFK idle tracking, per-game RAM, calls `sample_for_drive(Some(&sess.exe_path))`.
  - `overlay.rs`: `OverlayConfig` (`row_order`, metric toggles, opacity, font), `normalize_row_order`.
  - `native_overlay.rs`: Win32 layered HUD renderer (`build_rows`, `render_frame_pixels_ex`, `RowKind::FrametimeGraph`), drag & `Ctrl+Shift+Scroll` resize.
  - `hardware.rs`: Hardware detection, short labels, fingerprint history.
  - `commands.rs`: Tauri invoke commands & GitHub `/releases/latest` check.
- **Frontend (`src/`):**
  - `lib/tauri.ts`: Shared TypeScript types (`OverlayConfig`, `OverlayRowKey`, `SensorReading`) and invoke wrappers.
  - `App.tsx`: Main tabs, Dashboard (10/page Recent Sessions pagination), Startup & Tracking settings, updater check.
  - `components/OverlaySettingsPanel.tsx`: Pointer-Event drag-reorderable `Visible Metrics` (`CPU`, `GPU`, `RAM`, `DISK`, `FPS`, `Playtime`, `Graph`) + 1:1 monitor aspect-ratio `InlineOverlayPreview`.
  - `components/SystemPermissionsPanel.tsx`: App Updates UI & permissions.
  - `components/SystemView.tsx`: Detailed Hardware Profile History with change diffs.
  - `locales/en.json` & `locales/id.json`: Bilingual UI translations (keep exact key parity).

## Working Rules
1. **Never run clippy / tests / check:i18n / tauri build automatically:** Let the user run their own PowerShell verification & release build command (`src-tauri/target/release/igt.exe`).
2. **Tauri 2 WebView2 Drag & Drop:** Never use HTML5 `draggable` (intercepted by `dragDropEnabled`). Use Pointer Events (`setPointerCapture`) + GPU `translate3d` with rects cached on `pointerdown` and single state commit on `pointerup`.
3. **i18n Parity:** Always add new translation keys to both `src/locales/en.json` and `src/locales/id.json`.
4. **Releases:** Use annotated tags with `--cleanup=verbatim` (`git tag -a vX.Y.Z --cleanup=verbatim -F <notes>`) and bilingual (English + Indonesian) release notes.
