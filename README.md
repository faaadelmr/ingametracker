# IGT (In Game Tracker)

Aplikasi desktop Windows (Tauri v2 + React + SQLite) untuk melacak library game, playtime otomatis, FPS/frametime berbasis ETW, dan benchmark performa dengan overlay Win32 ringan.  
*Windows desktop app (Tauri v2 + React + SQLite) for game library tracking, automatic playtime, ETW-based FPS/frametime telemetry, and performance benchmarking with a lightweight Win32 overlay.*

---

## Screenshots

| Dashboard & Live Telemetry | In-Game FPS Overlay HUD |
| :---: | :---: |
| ![Dashboard](docs/screenshots/Dashboard.png) | ![Overlay HUD](docs/screenshots/Overlay.png) |

| Game Detail & FPS Graph | Game Library & Launcher |
| :---: | :---: |
| ![Game Detail](docs/screenshots/game-detail.png) | ![Game Library](docs/screenshots/Library.png) |

---

## Hotkeys

| Shortcut | Fungsi / Action |
| :--- | :--- |
| `Ctrl + Shift + F` | Toggle in-game FPS overlay HUD |
| `Ctrl + Shift + B` | Mulai / hentikan benchmark (default 60 detik) / *Start / stop benchmark run* |
| `Ctrl + Shift + C` | Tampilkan overlay selebrasi tamat + kembang api / *Show completion scroll + fireworks* |

---

## Fitur / Features

- **Auto-Scan Library & Launcher:** Deteksi game dari Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, dan `.exe` manual lengkap dengan cover art (plus fallback cover otomatis) dan tombol *Play*.  
  *Scans installed games from Steam, Epic, Ubisoft Connect, Xbox / Game Pass, or manual `.exe` with cover fetching (and fallback art) plus direct launch.*

- **Playtime & AFK Tracking:** Catat `Today` & `All Time` otomatis di background, jeda saat AFK/minimize, dukung status *Completed*, dan pulihkan sesi jika PC mati mendadak.  
  *Background `Today` / `All Time` tracking with AFK/minimize pause, manual Completed status, and crash recovery.*

- **FPS & Hardware Telemetry (ETW):** Pakai Intel PresentMon CLI v2.6.0 untuk FPS (`avg`, `min`, `max`, `1% low`, `0.1% low`) dan Graphics API (`D3D12` / `D3D11` / `Vulkan`), plus sensor CPU/GPU (usage, clock, temp, power `W`), VRAM, Game RAM, dan System RAM lewat NVML, LibreHardwareMonitor 0.9.6 (driver WHQL PawnIO), dan Windows PDH.  
  *Tracks FPS (`avg`, `min`, `max`, `1% low`, `0.1% low`) and Graphics API via Intel PresentMon CLI v2.6.0, alongside CPU/GPU usage, clocks, temps, power (`W`), VRAM, and Game/System RAM.*

- **Overlay Win32 Native (`Ctrl + Shift + F`):** HUD transparan click-through 60 Hz tanpa WebView2, dengan preset **Gamer Mode** dan **Reviewer / Benchmark Mode**, pengelompokan core fisik CPU, mini frametime graph, pilihan font, dan toggle per metrik.  
  *60 Hz transparent click-through Win32 HUD (zero WebView2 overhead) with **Gamer** and **Reviewer / Benchmark** presets, physical-core CPU grouping, frametime graph, and per-metric toggles.*

- **Reviewer Benchmark & Video Capture (`Ctrl + Shift + B`):** Rekam log benchmark lengkap dengan grafik per detik (FPS, Frametime, Usage, Temp, Power `W`, Memory), export CSV, dan **Share PNG** (Desktop 4K, IG Feed 4:5, IG Story 9:16 — dengan opsi slot video transparan 16:9). Mendukung rekam klip `.mp4` (H.264 / H.265 + AAC) via DXGI + Media Foundation GPU encoder (`NVENC` / `AMF` / `QuickSync`).  
  *Captures timed benchmark runs with per-second graphs, CSV export, and **Share PNG** cards (Desktop 4K, IG 4:5, IG 9:16 with optional transparent 16:9 video slot). Optional `.mp4` gameplay recording (H.264/H.265 + AAC) via DXGI + Media Foundation hardware encoding.*

