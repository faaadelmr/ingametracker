mod backup;
mod celebration_overlay;
mod commands;
mod db;
mod db_sync;
mod hardware;
mod logging;
mod native_overlay;
mod overlay;
mod permissions;
mod recorder;
mod scanner;
mod sensors;
mod sync;
mod video_recorder;
mod watcher;

use db::Database;
use overlay::OverlayState;
use sensors::SensorHub;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, RunEvent, WebviewWindowBuilder,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use watcher::WatcherState;

#[derive(Default)]
struct AppQuitFlag(AtomicBool);

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("main-visibility", true);
        return;
    }

    // Recreate WebView2 window on-demand after it was destroyed on close-to-tray (0 MB WebView RAM while in tray)
    if let Some(win_cfg) = app.config().app.windows.first() {
        match WebviewWindowBuilder::from_config(app, win_cfg) {
            Ok(builder) => match builder.visible(true).build() {
                Ok(win) => {
                    let _ = win.set_focus();
                    let _ = app.emit("main-visibility", true);
                }
                Err(err) => log::warn!("Failed to recreate main window: {}", err),
            },
            Err(err) => log::warn!("Failed to build main window from config: {}", err),
        }
    }
}

#[cfg(windows)]
fn show_fatal_startup_dialog(title: &str, message: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

    let title_w: Vec<u16> = OsStr::new(title)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let msg_w: Vec<u16> = OsStr::new(message)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(msg_w.as_ptr()),
            PCWSTR(title_w.as_ptr()),
            MB_OK | MB_ICONERROR,
        );
    }
}

#[cfg(not(windows))]
fn show_fatal_startup_dialog(title: &str, message: &str) {
    eprintln!("{}: {}", title, message);
}

/// Reads the optional NSIS installer preference `HKLM\Software\igt\In Game Tracker\InstallCpuHelper`.
/// If the user explicitly unchecked the CPU Temp Helper during installation (`"0"`), default to `false`
/// on first launch so strict anti-cheat gamers stay protected out of the box.
#[cfg(windows)]
fn installer_cpu_helper_default() -> bool {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"Software\igt\In Game Tracker")
        .ok()
        .and_then(|k| k.get_value::<String, _>("InstallCpuHelper").ok())
        .map(|v| v.trim() != "0")
        .unwrap_or(true)
}

