# IGT: In Game Tracker

**IGT (In Game Tracker)** adalah aplikasi desktop Windows ringan (**Tauri v2 + React + SQLite**) yang menggabungkan statistik library game ala Playnite, grafik FPS & sensor hardware ala Razer Cortex, serta overlay HUD anti-cheat safe ala RTSS dengan deteksi game otomatis di background.  
***IGT (In Game Tracker)** is a lightweight Windows desktop app (**Tauri v2 + React + SQLite**) combining Playnite-style game library statistics, Razer Cortex-style FPS & hardware telemetry charts, and an RTSS-style anti-cheat-safe overlay HUD with automatic background game detection.*

---

## Screenshots / Tangkapan Layar

<!-- Ganti path di bawah dengan file di docs/screenshots/ atau URL drag-and-drop GitHub -->

| Dashboard & Live Telemetry | In-Game FPS Overlay HUD |
| :---: | :---: |
| ![Dashboard](docs/screenshots/Dashboard.png) | ![Overlay HUD](docs/screenshots/Overlay.png) |

| Game Detail & ECharts FPS Graph | Game Library & Play Launcher |
| :---: | :---: |
| ![Game Detail](docs/screenshots/game-detail.png) | ![Game Library](docs/screenshots/Library.png) |

---

## Fitur Utama / Key Features

- **Scan Library Otomatis & Tombol Play:** Mendeteksi game terpasang dari Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, serta `.exe` manual lengkap dengan auto-fetch cover HD dan tombol *Play* langsung.  
  ***Auto-Scan Library & Play Launcher:** Detects installed games from Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, plus manual `.exe` files with automatic HD cover fetching and a built-in Play button.*

- **Pelacakan Playtime Otomatis + Deteksi AFK:** Mendeteksi game yang berjalan otomatis di background, memisahkan waktu aktif vs total (otomatis jeda saat AFK atau minimize), mencatat `Today` & `All Time`, serta memulihkan sesi jika PC mati mendadak.  
  ***Automatic Playtime Tracking + AFK Detection:** Automatically detects running games in the background, separates active vs total playtime (pauses when AFK or minimized), tracks `Today` & `All Time` counters, and recovers sessions after unexpected shutdowns.*

- **Telemetri FPS & Hardware Aman Anti-Cheat:** Merekam FPS (`avg`, `min`, `max`, `1% low`, `0.1% low`) & Graphics API (`D3D12` / `D3D11` / `Vulkan`) lewat Intel PresentMon CLI v2.6.0 (ETW, tanpa inject DLL, mendukung game dengan Easy Anti-Cheat / BattlEye), sensor GPU NVIDIA/AMD/Intel (NVML + LibreHardwareMonitor 0.9.6 + Windows PDH fallback), suhu CPU lewat driver WHQL **PawnIO** (tanpa `WinRing0`), dual RAM (Game RAM + System RAM), serta auto-detect spesifikasi hardware (DXGI GPU + SMBIOS DDR/MHz RAM).  
  ***Anti-Cheat Safe FPS & Hardware Telemetry:** Records FPS (`avg`, `min`, `max`, `1% low`, `0.1% low`) & Graphics API (`D3D12` / `D3D11` / `Vulkan`) via Intel PresentMon CLI v2.6.0 (ETW, zero DLL injection, supports Easy Anti-Cheat / BattlEye games), NVIDIA/AMD/Intel GPU sensors (NVML + LibreHardwareMonitor 0.9.6 + Windows PDH fallback), CPU temperatures via the Microsoft WHQL-signed **PawnIO** driver (no `WinRing0`), dual RAM tracking (Game RAM + System RAM), and automatic hardware detection (DXGI GPU + SMBIOS DDR/MHz RAM).*

- **Overlay FPS Native Win32 (`Ctrl + Shift + F`):** HUD transparan click-through 60 Hz berbasis Win32 murni (0 proses WebView2) yang menampilkan nama asli CPU/GPU/RAM, pengelompokan per-Core fisik (`C1: 50/53%` untuk HT/SMT, `C3: 53%` untuk E-Core), `1% Low` responsif gaya RTSS (jendela 2 detik), `Today` / `All Time` playtime, mini frametime graph, pilihan font, dan toggle detail per metrik.  
  ***Native Win32 In-Game FPS Overlay (`Ctrl + Shift + F`):** Pure 60 Hz Win32 transparent click-through HUD (0 WebView2 processes) displaying real CPU/GPU/RAM names, physical-core CPU grouping (`C1: 50/53%` for HT/SMT, `C3: 53%` for E-Cores), responsive RTSS-style 2s rolling `1% Low`, `Today` / `All Time` playtime, a mini frametime graph, custom font selection, and granular per-metric toggles.*

- **Ancient Scroll Celebration Overlay + Fireworks (`Ctrl + Shift + C`):** Tekan **`Ctrl + Shift + C`** saat menamatkan game (misalnya di atas *credit scene*) untuk menampilkan animasi gulungan naskah kuno dari atas ke tengah layar lengkap dengan kembang api 60 FPS, judul game, total waktu main, serta tanggal mulai & selesai (tersedia juga tombol **Preview Celebrate** di Settings).  
  ***Ancient Scroll Celebration Overlay + Fireworks (`Ctrl + Shift + C`):** Press **`Ctrl + Shift + C`** when finishing a game (e.g. over the credit scene) to unfurl an animated ancient scroll from top to center with 60 FPS fireworks, game title, total playtime, and start/finish dates (includes a **Preview Celebrate** button in Settings).*

