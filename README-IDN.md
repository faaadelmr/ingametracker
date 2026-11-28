# In Game Tracker (IGT)

[English](README.md) | **Bahasa Indonesia**

Aplikasi desktop Windows yang ringan untuk melacak koleksi game PC, waktu bermain (*playtime*), FPS/frametime, dan telemetri hardware secara otomatis — dilengkapi overlay Win32 tanpa injeksi DLL serta kartu bagikan (*share card*) benchmark 4K.

[![CI](https://github.com/faaadelmr/ingametracker/actions/workflows/ci.yml/badge.svg)](https://github.com/faaadelmr/ingametracker/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/faaadelmr/ingametracker)](https://github.com/faaadelmr/ingametracker/releases/latest)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4)
[![License: GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-blue.svg)](LICENSE)

---

## Mengapa IGT? (Inspirasi)

**In Game Tracker** terinspirasi dari penggabungan fitur terbaik tiga aplikasi gaming PC populer ke dalam satu aplikasi Windows yang ringan dan *open-source*:

- **RivaTuner Statistics Server (RTSS)** — untuk overlay FPS real-time, grafik frametime, dan pemantauan telemetri hardware yang tajam serta hemat performa.
- **Playnite** — untuk perpustakaan game PC terpusat yang memindai otomatis dan meluncurkan game langsung dari Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, hingga game `.exe` mandiri.
- **Razer Cortex** — untuk pencatatan *playtime* otomatis, riwayat sesi bermain, dan statistik aktivitas gaming di latar belakang.

Alih-alih menjalankan tiga aplikasi terpisah (atau *suite* vendor berat yang memakai injeksi DLL), IGT menyatukan ketiganya menggunakan Windows ETW (PresentMon), overlay Win32 *click-through* native, dan konsumsi resource minimal di *system tray*.

---

## Unduh & Mulai Cepat

> **[Unduh Installer Terbaru untuk Windows (x64)](https://github.com/faaadelmr/ingametracker/releases/latest)**  
> Mencari versi lama? Lihat **[Semua Rilis GitHub](https://github.com/faaadelmr/ingametracker/releases)**.

1. **Unduh** `In Game Tracker_x.x.x_x64-setup.exe` dari halaman [Rilis Terbaru](https://github.com/faaadelmr/ingametracker/releases/latest).
2. **Jalankan installer.** Pada layar awal, **CPU Temperature Helper (PawnIO)** bersifat opsional — hilangkan centangnya jika Anda memainkan game dengan *kernel anti-cheat* ketat (misalnya Riot Vanguard).
3. **Sign out lalu sign in kembali ke Windows satu kali** setelah instalasi agar izin grup `Performance Log Users` aktif untuk pelacakan FPS.
4. **Jalankan game apa saja.** IGT otomatis memindai Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, dan game `.exe` manual. Gunakan `Ctrl + Shift + F` untuk HUD live, `Ctrl + Shift + B` untuk benchmark, atau `Ctrl + Shift + C` untuk selebrasi tamat game.

> [!NOTE]
> **Windows SmartScreen:** Karena installer belum memiliki sertifikat *EV code-signing*, Windows mungkin menampilkan *"Windows protected your PC"*. Klik **More info → Run anyway**, atau verifikasi hash file terhadap `SHA256SUMS.txt` yang terlampir di halaman rilis.

> [!TIP]
> **Suhu Tidak Terdeteksi (`--°C`)?** Pembacaan sensor hardware (suhu CPU / daya paket via LibreHardwareMonitor + PawnIO) memerlukan hak akses Administrator jika layanan sensor latar belakang belum berjalan. Tutup IGT dari *system tray*, lalu jalankan sebagai **Administrator** (klik kanan **In Game Tracker → Run as administrator**) atau jalankan perintah berikut di PowerShell:
> ```powershell
> Start-Process "$env:ProgramFiles\In Game Tracker\igt.exe" -Verb RunAs
> ```

---

## Tangkapan Layar

| Dashboard & Telemetri Live | Overlay HUD FPS In-Game |
| :---: | :---: |
| ![Dashboard IGT menampilkan telemetri live dan ringkasan playtime](docs/screenshots/Dashboard.png) | ![Overlay HUD FPS Win32 click-through native di atas gameplay](docs/screenshots/Overlay.png) |

| Detail Game & Grafik FPS | Perpustakaan Game & Launcher Langsung |
| :---: | :---: |
| ![Tampilan detail game dengan grafik FPS dan frametime per sesi](docs/screenshots/game-detail.png) | ![Perpustakaan game hasil scan otomatis dengan cover art dan tombol Play](docs/screenshots/Library.png) |

| Statistik & Heatmap Playtime | Benchmark Log & Kartu Bagikan 4K |
| :---: | :---: |
| ![Halaman Statistics menampilkan rincian playtime dan heatmap aktivitas 365 hari](docs/screenshots/Statistics.png) | ![Halaman Benchmark Log membandingkan rekaman benchmark, persentil FPS, dan kartu bagikan 4K](docs/screenshots/Benchmark-log.png) |

---

## Fitur Utama

- **Auto-Scan Library & Direct Launcher** — Mendeteksi game terpasang dari Steam, Epic Games, Ubisoft Connect, Xbox / Game Pass, serta path `.exe` manual, mengambil *cover art* dengan fallback otomatis, dan meluncurkannya langsung.
- **Pelacakan Playtime, Statistik & AFK Otomatis** — Mencatat sesi `Hari Ini` dan `Sepanjang Waktu` di latar belakang, menjeda otomatis saat AFK atau *minimized*, memulihkan sesi setelah mati mendadak, mendukung status *Selesai (Completed)*, serta menampilkan tren di halaman **Statistics** dan heatmap 365 hari.
- **Telemetri FPS & Hardware Ramah Anti-Cheat** — Menangkap `avg`, `min`, `max`, `1% low`, `0.1% low` FPS dan Graphics API (`D3D12`, `D3D11`, `Vulkan`) melalui Windows ETW (Intel PresentMon v2.6.0) tanpa injeksi DLL, bersama penggunaan CPU/GPU, clock, suhu, daya (`W`), VRAM, dan RAM via NVML, Windows PDH, serta helper opsional LibreHardwareMonitor 0.9.6 + driver PawnIO bertanda tangan WHQL.
- **Overlay Win32 Tanpa WebView2 (`Ctrl + Shift + F`)** — HUD transparan *click-through* 60 Hz dengan preset **Gamer** dan **Reviewer**, pengelompokan core fisik CPU, grafik frametime osiloskop live, pilihan font, dan toggle tiap metrik.
- **Benchmark Log, Rekam Video & Share Card 4K (`Ctrl + Shift + B`)** — Menjalankan benchmark berdurasi khusus (5–3600 detik, default 60 detik) yang tersimpan di **Benchmark Log** lengkap dengan grafik ECharts per detik, ekspor CSV, perekaman `.mp4` berbasis GPU opsional (`NVENC` / `AMF` / `QuickSync`, H.264/H.265 + AAC, bitrate manual `4–120 Mbps`, metadata warna Rec. 709), dan **Share PNG** kualitas studio (Desktop 4K 16:9, IG Feed 4:5, IG Story/Reels 9:16 — termasuk template slot video transparan 16:9).
- **Overlay Selebrasi Tamat Game (`Ctrl + Shift + C`)** — Menampilkan animasi gulungan dan kembang api di atas game yang sedang berjalan beserta total *playtime* dan tanggal bermain.
- **Local-First dengan Cloud Sync Opsional Tanpa Login** — Menyimpan telemetri per detik secara lokal di `%APPDATA%\ingametracker\igt.db` (retensi lokal 14 hari), mendukung ekspor/impor `.igtbackup` plus *auto-backup* mingguan, serta sinkronisasi opt-in berbasis kode 8 karakter (`XXXX-XXXX`) via Supabase (bisa *self-host*) tanpa email atau kata sandi.
- **Jejak Tray Minimal** — Menghancurkan jendela WebView2 saat diminimalkan ke *system tray*, hanya menjalankan PresentMon ketika game aktif, dan menulis log diagnostik berotasi ke `%APPDATA%\ingametracker\logs\igt.log`.

---

## Pintasan Keyboard (Hotkeys)

| Pintasan | Fungsi |
| :--- | :--- |
| `Ctrl + Shift + F` | Tampilkan / sembunyikan overlay HUD FPS in-game |
| `Ctrl + Shift + B` | Mulai / hentikan sesi benchmark berdurasi (default 60 detik) |
| `Ctrl + Shift + C` | Tampilkan overlay selebrasi tamat game & kembang api |

---

## Anti-Cheat, Privasi & Uninstall Bersih

- **Tanpa Injeksi DLL:** Metrik FPS berasal dari Windows ETW (PresentMon), dan overlay menggunakan jendela Win32 berlapis standar.
- **Driver PawnIO WHQL Opsional:** Suhu CPU dan daya paket memakai `LibreHardwareMonitorLib 0.9.6` + **PawnIO** (bertanda tangan WHQL, tanpa `WinRing0`) melalui Named Pipe *read-only*. Anda dapat menonaktifkannya saat instalasi atau kapan saja di **Settings** (tidak akan jalan otomatis).
- **Uninstall Bersih:** Menghapus instalasi IGT otomatis menghapus PawnIO hanya jika PawnIO dipasang oleh IGT — instalasi PawnIO dari aplikasi lain tidak akan disentuh.
- **Data Local-First:** Sampel telemetri mentah per detik tidak pernah meninggalkan PC Anda. Cloud Sync bersifat opt-in dan hanya menyinkronkan daftar game, ringkasan sesi, hasil benchmark, dan profil hardware.

---

## Persyaratan & Batasan yang Diketahui

- **OS:** Khusus Windows 10 (1809+) atau Windows 11 64-bit (`x64`). macOS dan Linux tidak didukung.
- **Runtime & Penyimpanan:** Microsoft Edge WebView2 Runtime (sudah bawaan di Windows 11; otomatis diunduh installer di Windows 10) dan ruang penyimpanan kosong ~100 MB.
- **Mode Tampilan Overlay:** Gunakan mode **Borderless Fullscreen** atau **Windowed**. Mode *Exclusive Fullscreen* menyembunyikan overlay Win32 berlapis.
- **Pelacakan FPS Pertama Kali:** Memerlukan *sign out* dan *sign in* Windows satu kali setelah penyiapan grup `Performance Log Users`.
- **Sensor Suhu:** Jika suhu CPU/hardware tidak terdeteksi, pastikan **CPU Temperature Helper** aktif di **Settings** dan jalankan IGT sebagai **Administrator**.
- **Saat CPU Helper Dimatikan:** Penggunaan CPU dan telemetri GPU NVIDIA (NVML) tetap aktif; fallback suhu/clock GPU non-NVIDIA tanpa *sidecar* belum tersedia.

---

## Kontribusi & Pelaporan Error / Bug

Kontribusi, laporan bug, dan saran fitur sangat terbuka!

### Cara Melaporkan Error saat Menggunakan Aplikasi

Jika Anda mengalami crash, FPS/suhu tidak terbaca, atau perilaku tidak normal saat menggunakan IGT, silakan buat laporan di **[GitHub Issues](https://github.com/faaadelmr/ingametracker/issues/new)** dengan menyertakan:

1. **Info IGT & sistem:** Versi aplikasi, versi Windows (mis. Windows 11 24H2), serta model CPU/GPU Anda.
2. **Konteks game:** Nama game, *storefront* (Steam, Epic, Ubisoft, Xbox, atau `.exe` manual), dan mode tampilan (Borderless, Windowed, atau Exclusive Fullscreen).
3. **Langkah reproduksi:** Apa yang dilakukan sebelum error terjadi, hasil yang muncul, dan tangkapan layar bila ada.
4. **Log diagnostik:** Lampirkan file `%APPDATA%\ingametracker\logs\igt.log` — tekan `Win + R`, tempel `%APPDATA%\ingametracker\logs`, lalu tekan Enter untuk langsung membuka folder log.

### Kontribusi Kode atau Terjemahan

- **Ide fitur & masukan:** Buka *issue* di [GitHub Issues](https://github.com/faaadelmr/ingametracker/issues) untuk berdiskusi sebelum membuat perubahan besar.
- **Pull Request:** Fork repositori ini, buat branch fitur/perbaikan, jaga agar perubahan tetap fokus, lalu ajukan PR yang menjelaskan masalah dan solusinya. File terjemahan UI berada di `src/locales/`.

---

## Lisensi

Dirilis di bawah lisensi [GNU General Public License v3.0 only](LICENSE) (`GPL-3.0-only`).