- **Celebration Overlay (`Ctrl + Shift + C`):** Tampilkan animasi gulungan naskah + kembang api di atas game (misal saat *credit scene*) lengkap dengan total playtime dan tanggal main.  
  *Displays an animated scroll + fireworks celebration over the running game with total playtime and play dates.*

- **Grafik Sesi & Heatmap 365 Hari:** Grafik ECharts per sesi disimpan lokal 14 hari + export CSV dan heatmap aktivitas bermain 1 tahun.  
  *Per-session ECharts telemetry (14-day local retention) with CSV export and a 365-day activity heatmap.*

- **Ringan di System Tray:** WebView2 dihancurkan saat ditutup ke tray (0 MB saat idle), sidecar `.NET 8` tanpa jendela console, dan PresentMon hanya jalan saat game aktif.  
  *Destroys the WebView2 window when minimized to tray, runs a windowless `.NET 8` sensor helper, and spawns PresentMon only while a game is running.*

- **Cloud Sync & Backup Lokal:** Opsional sinkronisasi library, ringkasan sesi, benchmark, dan profil hardware pakai kode 8 karakter (`XXXX-XXXX`) via Supabase (bisa *self-host*), plus export/import backup `.igtbackup` dan auto-backup mingguan.  
  *Optional login-free 8-character code sync via Supabase (self-hostable) for library, sessions, benchmarks, and hardware profiles, plus `.igtbackup` local export/import and weekly auto-backups.*

---

## Anti-Cheat & Privasi / Anti-Cheat & Privacy

- **Tanpa DLL Injection:** FPS diambil lewat Windows ETW (PresentMon), dan overlay menggunakan jendela Win32 transparan biasa (disarankan mode *Borderless Fullscreen*).  
  *No DLL injection: FPS uses Windows ETW, and the HUD is a standard transparent Win32 window (Borderless Fullscreen recommended).*

- **Driver PawnIO + Toggle Sensor CPU:** Pembacaan suhu & daya CPU memakai `LibreHardwareMonitorLib 0.9.6` + driver **PawnIO** (WHQL-signed, tanpa `WinRing0`) lewat Named Pipe *read-only*. Bisa dimatikan kapan saja dari Settings (tidak akan auto-start) jika bermain game dengan anti-cheat kernel ketat seperti Riot Vanguard — usage CPU & telemetri GPU tetap aktif.  
  *CPU temps/power use `LibreHardwareMonitorLib` + WHQL-signed **PawnIO** (no `WinRing0`) over a read-only Named Pipe. You can disable the CPU helper in Settings for strict kernel anti-cheats (e.g. Riot Vanguard) while keeping CPU usage and GPU telemetry active.*

- **Local-First:** Data mentah per detik tetap di `%APPDATA%\ingametracker\igt.db`. Cloud Sync bersifat opsional dan tanpa email/password.  
  *Per-second samples stay local in `%APPDATA%\ingametracker\igt.db`. Cloud Sync is opt-in and requires no email or password.*

---

## Minimum Requirements

- **OS:** Windows 10 (1809+) / Windows 11 64-bit (x64)
- **Runtime:** Microsoft Edge WebView2 Runtime (bawaan Windows 11 / otomatis diunduh installer)
- **Storage:** ~100 MB ruang kosong (*free space*)
- **Permissions:** Grup *Performance Log Users* untuk pelacakan FPS (otomatis diatur installer; sign out & login 1× setelah install). Hak Administrator bersifat opsional jika memakai helper suhu CPU di luar Program Files.