#[cfg(not(windows))]
fn installer_cpu_helper_default() -> bool {
    true
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Resolve `%APPDATA%\ingametracker` early so rotating file logging captures startup diagnostics too
    let early_app_data = std::env::var_os("APPDATA").map(|p| std::path::PathBuf::from(p).join("ingametracker"));
    let log_path = logging::init_logging(early_app_data.as_deref());
    log::info!(
        "Starting In Game Tracker v{} (log: {:?})",
        env!("CARGO_PKG_VERSION"),
        log_path
    );

    let start_minimized = std::env::args().any(|arg| arg == "--minimized");

    tauri::Builder::default()
        .register_uri_scheme_protocol("igtvideo", |ctx, request| {
            use std::io::{Read, Seek, SeekFrom};
            use tauri::http::{header, Response, StatusCode};

            let err_resp = |status: StatusCode, msg: &'static str| {
                Response::builder()
                    .status(status)
                    .header(header::CONTENT_TYPE, "text/plain")
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .body(msg.as_bytes().to_vec())
                    .unwrap()
            };

            if request.method() == tauri::http::Method::OPTIONS {
                return Response::builder()
                    .status(StatusCode::NO_CONTENT)
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
                    .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
                    .header(
                        header::ACCESS_CONTROL_EXPOSE_HEADERS,
                        "Content-Range, Content-Length, Accept-Ranges",
                    )
                    .body(Vec::new())
                    .unwrap();
            }

            let raw_path = request.uri().path().trim_start_matches('/');
            let bench_id = raw_path.split('/').next().unwrap_or("").trim();
            if bench_id.is_empty()
                || bench_id.len() > 64
                || !bench_id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                return err_resp(StatusCode::BAD_REQUEST, "Invalid benchmark ID");
            }

            let app = ctx.app_handle();
            let Some(db) = app.try_state::<Database>() else {
                return err_resp(StatusCode::SERVICE_UNAVAILABLE, "Database not ready");
            };
            let Ok(Some(video_path)) = db.get_benchmark_video_path(bench_id) else {
                return err_resp(StatusCode::NOT_FOUND, "Benchmark video not found");
            };
            let cfg = overlay::load_config(&db);
            let recorded = db.list_benchmark_video_paths().unwrap_or_default();
            let Ok(canon) = commands::validate_benchmark_video_path(
                &video_path,
                Some(&cfg.benchmark_video_dir),
                &recorded,
            ) else {
                return err_resp(StatusCode::FORBIDDEN, "Video path not allowed");
            };

            let Ok(mut file) = std::fs::File::open(&canon) else {
                return err_resp(StatusCode::NOT_FOUND, "Video file unreadable");
            };
            let Ok(meta) = file.metadata() else {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, "Metadata error");
            };
            let total_len = meta.len();
            if total_len == 0 {
                return err_resp(StatusCode::NO_CONTENT, "");
            }

            // Stream in bounded chunks (<= 2 MiB per HTTP 206 Range response) so multi-GB MP4s
            // scrub instantaneously with minimal RAM usage.
            const MAX_CHUNK: u64 = 2 * 1024 * 1024;
            let range_hdr = request
                .headers()
                .get(header::RANGE)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());

            let (start, end, is_partial) = if let Some(ref rh) = range_hdr {
                if let Some(spec) = rh.strip_prefix("bytes=") {
                    let mut parts = spec.splitn(2, '-');
                    let s_str = parts.next().unwrap_or("").trim();
                    let e_str = parts.next().unwrap_or("").trim();
                    let start = s_str.parse::<u64>().unwrap_or(0);
                    if start >= total_len {
                        return Response::builder()
                            .status(StatusCode::RANGE_NOT_SATISFIABLE)
                            .header(header::CONTENT_RANGE, format!("bytes */{}", total_len))
                            .body(Vec::new())
                            .unwrap();
                    }
                    let req_end = if e_str.is_empty() {
                        (start + MAX_CHUNK - 1).min(total_len - 1)
                    } else {
                        e_str
                            .parse::<u64>()
                            .unwrap_or(total_len - 1)
                            .min(total_len - 1)
                            .min(start + MAX_CHUNK - 1)
                    };
                    (start, req_end.max(start), true)
                } else {
                    (0, (MAX_CHUNK - 1).min(total_len - 1), true)
                }
            } else if total_len > MAX_CHUNK {
                (0, MAX_CHUNK - 1, true)
            } else {
                (0, total_len - 1, false)
            };

            let read_len = (end - start + 1) as usize;
            let mut buf = vec![0u8; read_len];
            if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut buf).is_err() {
                return err_resp(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read video");
            }

            let mut builder = Response::builder()
                .header(header::CONTENT_TYPE, "video/mp4")
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, read_len.to_string())
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(
                    header::ACCESS_CONTROL_EXPOSE_HEADERS,
                    "Content-Range, Content-Length, Accept-Ranges",
                );

            if is_partial {
                builder = builder
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(
                        header::CONTENT_RANGE,
                        format!("bytes {}-{}/{}", start, end, total_len),
                    );
            } else {
                builder = builder.status(StatusCode::OK);
            }
            builder.body(buf).unwrap()
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        match shortcut.key {
                            Code::KeyF => overlay::toggle_overlay_hotkey(app),
                            Code::KeyH => overlay::toggle_opacity_slider_hotkey(app),
                            Code::KeyC => overlay::trigger_celebration_hotkey(app),
                            Code::KeyB => {
                                app.state::<Arc<WatcherState>>().request_benchmark_toggle();
                            }
                            _ => {}
                        }
                    }
                })
                .build(),
        )
        .setup(move |app| {
            let roaming_dir = match app.path().data_dir() {
                Ok(dir) => dir,
                Err(err) => {
                    let msg = format!(
                        "In Game Tracker could not resolve your Windows AppData folder.\n\nDetails: {}",
                        err
                    );
                    log::error!("{}", msg);
                    show_fatal_startup_dialog("In Game Tracker — Startup Error", &msg);
                    return Err(err.into());
                }
            };
            let app_data_dir = roaming_dir.join("ingametracker");

            let database = match Database::open(&app_data_dir) {
                Ok(db) => db,
                Err(err) => {
                    let db_file = app_data_dir.join("igt.db");
                    let msg = format!(
                        "In Game Tracker could not open its local database:\n{}\n\nCause: {}\n\nMake sure no other process has the file locked and that you have write permission. Diagnostic logs are saved in:\n{}",
                        db_file.display(),
                        err,
                        app_data_dir.join("logs").display()
                    );
                    log::error!("Database::open failed: {}", err);
                    show_fatal_startup_dialog("In Game Tracker — Database Error", &msg);
                    return Err(err.into());
                }
            };

            if let Ok(recovered) = database.recover_orphaned_sessions() {
                if recovered > 0 {
                    log::info!("Recovered {} orphaned session(s)", recovered);
                }
            }

            match backup::run_weekly_auto_backup(&database, &app_data_dir) {
                Ok(Some(path)) => log::info!("Created weekly auto-backup: {:?}", path),
                Err(err) => log::warn!("Weekly auto-backup failed: {}", err),
                _ => {}
            }

            let hw = hardware::detect_hardware();
            if let Err(err) = database.upsert_hardware_profile(&hw) {
                log::warn!("Failed to persist hardware profile: {}", err);
            }

            let cpu_sensor_enabled = database
                .get_setting_raw("cpu_sensor_enabled")
                .ok()
                .flatten()
                .map(|v| v != "false")
                .unwrap_or_else(installer_cpu_helper_default);

            app.manage(database);
            app.manage(Arc::new(WatcherState::default()));
            app.manage(Arc::new(Mutex::new(SensorHub::new_with_sidecar(
                cpu_sensor_enabled,
            ))));
            app.manage(OverlayState::new(hw));
            app.manage(AppQuitFlag::default());

            fn persist_overlay_cfg(handle: &tauri::AppHandle, cfg: &overlay::OverlayConfig) {
                let db = handle.state::<Database>();
                if let Err(err) = overlay::save_config(&db, cfg) {
                    log::warn!("Failed to save overlay config update: {}", err);
                }
                handle
                    .state::<Arc<WatcherState>>()
                    .invalidate_config_cache();
                overlay::configure_overlay_window(handle, cfg);
                let _ = handle.emit("overlay-config-updated", cfg);
            }

            let app_handle_pos = app.handle().clone();
            app.state::<OverlayState>().host.set_on_position_changed(
                move |position, offset_x, offset_y| {
                    let db = app_handle_pos.state::<Database>();
                    let mut cfg = overlay::load_config(&db);
                    cfg.position = position;
                    cfg.offset_x = offset_x;
                    cfg.offset_y = offset_y;
                    persist_overlay_cfg(&app_handle_pos, &cfg);
                },
            );

            let app_handle_op = app.handle().clone();
            app.state::<OverlayState>().host.set_on_opacity_changed(
                move |opacity| {
                    let db = app_handle_op.state::<Database>();
                    let mut cfg = overlay::load_config(&db);
                    cfg.opacity = opacity;
                    persist_overlay_cfg(&app_handle_op, &cfg);
                },
            );

            let app_handle_fs = app.handle().clone();
            app.state::<OverlayState>().host.set_on_font_size_changed(
                move |font_size| {
                    let db = app_handle_fs.state::<Database>();
                    let mut cfg = overlay::load_config(&db);
                    cfg.font_size = font_size;
                    persist_overlay_cfg(&app_handle_fs, &cfg);
                },
            );

            // Register global hotkeys:
            //   Ctrl+Shift+F -> toggle native FPS overlay
            //   Ctrl+Shift+H -> toggle in-game overlay opacity slider bar
            //   Ctrl+Shift+C -> trigger in-game Game Completed celebration overlay
            //   Ctrl+Shift+B -> toggle benchmark recording
            let toggle_shortcut =
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyF);
            if let Err(err) = app.global_shortcut().register(toggle_shortcut) {
                log::warn!("Failed to register global hotkey Ctrl+Shift+F: {}", err);
            }
            let opacity_shortcut =
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyH);
            if let Err(err) = app.global_shortcut().register(opacity_shortcut) {
                log::warn!("Failed to register global hotkey Ctrl+Shift+H: {}", err);
            }
            let celebrate_shortcut =
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyC);
            if let Err(err) = app.global_shortcut().register(celebrate_shortcut) {
                log::warn!("Failed to register global hotkey Ctrl+Shift+C: {}", err);
            }
            let benchmark_shortcut =
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyB);
            if let Err(err) = app.global_shortcut().register(benchmark_shortcut) {
                log::warn!("Failed to register global hotkey Ctrl+Shift+B: {}", err);
            }

            let delay = if start_minimized {
                Duration::from_secs(15)
            } else {
                Duration::ZERO
            };
            watcher::spawn_watcher(app.handle().clone(), delay);

            let show_item = MenuItem::with_id(app, "show", "Open In Game Tracker", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("In Game Tracker")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "quit" => {
                        app.state::<AppQuitFlag>().0.store(true, Ordering::Release);
                        let ws = app.state::<Arc<WatcherState>>();
                        ws.request_shutdown();
                        ws.wait_for_shutdown(Duration::from_secs(2));
                        overlay::shutdown_overlay(app);
                        if let Ok(mut hub) = app.state::<Arc<Mutex<SensorHub>>>().lock() {
                            hub.shutdown();
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            if start_minimized {
                // Destroy initial hidden WebView2 window so autostart uses 0 MB WebView RAM in tray
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.destroy();
                }
            } else {
                show_main_window(app.handle());
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_info,
            commands::get_settings,
            commands::save_settings,
            commands::get_db_status,
            commands::scan_libraries,
            commands::list_games,
            commands::add_manual_game,
            commands::toggle_game_flag,
            commands::delete_game,
            commands::get_dashboard_stats,
            commands::detect_hardware,
            commands::get_active_session,
            commands::list_recent_sessions,
            commands::list_game_sessions,
            commands::get_session_samples,
            commands::get_live_sensors,
            commands::get_recorder_capabilities,
            commands::get_sync_status,
            commands::set_supabase_url,
            commands::enable_cloud_sync,
            commands::restore_with_code,
            commands::sync_now,
            commands::rotate_sync_code,
            commands::delete_cloud_data,
            commands::export_local_backup,
            commands::import_local_backup,
            commands::check_permissions,
            commands::setup_permissions,
            commands::enable_cpu_temp_service,
            commands::disable_cpu_temp_service,
            commands::get_latest_release_info,
            commands::get_overlay_config,
            commands::save_overlay_config,
            commands::get_compare_osd_config,
            commands::save_compare_osd_config,
            commands::resolve_disk_labels,
            commands::set_overlay_preview,
            commands::set_game_completed,
            commands::list_benchmarks,
            commands::delete_benchmark,
            commands::update_benchmark_label,
            commands::export_benchmark_pack,
            commands::import_benchmark_pack,
            commands::attach_benchmark_video,
            commands::save_csv_file,
            commands::save_png_file,
            commands::save_video_export_chunk,
            commands::reveal_exported_video,
            commands::fetch_image_data_url,
            commands::open_benchmark_video,
            commands::reveal_benchmark_video,
            commands::show_game_celebration,
            commands::set_celebration_preview,
            commands::get_global_playtime,
            commands::open_external_url,
            commands::launch_game,
            commands::stop_game,
        ])
        .build(tauri::generate_context!())
        .expect("error while building IGT")
        .run(|app, event| {
            // Keep Rust core + Tray + Native Overlay alive when main WebView2 window is closed/destroyed
            if let RunEvent::ExitRequested { api, .. } = event {
                if !app.state::<AppQuitFlag>().0.load(Ordering::Acquire) {
                    api.prevent_exit();
                }
            }
        });
}