- **Grafik Interaktif, Heatmap 365 Hari & Export CSV:** Grafik ECharts per sesi (FPS, CPU/GPU %, Suhu °C, Memori: VRAM + Game RAM + System RAM) disimpan lokal selama 14 hari dengan export CSV, ditambah ringkasan performa dan *365-day gaming activity heatmap*.  
  ***Interactive Charts, 365-Day Heatmap & CSV Export:** Per-session ECharts graphs (FPS, CPU/GPU %, Temp °C, Memory: VRAM + Game RAM + System RAM) retained locally for 14 days with CSV export, plus performance summaries and a 365-day gaming activity heatmap.*

- **Hemat RAM Ekstrem di System Tray:** Jendela WebView2 otomatis dihancurkan (*destroy & recreate*) saat ditutup ke System Tray (0 MB RAM WebView2 saat idle), sidecar `.NET 8` ter-trim tanpa `conhost.exe`, dan PresentMon berjalan *on-demand* hanya saat game aktif.  
  ***Ultra-Low RAM Footprint in System Tray:** Automatically destroys & recreates the WebView2 window when closed to the System Tray (0 MB WebView2 RAM while idle), trimmed `.NET 8` helper with zero `conhost.exe`, and on-demand PresentMon only while a game is running.*

- **Cloud Sync Tanpa Login & Self-Hostable:** Sinkronkan ringkasan sesi, metadata library, dan profil hardware antar PC memakai kode 8 karakter (`XXXX-XXXX`) berbasis Supabase Edge Functions + Postgres RLS + Windows Credential Manager.  
  ***Login-Free & Self-Hostable Cloud Sync:** Sync session summaries, library metadata, and hardware profiles across PCs using an 8-character code (`XXXX-XXXX`), powered by Supabase Edge Functions, Postgres RLS, and Windows Credential Manager.*

- **Backup Lokal (`.igtbackup`):** Export/import backup terkompresi (merge berdasarkan UUID) ditambah auto-backup mingguan otomatis.  
  ***Local Backup (`.igtbackup`):** Compressed export/import (merged by UUID) plus automatic weekly backups.*

- **Dua Bahasa & Tema Adaptif:** Mendukung Bahasa Indonesia dan English dengan tema Dark, Light, atau Ikuti Windows.  
  ***Bilingual & Adaptive Theme:** Supports Bahasa Indonesia and English with Dark, Light, or Follow Windows themes.*

---

## Keamanan Anti-Cheat & Privasi / Anti-Cheat Safety & Privacy

- **Tanpa DLL Injection:** Pengambilan FPS memakai Windows ETW melalui Intel PresentMon CLI, dan overlay adalah window transparan click-through biasa (disarankan memakai mode *Borderless Fullscreen* di game).  
  ***Zero DLL Injection:** FPS capture uses Windows ETW via Intel PresentMon CLI, and the HUD is a standard transparent click-through overlay window (Borderless Fullscreen mode is recommended in games).*

- **Sensor Suhu CPU dengan Driver WHQL PawnIO (Tanpa `WinRing0`):** Menggunakan `LibreHardwareMonitorLib 0.9.6` + driver open-source **PawnIO** (bersertifikat Microsoft WHQL) melalui background helper *read-only* Named Pipe yang otomatis dikonfigurasi saat instalasi, sehingga suhu CPU tampil tanpa *Run as Administrator* dan dapat dimatikan kapan saja di Settings.  
  ***CPU Temperature Sensor via WHQL-Signed PawnIO (No `WinRing0`):** Uses `LibreHardwareMonitorLib 0.9.6` + the open-source, Microsoft WHQL-signed **PawnIO** driver through a read-only Named Pipe background helper configured automatically during setup, so CPU temperatures work without launching as Administrator and can be disabled anytime in Settings.*

- **Local-First & Privasi Terjaga:** Seluruh sampel FPS per detik disimpan hanya di PC lokal (`%APPDATA%\ingametracker\igt.db`), sedangkan Cloud Sync bersifat opsional tanpa email/password dan dapat di-*self-host* di proyek Supabase sendiri (`supabase/`).  
  ***Local-First & Privacy-Focused:** All per-second FPS samples stay strictly on your local PC (`%APPDATA%\ingametracker\igt.db`), while Cloud Sync is opt-in without email/password and can be self-hosted on your own Supabase project (`supabase/`).*

---

## Spesifikasi Minimum / Minimum Requirements

- **Sistem Operasi / OS:** Windows 10 (versi 1809 atau lebih baru) / Windows 11, 64-bit (x64).  
  *Windows 10 (version 1809 or later) / Windows 11, 64-bit (x64).*

- **Runtime:** Microsoft Edge WebView2 Runtime (sudah bawaan Windows 11 atau otomatis diunduh oleh installer).  
  *Microsoft Edge WebView2 Runtime (built into Windows 11 or downloaded automatically by the installer).*

- **Penyimpanan / Storage:** Minimal ~100 MB ruang kosong untuk aplikasi, sidecar, dan database lokal.  
  *At least ~100 MB of free disk space for the app, sidecars, and local database.*

- **Izin Sistem / Permissions:** Grup *Performance Log Users* untuk pelacakan FPS (otomatis diatur saat instalasi; cukup sign out & login Windows 1× setelah install), dan hak Administrator *(opsional)* khusus untuk pembacaan suhu CPU.  
  *Performance Log Users group for FPS tracking (configured automatically during installation; sign out and sign back in to Windows once), and Administrator privileges (optional) for CPU package temperature readings.*
