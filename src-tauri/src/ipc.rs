use crate::models::TransferState;
use std::sync::atomic::Ordering;
use tauri::State;

#[cfg(target_os = "windows")]
use crate::win_api::*;
#[cfg(target_os = "windows")]
use std::time::Duration;
#[cfg(target_os = "windows")]
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "windows")]
const IPC_PIPE_NAME: &str = r"\\.\pipe\VeloxFlow_IPC_Pipe";

#[cfg(target_os = "windows")]
fn send_args_to_running_instance() -> bool {
    let args: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .collect();
    let payload = if args.is_empty() {
        "__SHOW__".to_string()
    } else {
        args.join("\n")
    };
    let bytes = payload.as_bytes();
    let pipe_w: Vec<u16> = IPC_PIPE_NAME
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

    for _ in 0..35 {
        unsafe {
            // GENERIC_WRITE = 0x4000_0000, OPEN_EXISTING = 3
            let h = CreateFileW(pipe_w.as_ptr(), 0x4000_0000, 0, 0, 3, 0, 0);
            if h != -1 {
                let mut total_written = 0usize;
                while total_written < bytes.len() {
                    let mut written: u32 = 0;
                    let ok = WriteFile(
                        h,
                        bytes[total_written..].as_ptr(),
                        (bytes.len() - total_written) as u32,
                        &mut written,
                        0,
                    );
                    if ok == 0 || written == 0 {
                        break;
                    }
                    total_written += written as usize;
                }
                FlushFileBuffers(h);
                CloseHandle(h);
                return true;
            }
            let err = GetLastError();
            if err == 231 {
                // ERROR_PIPE_BUSY: انتظر قليلاً حتى تفرغ النسخة الأولى
                WaitNamedPipeW(pipe_w.as_ptr(), 200);
            } else {
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
    false
}

#[cfg(target_os = "windows")]
pub fn start_ipc_pipe_server(app: AppHandle) {
    std::thread::spawn(move || {
        let pipe_w: Vec<u16> = IPC_PIPE_NAME
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            // PIPE_ACCESS_INBOUND = 1, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT = 0
            let h_pipe = CreateNamedPipeW(pipe_w.as_ptr(), 1, 0, 255, 0, 65536, 0, 0);
            if h_pipe == -1 {
                return;
            }
            loop {
                let connected = ConnectNamedPipe(h_pipe, 0) != 0 || GetLastError() == 535;
                if connected {
                    let mut data = Vec::new();
                    let mut buf = [0u8; 4096];
                    loop {
                        let mut read: u32 = 0;
                        let ok = ReadFile(
                            h_pipe,
                            buf.as_mut_ptr(),
                            buf.len() as u32,
                            &mut read,
                            0,
                        );
                        if ok == 0 || read == 0 {
                            break;
                        }
                        data.extend_from_slice(&buf[..read as usize]);
                    }
                    DisconnectNamedPipe(h_pipe);

                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.show();
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }

                    let text = String::from_utf8_lossy(&data);
                    let paths: Vec<String> = text
                        .lines()
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty() && *s != "__SHOW__")
                        .map(|s| s.to_string())
                        .collect();

                    if !paths.is_empty() {
                        let state = app.state::<TransferState>();
                        if state.frontend_ready.load(Ordering::SeqCst) {
                            let _ = app.emit("external-paths-received", paths);
                        } else if let Ok(mut pending) = state.pending_external_paths.lock() {
                            pending.extend(paths);
                        }
                    }
                } else {
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        }
    });
}

#[cfg(target_os = "windows")]
pub fn ensure_single_instance() -> bool {
    let name: Vec<u16> = "Global\\VeloxFlow_SingleInstance_Mutex"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let handle = CreateMutexW(0, 0, name.as_ptr());
        if handle != 0 && GetLastError() == 183 {
            // البرنامج مفتوح بالفعل: ابعت المسارات عبر Named Pipe وأظهر النافذة
            if !send_args_to_running_instance() {
                let title: Vec<u16> = "نَقَّال — Velox Flow"
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();
                let hwnd = FindWindowW(std::ptr::null(), title.as_ptr());
                if hwnd != 0 {
                    ShowWindow(hwnd, 5); // SW_SHOW
                    ShowWindow(hwnd, 9); // SW_RESTORE
                    SetForegroundWindow(hwnd);
                }
            }
            return false;
        }
    }
    true
}

#[tauri::command]
pub fn get_startup_args(state: State<'_, TransferState>) -> Vec<String> {
    state.frontend_ready.store(true, Ordering::SeqCst);
    let mut args: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .collect();
    if let Ok(mut pending) = state.pending_external_paths.lock() {
        args.extend(pending.drain(..));
    }
    args
}
