mod fs_utils;
mod ipc;
mod models;
mod transfer;
#[cfg(target_os = "windows")]
mod win_api;
mod win_integration;

use models::TransferState;
use std::sync::atomic::Ordering;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, LogicalSize, Manager, Size, State, WebviewWindow, WindowEvent,
};

#[cfg(target_os = "windows")]
use win_api::{GetCursorPos, Point, PostMessageW, ReleaseCapture};

#[tauri::command]
fn set_compact_window(window: WebviewWindow, compact: bool) -> Result<(), String> {
    if compact {
        if window.is_maximized().unwrap_or(false) {
            let _ = window.unmaximize();
        }
        let _ = window.set_resizable(false);
        let _ = window.set_min_size(Some(Size::Logical(LogicalSize {
            width: 420.0,
            height: 225.0,
        })));
        window
            .set_size(Size::Logical(LogicalSize {
                width: 480.0,
                height: 255.0,
            }))
            .map_err(|e| e.to_string())?;
    } else {
        let _ = window.set_always_on_top(false);
        let _ = window.set_resizable(true);
        let _ = window.set_min_size(Some(Size::Logical(LogicalSize {
            width: 720.0,
            height: 450.0,
        })));
        window
            .set_size(Size::Logical(LogicalSize {
                width: 840.0,
                height: 560.0,
            }))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_always_on_top(window: WebviewWindow, on_top: bool) -> Result<(), String> {
    window.set_always_on_top(on_top).map_err(|e| e.to_string())
}

#[tauri::command]
fn win_minimize(window: WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn win_toggle_maximize(window: WebviewWindow) -> bool {
    let next = !window.is_maximized().unwrap_or(false);
    if next {
        let _ = window.maximize();
    } else {
        let _ = window.unmaximize();
    }
    next
}

#[tauri::command]
fn win_close(window: WebviewWindow, state: State<'_, TransferState>) {
    if state.close_to_tray.load(Ordering::Relaxed) {
        let _ = window.hide();
        if !state.is_running.load(Ordering::Relaxed) {
            let _ = window.emit("tray-cleared", ());
        }
    } else {
        let _ = window.close();
    }
}

#[cfg(target_os = "windows")]
fn win32_nc_lbutton_down(window: &WebviewWindow, hit_test: usize) -> bool {
    if let Ok(h) = window.hwnd() {
        let hwnd = h.0 as isize;
        if hwnd != 0 {
            unsafe {
                let mut pt = Point { x: 0, y: 0 };
                GetCursorPos(&mut pt);
                let lparam = (((pt.y as i16 as u16 as u32) << 16)
                    | (pt.x as i16 as u16 as u32)) as isize;
                ReleaseCapture();
                PostMessageW(hwnd, 0x00A1, hit_test, lparam);
            }
            return true;
        }
    }
    false
}

#[tauri::command]
fn win_start_dragging(window: WebviewWindow) {
    let w = window.clone();
    let _ = window.run_on_main_thread(move || {
        #[cfg(target_os = "windows")]
        {
            if win32_nc_lbutton_down(&w, 2) {
                return;
            }
        }
        let _ = w.start_dragging();
    });
}

fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let dir = fs_utils::get_default_logs_dir();
        let _ = std::fs::create_dir_all(fs_utils::to_long_path(&dir));
        let log_path = dir.join("crash.log");
        let ts = models::now_ms();
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".into());
        let msg = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "unknown panic payload".into()
        };
        let entry = format!("[{}] PANIC at {}: {}\n", ts, loc, msg);
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(fs_utils::to_long_path(&log_path))
        {
            use std::io::Write;
            let _ = f.write_all(entry.as_bytes());
        }
    }));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_panic_hook();
    #[cfg(target_os = "windows")]
    if !ipc::ensure_single_instance() {
        return;
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(TransferState::default())
        .setup(|app| {
            let show_i =
                MenuItem::with_id(app, "show", "فتح نَقَّال — Velox Flow", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "خروج نهائي", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("نَقَّال — Velox Flow")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => {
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
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app);

            #[cfg(target_os = "windows")]
            {
                win_integration::upgrade_startup_reg_if_needed();
                ipc::start_ipc_pipe_server(app.handle().clone());
                win_integration::start_paste_interceptor(app.handle().clone());
            }

            let is_autostart = std::env::args().any(|a| a.eq_ignore_ascii_case("--autostart"));
            if let Some(w) = app.get_webview_window("main") {
                if is_autostart {
                    let _ = w.hide();
                } else {
                    let _ = w.show();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let state = window.state::<TransferState>();
                if state.close_to_tray.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                    if !state.is_running.load(Ordering::Relaxed) {
                        let _ = window.emit("tray-cleared", ());
                    }
                }
            }
            WindowEvent::Resized(_) => {
                let is_max = window.is_maximized().unwrap_or(false);
                let _ = window.emit("window-maximized-changed", is_max);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            fs_utils::scan_paths,
            fs_utils::check_disk_space,
            fs_utils::open_logs_folder,
            fs_utils::open_html_report,
            fs_utils::save_velox_file,
            fs_utils::load_velox_file,
            fs_utils::save_text_file,
            fs_utils::auto_save_report,
            fs_utils::get_transfer_history,
            fs_utils::append_history_entry,
            fs_utils::update_history_report_path,
            fs_utils::delete_history_entry,
            fs_utils::clear_transfer_history,
            fs_utils::open_saved_report,
            ipc::get_startup_args,
            win_integration::open_external_url,
            win_integration::copy_text_to_clipboard,
            win_integration::set_background_options,
            win_integration::get_integration_status,
            win_integration::enable_startup_appdata,
            win_integration::disable_startup,
            win_integration::set_windows_integration,
            win_integration::execute_post_action,
            transfer::enqueue_items,
            transfer::remove_queue_items,
            transfer::update_queue_item_dest,
            transfer::reorder_queue_items,
            transfer::resolve_conflict,
            transfer::resolve_error,
            transfer::set_speed_limit,
            transfer::start_transfer,
            transfer::toggle_pause,
            transfer::cancel_transfer,
            set_compact_window,
            set_always_on_top,
            win_minimize,
            win_toggle_maximize,
            win_close,
            win_start_dragging,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
