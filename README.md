# In Game Tracker (IGT)

**English** | [Bahasa Indonesia](README-IDN.md)

A lightweight Windows desktop app that automatically tracks your PC game library, playtime, FPS/frametime, and hardware telemetry — with a zero-DLL-injection Win32 overlay and 4K benchmark share cards.

[![CI](https://github.com/faaadelmr/ingametracker/actions/workflows/ci.yml/badge.svg)](https://github.com/faaadelmr/ingametracker/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/faaadelmr/ingametracker)](https://github.com/faaadelmr/ingametracker/releases/latest)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4)
[![License: GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-blue.svg)](LICENSE)

---

## Why IGT? (Inspiration)

**In Game Tracker** was inspired by combining the best ideas from three great PC gaming tools into a single lightweight, open-source Windows app:

- **RivaTuner Statistics Server (RTSS)** — for a crisp, low-overhead real-time FPS, frametime graph, and hardware telemetry overlay.
- **Playnite** — for a unified, auto-scanned PC game library and direct launcher across Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, and standalone games.
- **Razer Cortex** — for effortless automatic playtime tracking, session history, and gaming statistics in the background.

Instead of running three separate utilities (or heavy vendor suites with DLL injection), IGT brings all three workflows together using Windows ETW (PresentMon), a native click-through Win32 overlay, and a minimal system-tray footprint.

---

## Download & Quick Start

> **[Download Latest Installer for Windows (x64)](https://github.com/faaadelmr/ingametracker/releases/latest)**  
> Looking for older versions? Browse **[All GitHub Releases](https://github.com/faaadelmr/ingametracker/releases)**.

1. **Download** `In Game Tracker_x.x.x_x64-setup.exe` from the [Latest Release](https://github.com/faaadelmr/ingametracker/releases/latest) page.
2. **Run the installer.** On the welcome screen, **CPU Temperature Helper (PawnIO)** is optional — uncheck it if you play games with strict kernel anti-cheat (e.g., Riot Vanguard).
3. **Sign out and sign back into Windows once** after installation so your account's new `Performance Log Users` permission takes effect for FPS tracking.
4. **Launch any game.** IGT auto-scans Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, and manual `.exe` titles. Use `Ctrl + Shift + F` for the live HUD, `Ctrl + Shift + B` to benchmark, or `Ctrl + Shift + C` for the completion celebration.

> [!NOTE]
> **Windows SmartScreen:** Because the installer is not yet EV code-signed, Windows may show *"Windows protected your PC"*. Click **More info → Run anyway**, or verify the file hash against `SHA256SUMS.txt` attached to the release.

> [!TIP]
> **Temperatures Not Detected (`--°C`)?** Hardware sensor reading (CPU temperature / package power via LibreHardwareMonitor + PawnIO) requires elevated privileges if the background sensor task is not running. Close IGT from the system tray, then launch it as **Administrator** (right-click **In Game Tracker → Run as administrator**) or run from PowerShell:
> ```powershell
> Start-Process "$env:ProgramFiles\In Game Tracker\igt.exe" -Verb RunAs
> ```

---

## Screenshots

| Dashboard & Live Telemetry | In-Game FPS Overlay HUD |
| :---: | :---: |
| ![IGT Dashboard showing live telemetry and playtime overview](docs/screenshots/Dashboard.png) | ![Native Win32 click-through FPS overlay HUD over gameplay](docs/screenshots/Overlay.png) |

| Game Detail & FPS Graph | Game Library & Direct Launcher |
| :---: | :---: |
| ![Game detail view with per-session FPS and frametime graphs](docs/screenshots/game-detail.png) | ![Auto-scanned game library with cover art and Play button](docs/screenshots/Library.png) |

| Statistics & Playtime Heatmap | Benchmark Log & 4K Share Cards |
| :---: | :---: |
| ![Statistics view showing playtime breakdown and 365-day activity heatmap](docs/screenshots/Statistics.png) | ![Benchmark log comparing recorded runs, FPS percentiles, and 4K share cards](docs/screenshots/Benchmark-log.png) |

---

## Key Features

- **Auto-Scan Library & Direct Launcher** — Detects installed games from Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, and manual `.exe` paths, fetches cover art with automatic fallbacks, and launches directly.
- **Automatic Playtime, Statistics & AFK Tracking** — Logs `Today` and `All Time` sessions in the background, pauses when AFK or minimized, recovers sessions after unexpected shutdowns, supports *Completed* status, and visualizes trends on a 365-day heatmap and **Statistics** view.
- **Anti-Cheat-Safe FPS & Hardware Telemetry** — Captures `avg`, `min`, `max`, `1% low`, `0.1% low` FPS and Graphics API (`D3D12`, `D3D11`, `Vulkan`) via Windows ETW (Intel PresentMon v2.6.0) with no DLL injection, alongside CPU/GPU usage, clocks, temperatures, power (`W`), VRAM, and RAM via NVML, Windows PDH, and the optional LibreHardwareMonitor 0.9.6 + WHQL-signed PawnIO helper.
- **Zero-WebView2 Win32 Overlay (`Ctrl + Shift + F`)** — 60 Hz transparent click-through HUD with **Gamer** and **Reviewer** presets, physical-core CPU grouping, a live oscilloscope frametime graph, font selection, and per-metric toggles.
- **Benchmark Log, Video Capture & 4K Share Cards (`Ctrl + Shift + B`)** — Runs custom timed benchmarks (5–3600s, default 60s) saved to the **Benchmark Log** with per-second ECharts graphs, CSV export, optional GPU-encoded `.mp4` capture (`NVENC` / `AMF` / `QuickSync`, H.264/H.265 + AAC, manual `4–120 Mbps` bitrate, Rec. 709 color metadata), and studio-grade **Share PNG** cards (Desktop 4K 16:9, IG Feed 4:5, IG Story/Reels 9:16 — including transparent 16:9 video-slot templates).
- **Completion Celebration Overlay (`Ctrl + Shift + C`)** — Displays an animated scroll and fireworks celebration over a running game with your total playtime and play dates.
- **Local-First with Optional Login-Free Cloud Sync** — Stores per-second telemetry locally in `%APPDATA%\ingametracker\igt.db` (14-day local retention), supports `.igtbackup` export/import plus weekly auto-backups, and offers opt-in 8-character code (`XXXX-XXXX`) sync via Supabase (self-hostable) with no email or password.
- **Minimal Tray Footprint** — Destroys the WebView2 window when minimized to the system tray, spawns PresentMon only while a game is active, and writes rotating diagnostic logs to `%APPDATA%\ingametracker\logs\igt.log`.

---

## Hotkeys

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + Shift + F` | Toggle native in-game FPS overlay HUD |
| `Ctrl + Shift + B` | Start / stop timed benchmark run (default 60s) |
| `Ctrl + Shift + C` | Show completion scroll & fireworks celebration overlay |

---

## Anti-Cheat, Privacy & Clean Uninstall

- **No DLL Injection:** FPS metrics come from Windows ETW (PresentMon), and the overlay is a standard layered Win32 window.
- **Optional WHQL-Signed PawnIO Driver:** CPU temperature and package power use `LibreHardwareMonitorLib 0.9.6` + **PawnIO** (WHQL-signed, no `WinRing0`) over a read-only Named Pipe. You can opt out during installation or toggle it off anytime in **Settings** (it will not auto-start).
- **Clean Uninstall:** Uninstalling IGT automatically removes PawnIO only if IGT installed it — existing installations from other tools are left untouched.
- **Local-First Data:** Raw per-second samples never leave your PC. Cloud Sync is strictly opt-in and syncs only your library, session summaries, benchmarks, and hardware profiles.

---

## Requirements & Known Limitations

- **OS:** Windows 10 (1809+) or Windows 11 64-bit (`x64`) only. macOS and Linux are not supported.
- **Runtime & Storage:** Microsoft Edge WebView2 Runtime (built into Windows 11; downloaded automatically by the installer on Windows 10) and ~100 MB free disk space.
- **Display Mode for Overlay:** Use **Borderless Fullscreen** or **Windowed** mode. Exclusive Fullscreen hides layered Win32 overlays.
- **First-Time FPS Tracking:** Requires signing out and signing back into Windows once after `Performance Log Users` group setup.
- **Temperature Sensors:** If CPU/hardware temperatures are not detected, ensure **CPU Temperature Helper** is enabled in **Settings** and launch IGT as **Administrator**.
- **With CPU Helper Disabled:** CPU usage and NVIDIA (NVML) GPU telemetry remain active; non-NVIDIA GPU temperature/clock fallback without the sidecar is not yet available.

---

## Contributing & Reporting Bugs

Contributions, bug reports, and feature suggestions are welcome!

### Reporting an Error or Bug

If you run into a crash, missing FPS/temperature readings, or unexpected behavior while using IGT, please open a report on **[GitHub Issues](https://github.com/faaadelmr/ingametracker/issues/new)** and include:

1. **IGT & system info:** App version, Windows version (e.g. Windows 11 24H2), and your CPU/GPU model.
2. **Game context:** Game title, storefront (Steam, Epic, Ubisoft, Xbox, or manual `.exe`), and display mode (Borderless, Windowed, or Exclusive Fullscreen).
3. **Steps to reproduce:** What you did, what happened, and screenshots if applicable.
4. **Diagnostic log:** Attach `%APPDATA%\ingametracker\logs\igt.log` — press `Win + R`, paste `%APPDATA%\ingametracker\logs`, and press Enter to open the log folder quickly.

### Contributing Code or Translations

- **Feature ideas & feedback:** Open an issue on [GitHub Issues](https://github.com/faaadelmr/ingametracker/issues) to discuss before building large changes.
- **Pull Requests:** Fork the repository, create a feature/fix branch, keep changes focused, and open a PR describing the problem and fix. Translation updates live in `src/locales/`.

---

## License

Licensed under the [GNU General Public License v3.0 only](LICENSE) (`GPL-3.0-only`).
