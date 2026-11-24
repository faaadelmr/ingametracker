mod backup;
mod celebration_overlay;
mod commands;
mod db;
mod hardware;
mod native_overlay;
mod overlay;
mod permissions;
mod recorder;
mod scanner;
mod sensors;
mod sync;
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    let start_minimized = std::env::args().any(|arg| arg == "--minimized");

    tauri::Builder::default()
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
                            Code::KeyC => overlay::trigger_celebration_hotkey(app),
                            _ => {}
                        }
                    }
                })
                .build(),
        )
        .setup(move |app| {
            let roaming_dir = app
                .path()
                .data_dir()
                .expect("failed to resolve roaming AppData dir");
            let app_data_dir = roaming_dir.join("ingametracker");

            let database = Database::open(&app_data_dir).expect("failed to open SQLite database");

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

            app.manage(database);
            app.manage(Arc::new(WatcherState::default()));
            app.manage(Arc::new(Mutex::new(SensorHub::new())));
            app.manage(OverlayState::new(hw));
            app.manage(AppQuitFlag::default());

            // Register global hotkeys:
            //   Ctrl+Shift+F -> toggle native FPS overlay
            //   Ctrl+Shift+C -> trigger in-game Game Completed celebration overlay
            let toggle_shortcut =
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyF);
            if let Err(err) = app.global_shortcut().register(toggle_shortcut) {
                log::warn!("Failed to register global hotkey Ctrl+Shift+F: {}", err);
            }
            let celebrate_shortcut =
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyC);
            if let Err(err) = app.global_shortcut().register(celebrate_shortcut) {
                log::warn!("Failed to register global hotkey Ctrl+Shift+C: {}", err);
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
            commands::get_overlay_config,
            commands::save_overlay_config,
            commands::set_overlay_preview,
            commands::set_game_completed,
            commands::show_game_celebration,
            commands::set_celebration_preview,
            commands::get_global_playtime,
            commands::open_external_url,
            commands::launch_game,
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
