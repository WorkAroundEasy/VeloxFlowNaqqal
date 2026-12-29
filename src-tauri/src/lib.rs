use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, Size, State, WebviewWindow, WindowEvent,
};
use tokio::fs::{self, File};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;
use walkdir::WalkDir;

#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

static INTERCEPT_PASTE_ENABLED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static PASTE_TX: OnceLock<std::sync::mpsc::Sender<isize>> = OnceLock::new();

#[cfg(target_os = "windows")]
#[repr(C)]
struct KbdLlHookStruct {
    vk_code: u32,
    scan_code: u32,
    flags: u32,
    time: u32,
    dw_extra_info: usize,
}

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetDiskFreeSpaceExW(
        lpDirectoryName: *const u16,
        lpFreeBytesAvailableToCaller: *mut u64,
        lpTotalNumberOfBytes: *mut u64,
        lpTotalNumberOfFreeBytes: *mut u64,
    ) -> i32;
    fn GlobalLock(hMem: isize) -> *const u8;
    fn GlobalUnlock(hMem: isize) -> i32;
    fn CreateMutexW(lpMutexAttributes: isize, bInitialOwner: i32, lpName: *const u16) -> isize;
    fn GetLastError() -> u32;
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
unsafe extern "system" {
    fn SetWindowsHookExW(
        idHook: i32,
        lpfn: unsafe extern "system" fn(i32, usize, isize) -> isize,
        hmod: isize,
        dwThreadId: u32,
    ) -> isize;
    fn CallNextHookEx(hhk: isize, nCode: i32, wParam: usize, lParam: isize) -> isize;
    fn GetMessageW(lpMsg: *mut [u8; 48], hWnd: isize, wMsgFilterMin: u32, wMsgFilterMax: u32)
        -> i32;
    fn GetAsyncKeyState(vKey: i32) -> i16;
    fn GetForegroundWindow() -> isize;
    fn GetClassNameW(hWnd: isize, lpClassName: *mut u16, nMaxCount: i32) -> i32;
    fn IsClipboardFormatAvailable(format: u32) -> i32;
    fn OpenClipboard(hWndNewOwner: isize) -> i32;
    fn GetClipboardData(uFormat: u32) -> isize;
    fn CloseClipboard() -> i32;
    fn RegisterClipboardFormatW(lpszFormat: *const u16) -> u32;
    fn FindWindowW(lpClassName: *const u16, lpWindowName: *const u16) -> isize;
    fn ShowWindow(hWnd: isize, nCmdShow: i32) -> i32;
    fn SetForegroundWindow(hWnd: isize) -> i32;
}

#[cfg(target_os = "windows")]
#[link(name = "shell32")]
unsafe extern "system" {
    fn DragQueryFileW(hDrop: isize, iFile: u32, lpszFile: *mut u16, cch: u32) -> u32;
}

#[cfg(target_os = "windows")]
fn ensure_single_instance() -> bool {
    let name: Vec<u16> = "Global\\VeloxFlow_SingleInstance_Mutex"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let handle = CreateMutexW(0, 0, name.as_ptr());
        if handle != 0 && GetLastError() == 183 {
            // البرنامج مفتوح بالفعل: أظهر النافذة الموجودة واخرج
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
            return false;
        }
    }
    true
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ScannedFile {
    pub id: String,
    pub name: String,
    pub src_path: String,
    pub rel_path: String,
    pub size: u64,
    pub modified_ms: u64,
    #[serde(default)]
    pub is_dir: bool,
    #[serde(default)]
    pub custom_dest: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub destination: String,
    pub is_move: bool,
    pub conflict_policy: String,
    #[serde(default = "default_error_policy")]
    pub error_policy: String,
    pub items: Vec<ScannedFile>,
}

fn default_error_policy() -> String {
    "ask".into()
}

#[derive(Clone, Serialize)]
pub struct DiskSpaceInfo {
    pub free_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Clone, Serialize)]
pub struct IntegrationStatus {
    pub startup_enabled: bool,
    pub shell_enabled: bool,
    pub appdata_exe: String,
    pub logs_dir: String,
}

#[derive(Clone, Serialize)]
struct ClipboardPastePayload {
    paths: Vec<String>,
    destination: String,
    is_move: bool,
}

#[derive(Clone, Deserialize)]
pub struct ConflictDecision {
    pub action: String,
    pub apply_all: bool,
}

#[derive(Clone, Deserialize)]
pub struct ErrorDecision {
    pub action: String,
    pub apply_all: bool,
}

#[derive(Clone, Serialize)]
struct ConflictPayload {
    file_name: String,
    src_path: String,
    dst_path: String,
}

#[derive(Clone, Serialize)]
struct ErrorPayload {
    file_name: String,
    src_path: String,
    dst_path: String,
    error_msg: String,
}

#[derive(Clone, Serialize)]
struct ConflictLogEntry {
    timestamp_ms: u64,
    file_name: String,
    size: u64,
    action: String,
    src_path: String,
    dst_path: String,
}

#[derive(Clone, Serialize)]
struct ErrorLogEntry {
    id: String,
    timestamp_ms: u64,
    file_name: String,
    size: u64,
    src_path: String,
    dst_path: String,
    error_msg: String,
}

#[derive(Clone, Serialize)]
struct ProgressPayload {
    current_id: String,
    current_file: String,
    current_src: String,
    current_dst: String,
    file_transferred: u64,
    file_total: u64,
    file_percent: f64,
    total_transferred: u64,
    total_bytes: u64,
    total_percent: f64,
    completed_count: u64,
    total_count: u64,
    speed_bps: f64,
    avg_speed_bps: f64,
    eta_seconds: u64,
    elapsed_seconds: u64,
    status: String,
}

pub struct TransferState {
    pub is_paused: Arc<AtomicBool>,
    pub is_cancelled: Arc<AtomicBool>,
    pub is_running: Arc<AtomicBool>,
    pub close_to_tray: Arc<AtomicBool>,
    pub queue: Arc<Mutex<VecDeque<ScannedFile>>>,
    pub total_bytes: Arc<AtomicU64>,
    pub total_count: Arc<AtomicU64>,
    pub conflict_tx: Arc<Mutex<Option<oneshot::Sender<ConflictDecision>>>>,
    pub error_tx: Arc<Mutex<Option<oneshot::Sender<ErrorDecision>>>>,
}

impl Default for TransferState {
    fn default() -> Self {
        Self {
            is_paused: Arc::new(AtomicBool::new(false)),
            is_cancelled: Arc::new(AtomicBool::new(false)),
            is_running: Arc::new(AtomicBool::new(false)),
            close_to_tray: Arc::new(AtomicBool::new(true)),
            queue: Arc::new(Mutex::new(VecDeque::new())),
            total_bytes: Arc::new(AtomicU64::new(0)),
            total_count: Arc::new(AtomicU64::new(0)),
            conflict_tx: Arc::new(Mutex::new(None)),
            error_tx: Arc::new(Mutex::new(None)),
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn get_appdata_root() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("VeloxFlow")
    } else {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_else(|| PathBuf::from("."))
    }
}

fn get_default_logs_dir() -> PathBuf {
    get_appdata_root().join("Logs")
}

#[cfg(target_os = "windows")]
fn run_reg(args: &[&str]) -> bool {
    std::process::Command::new("reg")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn get_window_class(hwnd: isize) -> String {
    let mut buf = [0u16; 128];
    let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if len > 0 {
        String::from_utf16_lossy(&buf[..len as usize])
    } else {
        String::new()
    }
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn ll_keyboard_proc(n_code: i32, w_param: usize, l_param: isize) -> isize {
    if n_code >= 0 && w_param == 0x0100 && INTERCEPT_PASTE_ENABLED.load(Ordering::Relaxed) {
        let kb = unsafe { &*(l_param as *const KbdLlHookStruct) };
        if kb.vk_code == 0x56 {
            let ctrl_down = (unsafe { GetAsyncKeyState(0x11) } as u16 & 0x8000) != 0;
            let alt_down = (unsafe { GetAsyncKeyState(0x12) } as u16 & 0x8000) != 0;
            if ctrl_down && !alt_down && unsafe { IsClipboardFormatAvailable(15) } != 0 {
                let hwnd = unsafe { GetForegroundWindow() };
                let cls = get_window_class(hwnd);
                if cls == "CabinetWClass"
                    || cls == "ExploreWClass"
                    || cls == "Progman"
                    || cls == "WorkerW"
                {
                    if let Some(tx) = PASTE_TX.get() {
                        let _ = tx.send(hwnd);
                        return 1;
                    }
                }
            }
        }
    }
    unsafe { CallNextHookEx(0, n_code, w_param, l_param) }
}

#[cfg(target_os = "windows")]
fn read_clipboard_files() -> Option<(Vec<String>, bool)> {
    unsafe {
        if OpenClipboard(0) == 0 {
            return None;
        }
        let h_drop = GetClipboardData(15);
        if h_drop == 0 {
            CloseClipboard();
            return None;
        }
        let count = DragQueryFileW(h_drop, 0xFFFF_FFFF, std::ptr::null_mut(), 0);
        let mut paths = Vec::new();
        for i in 0..count {
            let len = DragQueryFileW(h_drop, i, std::ptr::null_mut(), 0);
            if len > 0 {
                let mut buf = vec![0u16; (len + 1) as usize];
                DragQueryFileW(h_drop, i, buf.as_mut_ptr(), len + 1);
                paths.push(String::from_utf16_lossy(&buf[..len as usize]));
            }
        }

        let mut is_move = false;
        let fmt_name: Vec<u16> = "Preferred DropEffect"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let fmt_id = RegisterClipboardFormatW(fmt_name.as_ptr());
        if fmt_id != 0 {
            let h_eff = GetClipboardData(fmt_id);
            if h_eff != 0 {
                let ptr = GlobalLock(h_eff) as *const u32;
                if !ptr.is_null() {
                    let effect = *ptr;
                    if (effect & 2) != 0 {
                        is_move = true;
                    }
                    GlobalUnlock(h_eff);
                }
            }
        }

        CloseClipboard();
        if paths.is_empty() {
            None
        } else {
            Some((paths, is_move))
        }
    }
}

#[cfg(target_os = "windows")]
fn get_explorer_path_for_hwnd(hwnd: isize) -> String {
    let cls = get_window_class(hwnd);
    if cls == "Progman" || cls == "WorkerW" {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            return PathBuf::from(profile)
                .join("Desktop")
                .to_string_lossy()
                .to_string();
        }
    }
    let ps_cmd = format!(
        "$sh = New-Object -ComObject Shell.Application; \
         $w = $sh.Windows() | Where-Object {{ $_.HWND -eq {} }} | Select-Object -First 1; \
         if ($w) {{ $w.Document.Folder.Self.Path }}",
        hwnd
    );
    if let Ok(out) = std::process::Command::new("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps_cmd])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !p.is_empty() {
            return p;
        }
    }
    String::new()
}

#[cfg(target_os = "windows")]
fn start_paste_interceptor(app: AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel::<isize>();
    let _ = PASTE_TX.set(tx);

    std::thread::spawn(move || unsafe {
        let hook = SetWindowsHookExW(13, ll_keyboard_proc, 0, 0);
        if hook != 0 {
            let mut msg = [0u8; 48];
            while GetMessageW(&mut msg, 0, 0, 0) > 0 {}
        }
    });

    std::thread::spawn(move || {
        while let Ok(hwnd) = rx.recv() {
            if let Some((paths, is_move)) = read_clipboard_files() {
                let destination = get_explorer_path_for_hwnd(hwnd);
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
                let _ = app.emit(
                    "clipboard-paste-transfer",
                    ClipboardPastePayload {
                        paths,
                        destination,
                        is_move,
                    },
                );
            }
        }
    });
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("رابط غير صالح".into());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_background_options(
    state: State<'_, TransferState>,
    close_to_tray: bool,
    intercept_paste: bool,
) {
    state.close_to_tray.store(close_to_tray, Ordering::Relaxed);
    INTERCEPT_PASTE_ENABLED.store(intercept_paste, Ordering::Relaxed);
}

#[tauri::command]
fn get_startup_args() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .collect()
}

#[tauri::command]
fn get_integration_status() -> IntegrationStatus {
    let root = get_appdata_root();
    let appdata_exe = root.join("VeloxFlow.exe");
    let logs_dir = root.join("Logs");

    #[cfg(target_os = "windows")]
    let (startup_enabled, shell_enabled) = (
        run_reg(&[
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "VeloxFlow",
        ]),
        run_reg(&["query", r"HKCU\Software\Classes\*\shell\VeloxFlow"]),
    );

    #[cfg(not(target_os = "windows"))]
    let (startup_enabled, shell_enabled) = (false, false);

    IntegrationStatus {
        startup_enabled,
        shell_enabled,
        appdata_exe: appdata_exe.to_string_lossy().to_string(),
        logs_dir: logs_dir.to_string_lossy().to_string(),
    }
}

#[tauri::command]
fn enable_startup_appdata() -> Result<String, String> {
    let root = get_appdata_root();
    let logs_dir = root.join("Logs");
    std::fs::create_dir_all(&logs_dir).map_err(|e| e.to_string())?;

    let target_exe = root.join("VeloxFlow.exe");
    let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;

    if current_exe.to_string_lossy().to_lowercase() != target_exe.to_string_lossy().to_lowercase()
    {
        std::fs::copy(&current_exe, &target_exe).map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "windows")]
    {
        let exe_val = format!("\"{}\"", target_exe.to_string_lossy());
        let ok = run_reg(&[
            "add",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "VeloxFlow",
            "/t",
            "REG_SZ",
            "/d",
            &exe_val,
            "/f",
        ]);
        if !ok {
            return Err("تعذر تسجيل البرنامج في بدء تشغيل الويندوز".into());
        }
    }

    Ok(target_exe.to_string_lossy().to_string())
}

#[tauri::command]
fn disable_startup() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let _ = run_reg(&[
            "delete",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "VeloxFlow",
            "/f",
        ]);
    }
    Ok(())
}

#[tauri::command]
fn set_windows_integration(enable: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if enable {
            let root = get_appdata_root();
            let appdata_exe = root.join("VeloxFlow.exe");
            let exe_path = if appdata_exe.exists() {
                appdata_exe
            } else {
                std::env::current_exe().map_err(|e| e.to_string())?
            };
            let exe_str = exe_path.to_string_lossy().to_string();
            let cmd_val = format!("\"{}\" \"%1\"", exe_str);
            let icon_val = format!("\"{}\",0", exe_str);

            run_reg(&[
                "add",
                r"HKCU\Software\Classes\*\shell\VeloxFlow",
                "/ve",
                "/d",
                "نقل بـ نَقَّال (Velox Flow)",
                "/f",
            ]);
            run_reg(&[
                "add",
                r"HKCU\Software\Classes\*\shell\VeloxFlow",
                "/v",
                "Icon",
                "/d",
                &icon_val,
                "/f",
            ]);
            run_reg(&[
                "add",
                r"HKCU\Software\Classes\*\shell\VeloxFlow\command",
                "/ve",
                "/d",
                &cmd_val,
                "/f",
            ]);

            run_reg(&[
                "add",
                r"HKCU\Software\Classes\Directory\shell\VeloxFlow",
                "/ve",
                "/d",
                "نقل بـ نَقَّال (Velox Flow)",
                "/f",
            ]);
            run_reg(&[
                "add",
                r"HKCU\Software\Classes\Directory\shell\VeloxFlow",
                "/v",
                "Icon",
                "/d",
                &icon_val,
                "/f",
            ]);
            run_reg(&[
                "add",
                r"HKCU\Software\Classes\Directory\shell\VeloxFlow\command",
                "/ve",
                "/d",
                &cmd_val,
                "/f",
            ]);

            run_reg(&[
                "add",
                r"HKCU\Software\Classes\.velox",
                "/ve",
                "/d",
                "VeloxFlow.List",
                "/f",
            ]);
            run_reg(&[
                "add",
                r"HKCU\Software\Classes\VeloxFlow.List",
                "/ve",
                "/d",
                "Velox Flow Transfer List",
                "/f",
            ]);
            run_reg(&[
                "add",
                r"HKCU\Software\Classes\VeloxFlow.List\DefaultIcon",
                "/ve",
                "/d",
                &icon_val,
                "/f",
            ]);
            run_reg(&[
                "add",
                r"HKCU\Software\Classes\VeloxFlow.List\shell\open\command",
                "/ve",
                "/d",
                &cmd_val,
                "/f",
            ]);
        } else {
            let _ = run_reg(&["delete", r"HKCU\Software\Classes\*\shell\VeloxFlow", "/f"]);
            let _ = run_reg(&[
                "delete",
                r"HKCU\Software\Classes\Directory\shell\VeloxFlow",
                "/f",
            ]);
            let _ = run_reg(&["delete", r"HKCU\Software\Classes\.velox", "/f"]);
            let _ = run_reg(&["delete", r"HKCU\Software\Classes\VeloxFlow.List", "/f"]);
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = enable;

    Ok(())
}

#[tauri::command]
fn open_logs_folder(custom_folder: Option<String>) -> Result<(), String> {
    let dir = match custom_folder.filter(|f| !f.trim().is_empty()) {
        Some(f) => PathBuf::from(f),
        None => get_default_logs_dir(),
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn get_unique_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let parent = path.parent().unwrap_or(Path::new(""));
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = path.extension().and_then(|e| e.to_str());

    let mut counter = 1u32;
    loop {
        let new_name = match ext {
            Some(e) => format!("{} ({}).{}", stem, counter, e),
            None => format!("{} ({})", stem, counter),
        };
        let candidate = parent.join(new_name);
        if !candidate.exists() {
            return candidate;
        }
        counter += 1;
    }
}

#[tauri::command]
fn set_compact_window(window: WebviewWindow, compact: bool) -> Result<(), String> {
    if compact {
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
        let _ = window.set_min_size(Some(Size::Logical(LogicalSize {
            width: 660.0,
            height: 430.0,
        })));
        window
            .set_size(Size::Logical(LogicalSize {
                width: 820.0,
                height: 530.0,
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
fn check_disk_space(path: String) -> Result<DiskSpaceInfo, String> {
    #[cfg(target_os = "windows")]
    {
        let mut target = PathBuf::from(&path);
        while !target.exists() {
            if let Some(p) = target.parent() {
                target = p.to_path_buf();
            } else {
                break;
            }
        }
        let wide: Vec<u16> = target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut free_avail: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut total_free: u64 = 0;

        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_avail,
                &mut total_bytes,
                &mut total_free,
            )
        };
        if ok != 0 {
            Ok(DiskSpaceInfo {
                free_bytes: free_avail,
                total_bytes,
            })
        } else {
            Err("تعذر قراءة المساحة الفارغة في الوجهة".into())
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("غير مدعوم على هذا النظام".into())
    }
}

#[tauri::command]
fn save_velox_file(path: String, preset: Preset) -> Result<(), String> {
    let json = serde_json::to_string_pretty(&preset).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_velox_file(path: String) -> Result<Preset, String> {
    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&content).map_err(|e| format!("ملف غير صالح: {}", e))
}

#[tauri::command]
fn save_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(path, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn auto_save_report(
    folder: Option<String>,
    filename: String,
    content: String,
) -> Result<String, String> {
    let dir = match folder.filter(|f| !f.trim().is_empty()) {
        Some(f) => PathBuf::from(f),
        None => get_default_logs_dir(),
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let full_path = dir.join(filename);
    std::fs::write(&full_path, content).map_err(|e| e.to_string())?;
    Ok(full_path.to_string_lossy().to_string())
}

#[tauri::command]
fn execute_post_action(action: String, target_path: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = match action.as_str() {
            "shutdown" => {
                let mut c = std::process::Command::new("shutdown");
                c.args(["/s", "/t", "5"]);
                c
            }
            "sleep" => {
                let mut c = std::process::Command::new("rundll32.exe");
                c.args(["powrprof.dll,SetSuspendState", "0,1,0"]);
                c
            }
            "lock" => {
                let mut c = std::process::Command::new("rundll32.exe");
                c.args(["user32.dll,LockWorkStation"]);
                c
            }
            "open_file" => {
                let path = target_path.ok_or("لم يتم تحديد ملف لفتحه")?;
                let mut c = std::process::Command::new("cmd");
                c.args(["/C", "start", "", &path]);
                c
            }
            _ => return Ok(()),
        };
        cmd.creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn scan_paths(paths: Vec<String>) -> Result<Vec<ScannedFile>, String> {
    tokio::task::spawn_blocking(move || {
        let mut results = Vec::new();
        let now_ns = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let mut counter: u64 = 0;

        for raw in paths {
            let src_path = PathBuf::from(&raw);
            if src_path.is_file() {
                if let Ok(meta) = std::fs::metadata(&src_path) {
                    counter += 1;
                    let name = src_path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default();
                    let modified_ms = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);

                    results.push(ScannedFile {
                        id: format!("f_{}_{}", now_ns, counter),
                        name: name.clone(),
                        src_path: raw,
                        rel_path: name,
                        size: meta.len(),
                        modified_ms,
                        is_dir: false,
                        custom_dest: None,
                    });
                }
            } else if src_path.is_dir() {
                let root_name = src_path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "folder".into());

                for entry in WalkDir::new(&src_path).into_iter().filter_map(|e| e.ok()) {
                    let ft = entry.file_type();
                    if ft.is_file() {
                        if let Ok(meta) = entry.metadata() {
                            counter += 1;
                            let rel = entry.path().strip_prefix(&src_path).unwrap_or(Path::new(""));
                            let rel_full = Path::new(&root_name).join(rel);
                            let name = entry.file_name().to_string_lossy().to_string();
                            let modified_ms = meta
                                .modified()
                                .ok()
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);

                            results.push(ScannedFile {
                                id: format!("f_{}_{}", now_ns, counter),
                                name,
                                src_path: entry.path().to_string_lossy().to_string(),
                                rel_path: rel_full.to_string_lossy().replace('\\', "/"),
                                size: meta.len(),
                                modified_ms,
                                is_dir: false,
                                custom_dest: None,
                            });
                        }
                    } else if ft.is_dir() {
                        let is_empty_leaf = std::fs::read_dir(entry.path())
                            .map(|mut d| d.next().is_none())
                            .unwrap_or(false);
                        if is_empty_leaf {
                            counter += 1;
                            let rel = entry.path().strip_prefix(&src_path).unwrap_or(Path::new(""));
                            let rel_full = if rel.as_os_str().is_empty() {
                                PathBuf::from(&root_name)
                            } else {
                                Path::new(&root_name).join(rel)
                            };
                            let name = entry.file_name().to_string_lossy().to_string();
                            let modified_ms = entry
                                .metadata()
                                .ok()
                                .and_then(|m| m.modified().ok())
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);

                            results.push(ScannedFile {
                                id: format!("d_{}_{}", now_ns, counter),
                                name,
                                src_path: entry.path().to_string_lossy().to_string(),
                                rel_path: rel_full.to_string_lossy().replace('\\', "/"),
                                size: 0,
                                modified_ms,
                                is_dir: true,
                                custom_dest: None,
                            });
                        }
                    }
                }
            }
        }
        results
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn enqueue_items(state: State<'_, TransferState>, items: Vec<ScannedFile>) -> Result<u64, String> {
    let mut added_bytes: u64 = 0;
    let mut added_count: u64 = 0;
    if let Ok(mut q) = state.queue.lock() {
        let existing_ids: HashSet<String> = q.iter().map(|i| i.id.clone()).collect();
        for item in items {
            if !existing_ids.contains(&item.id) {
                added_bytes += item.size;
                added_count += 1;
                q.push_back(item);
            }
        }
    }
    state.total_count.fetch_add(added_count, Ordering::Relaxed);
    let new_total = state.total_bytes.fetch_add(added_bytes, Ordering::Relaxed) + added_bytes;
    Ok(new_total)
}

#[tauri::command]
fn remove_queue_items(state: State<'_, TransferState>, ids: Vec<String>) -> Result<u64, String> {
    let id_set: HashSet<String> = ids.into_iter().collect();
    let mut removed_bytes: u64 = 0;
    let mut removed_count: u64 = 0;
    if let Ok(mut q) = state.queue.lock() {
        q.retain(|item| {
            if id_set.contains(&item.id) {
                removed_bytes += item.size;
                removed_count += 1;
                false
            } else {
                true
            }
        });
    }
    let _ = state.total_count.try_update(Ordering::Relaxed, Ordering::Relaxed, |cur| {
        Some(cur.saturating_sub(removed_count))
    });
    let _ = state.total_bytes.try_update(Ordering::Relaxed, Ordering::Relaxed, |cur| {
        Some(cur.saturating_sub(removed_bytes))
    });
    Ok(state.total_bytes.load(Ordering::Relaxed))
}

#[tauri::command]
fn resolve_conflict(state: State<'_, TransferState>, decision: ConflictDecision) {
    if let Ok(mut tx_guard) = state.conflict_tx.lock() {
        if let Some(tx) = tx_guard.take() {
            let _ = tx.send(decision);
        }
    }
}

#[tauri::command]
fn resolve_error(state: State<'_, TransferState>, decision: ErrorDecision) {
    if let Ok(mut tx_guard) = state.error_tx.lock() {
        if let Some(tx) = tx_guard.take() {
            let _ = tx.send(decision);
        }
    }
}

#[tauri::command]
fn toggle_pause(state: State<'_, TransferState>) -> bool {
    let next = !state.is_paused.load(Ordering::Relaxed);
    state.is_paused.store(next, Ordering::Relaxed);
    next
}

#[tauri::command]
fn cancel_transfer(state: State<'_, TransferState>) {
    state.is_cancelled.store(true, Ordering::Relaxed);
    state.is_paused.store(false, Ordering::Relaxed);
    if let Ok(mut tx_guard) = state.conflict_tx.lock() {
        if let Some(tx) = tx_guard.take() {
            let _ = tx.send(ConflictDecision {
                action: "cancel".into(),
                apply_all: false,
            });
        }
    }
    if let Ok(mut tx_guard) = state.error_tx.lock() {
        if let Some(tx) = tx_guard.take() {
            let _ = tx.send(ErrorDecision {
                action: "abort".into(),
                apply_all: false,
            });
        }
    }
}

fn collect_removable_ancestors(item: &ScannedFile, set: &mut HashSet<PathBuf>) {
    let depth = item.rel_path.split('/').count();
    let mut curr = PathBuf::from(&item.src_path);
    if item.is_dir {
        set.insert(curr.clone());
    }
    for _ in 1..depth {
        if let Some(p) = curr.parent() {
            let pb = p.to_path_buf();
            set.insert(pb.clone());
            curr = pb;
        }
    }
}

#[tauri::command]
async fn start_transfer(
    app: AppHandle,
    state: State<'_, TransferState>,
    items: Vec<ScannedFile>,
    destination: String,
    is_move: bool,
    conflict_policy: String,
    error_policy: String,
) -> Result<(), String> {
    if state.is_running.swap(true, Ordering::SeqCst) {
        return Err("Transfer already running".into());
    }

    state.is_paused.store(false, Ordering::Relaxed);
    state.is_cancelled.store(false, Ordering::Relaxed);

    let initial_bytes: u64 = items.iter().map(|i| i.size).sum();
    let initial_count: u64 = items.len() as u64;
    state.total_bytes.store(initial_bytes, Ordering::Relaxed);
    state.total_count.store(initial_count, Ordering::Relaxed);

    if let Ok(mut q) = state.queue.lock() {
        q.clear();
        for item in items {
            q.push_back(item);
        }
    }

    let is_paused = state.is_paused.clone();
    let is_cancelled = state.is_cancelled.clone();
    let is_running = state.is_running.clone();
    let queue = state.queue.clone();
    let total_bytes_atomic = state.total_bytes.clone();
    let total_count_atomic = state.total_count.clone();
    let conflict_tx_arc = state.conflict_tx.clone();
    let error_tx_arc = state.error_tx.clone();

    tokio::spawn(async move {
        let default_dest_root = PathBuf::from(&destination);
        let mut active_conflict_policy = conflict_policy;
        let mut active_error_policy = error_policy;
        let start_time = Instant::now();
        let mut last_emit = Instant::now();
        let mut total_transferred: u64 = 0;
        let mut completed_count: u64 = 0;
        let mut window_bytes: u64 = 0;
        let mut window_start = Instant::now();
        let mut current_speed: f64 = 0.0;
        let mut buffer = vec![0u8; 2 * 1024 * 1024];

        let mut retry_counts: HashMap<String, u8> = HashMap::new();
        let mut deferred_ids: HashSet<String> = HashSet::new();
        let mut dirs_to_cleanup: HashSet<PathBuf> = HashSet::new();

        while let Some(item) = {
            let mut q = queue.lock().unwrap();
            q.pop_front()
        } {
            if is_cancelled.load(Ordering::Relaxed) {
                break;
            }

            let src_path = PathBuf::from(&item.src_path);
            let item_dest_root = item
                .custom_dest
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| default_dest_root.clone());

            if item_dest_root.as_os_str().is_empty() {
                completed_count += 1;
                let _ = app.emit(
                    "error-logged",
                    ErrorLogEntry {
                        id: item.id.clone(),
                        timestamp_ms: now_ms(),
                        file_name: item.name.clone(),
                        size: item.size,
                        src_path: item.src_path.clone(),
                        dst_path: String::new(),
                        error_msg: "لم يتم تحديد وجهة".into(),
                    },
                );
                let _ = app.emit("file-error", item.id.clone());
                continue;
            }

            let mut dst_path = item_dest_root.join(&item.rel_path);

            if item.is_dir {
                match fs::create_dir_all(&dst_path).await {
                    Ok(_) => {
                        completed_count += 1;
                        if is_move {
                            collect_removable_ancestors(&item, &mut dirs_to_cleanup);
                        }
                        let _ = app.emit("file-completed", item.id.clone());
                    }
                    Err(e) => {
                        completed_count += 1;
                        let _ = app.emit(
                            "error-logged",
                            ErrorLogEntry {
                                id: item.id.clone(),
                                timestamp_ms: now_ms(),
                                file_name: item.name.clone(),
                                size: 0,
                                src_path: item.src_path.clone(),
                                dst_path: dst_path.to_string_lossy().to_string(),
                                error_msg: e.to_string(),
                            },
                        );
                        let _ = app.emit("file-error", item.id.clone());
                        if active_error_policy == "abort" {
                            is_cancelled.store(true, Ordering::Relaxed);
                            break;
                        }
                    }
                }
                continue;
            }

            if dst_path.exists() {
                let action = if active_conflict_policy == "ask" {
                    let (tx, rx) = oneshot::channel();
                    if let Ok(mut guard) = conflict_tx_arc.lock() {
                        *guard = Some(tx);
                    }
                    let _ = app.emit(
                        "transfer-conflict",
                        ConflictPayload {
                            file_name: item.name.clone(),
                            src_path: item.src_path.clone(),
                            dst_path: dst_path.to_string_lossy().to_string(),
                        },
                    );
                    match rx.await {
                        Ok(dec) => {
                            if dec.apply_all && dec.action != "cancel" {
                                active_conflict_policy = dec.action.clone();
                            }
                            dec.action
                        }
                        Err(_) => "cancel".into(),
                    }
                } else {
                    active_conflict_policy.clone()
                };

                window_start = Instant::now();
                window_bytes = 0;

                if action != "cancel" {
                    let final_dst_str = if action == "rename" {
                        dst_path = get_unique_path(&dst_path);
                        dst_path.to_string_lossy().to_string()
                    } else {
                        dst_path.to_string_lossy().to_string()
                    };
                    let _ = app.emit(
                        "conflict-logged",
                        ConflictLogEntry {
                            timestamp_ms: now_ms(),
                            file_name: item.name.clone(),
                            size: item.size,
                            action: action.clone(),
                            src_path: item.src_path.clone(),
                            dst_path: final_dst_str,
                        },
                    );
                }

                match action.as_str() {
                    "skip" => {
                        total_transferred += item.size;
                        completed_count += 1;
                        let _ = app.emit("file-skipped", item.id.clone());
                        continue;
                    }
                    "cancel" => {
                        is_cancelled.store(true, Ordering::Relaxed);
                        break;
                    }
                    _ => {}
                }
            }

            let dst_display = dst_path.to_string_lossy().to_string();

            'file_attempt: loop {
                if is_cancelled.load(Ordering::Relaxed) {
                    break 'file_attempt;
                }

                // النقل اللحظي (Instant Move) لو المصدر والوجهة على نفس الدرايف
                if is_move {
                    if let Some(parent) = dst_path.parent() {
                        let _ = fs::create_dir_all(parent).await;
                    }
                    if fs::rename(&src_path, &dst_path).await.is_ok() {
                        total_transferred += item.size;
                        completed_count += 1;
                        collect_removable_ancestors(&item, &mut dirs_to_cleanup);
                        let _ = app.emit("file-completed", item.id.clone());
                        if last_emit.elapsed() >= Duration::from_millis(80) {
                            let total_bytes = total_bytes_atomic.load(Ordering::Relaxed);
                            let total_count = total_count_atomic.load(Ordering::Relaxed);
                            let elapsed_f = start_time.elapsed().as_secs_f64();
                            let avg_speed = if elapsed_f > 0.05 {
                                total_transferred as f64 / elapsed_f
                            } else {
                                0.0
                            };
                            let total_percent = if total_bytes > 0 {
                                ((total_transferred as f64 / total_bytes as f64) * 100.0).min(100.0)
                            } else {
                                100.0
                            };
                            let _ = app.emit(
                                "transfer-progress",
                                ProgressPayload {
                                    current_id: item.id.clone(),
                                    current_file: item.name.clone(),
                                    current_src: item.src_path.clone(),
                                    current_dst: dst_display.clone(),
                                    file_transferred: item.size,
                                    file_total: item.size,
                                    file_percent: 100.0,
                                    total_transferred,
                                    total_bytes,
                                    total_percent,
                                    completed_count,
                                    total_count,
                                    speed_bps: avg_speed,
                                    avg_speed_bps: avg_speed,
                                    eta_seconds: 0,
                                    elapsed_seconds: start_time.elapsed().as_secs(),
                                    status: "running".into(),
                                },
                            );
                            last_emit = Instant::now();
                        }
                        break 'file_attempt;
                    }
                }

                let mut file_transferred: u64 = 0;
                let file_total = item.size;
                let attempt_res: Result<(), String> = async {
                    if let Some(parent) = dst_path.parent() {
                        fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
                    }
                    let mut src_file = File::open(&src_path).await.map_err(|e| e.to_string())?;
                    let mut dst_file = File::create(&dst_path).await.map_err(|e| e.to_string())?;

                    loop {
                        if is_cancelled.load(Ordering::Relaxed) {
                            drop(dst_file);
                            let _ = fs::remove_file(&dst_path).await;
                            return Err("__CANCELLED__".into());
                        }

                        while is_paused.load(Ordering::Relaxed) {
                            if is_cancelled.load(Ordering::Relaxed) {
                                break;
                            }
                            tokio::time::sleep(Duration::from_millis(100)).await;
                            window_start = Instant::now();
                            window_bytes = 0;
                        }

                        let bytes_read = src_file.read(&mut buffer).await.map_err(|e| e.to_string())?;
                        if bytes_read == 0 {
                            break;
                        }

                        dst_file
                            .write_all(&buffer[..bytes_read])
                            .await
                            .map_err(|e| e.to_string())?;

                        file_transferred += bytes_read as u64;
                        total_transferred += bytes_read as u64;
                        window_bytes += bytes_read as u64;

                        if last_emit.elapsed() >= Duration::from_millis(100) {
                            let win_secs = window_start.elapsed().as_secs_f64();
                            if win_secs >= 0.4 {
                                current_speed = window_bytes as f64 / win_secs;
                                window_bytes = 0;
                                window_start = Instant::now();
                            } else if win_secs > 0.0 && current_speed == 0.0 {
                                current_speed = window_bytes as f64 / win_secs;
                            }

                            let elapsed_f = start_time.elapsed().as_secs_f64();
                            let avg_speed = if elapsed_f > 0.05 {
                                total_transferred as f64 / elapsed_f
                            } else {
                                current_speed
                            };

                            let total_bytes = total_bytes_atomic.load(Ordering::Relaxed);
                            let total_count = total_count_atomic.load(Ordering::Relaxed);
                            let remaining = total_bytes.saturating_sub(total_transferred);
                            let eta = if current_speed > 0.0 {
                                (remaining as f64 / current_speed) as u64
                            } else {
                                0
                            };
                            let file_percent = if file_total > 0 {
                                (file_transferred as f64 / file_total as f64) * 100.0
                            } else {
                                100.0
                            };
                            let total_percent = if total_bytes > 0 {
                                ((total_transferred as f64 / total_bytes as f64) * 100.0).min(100.0)
                            } else {
                                100.0
                            };

                            let _ = app.emit(
                                "transfer-progress",
                                ProgressPayload {
                                    current_id: item.id.clone(),
                                    current_file: item.name.clone(),
                                    current_src: item.src_path.clone(),
                                    current_dst: dst_display.clone(),
                                    file_transferred,
                                    file_total,
                                    file_percent,
                                    total_transferred,
                                    total_bytes,
                                    total_percent,
                                    completed_count,
                                    total_count,
                                    speed_bps: current_speed,
                                    avg_speed_bps: avg_speed,
                                    eta_seconds: eta,
                                    elapsed_seconds: start_time.elapsed().as_secs(),
                                    status: "running".into(),
                                },
                            );
                            last_emit = Instant::now();
                        }
                    }

                    if is_move {
                        drop(src_file);
                        fs::remove_file(&src_path).await.map_err(|e| e.to_string())?;
                        collect_removable_ancestors(&item, &mut dirs_to_cleanup);
                    }
                    Ok(())
                }
                .await;

                match attempt_res {
                    Ok(()) => {
                        completed_count += 1;
                        let _ = app.emit("file-completed", item.id.clone());
                        break 'file_attempt;
                    }
                    Err(err_msg) if err_msg == "__CANCELLED__" => {
                        break 'file_attempt;
                    }
                    Err(err_msg) => {
                        total_transferred = total_transferred.saturating_sub(file_transferred);
                        let _ = fs::remove_file(&dst_path).await;
                        let saved_err = err_msg.clone();

                        let chosen_action = match active_error_policy.as_str() {
                            "retry" => {
                                let count = retry_counts.entry(item.id.clone()).or_insert(0);
                                if *count < 3 {
                                    *count += 1;
                                    tokio::time::sleep(Duration::from_secs(2)).await;
                                    "retry".to_string()
                                } else {
                                    "skip".to_string()
                                }
                            }
                            "move_to_end" => {
                                if deferred_ids.insert(item.id.clone()) {
                                    "move_to_end".to_string()
                                } else {
                                    "skip".to_string()
                                }
                            }
                            "skip" => "skip".to_string(),
                            "abort" => "abort".to_string(),
                            _ => {
                                let (tx, rx) = oneshot::channel();
                                if let Ok(mut guard) = error_tx_arc.lock() {
                                    *guard = Some(tx);
                                }
                                let _ = app.emit(
                                    "transfer-error",
                                    ErrorPayload {
                                        file_name: item.name.clone(),
                                        src_path: item.src_path.clone(),
                                        dst_path: dst_display.clone(),
                                        error_msg: err_msg,
                                    },
                                );
                                match rx.await {
                                    Ok(dec) => {
                                        if dec.apply_all && dec.action != "abort" {
                                            active_error_policy = dec.action.clone();
                                        }
                                        dec.action
                                    }
                                    Err(_) => "abort".into(),
                                }
                            }
                        };

                        window_start = Instant::now();
                        window_bytes = 0;

                        match chosen_action.as_str() {
                            "retry" => continue 'file_attempt,
                            "move_to_end" => {
                                if let Ok(mut q) = queue.lock() {
                                    q.push_back(item.clone());
                                }
                                break 'file_attempt;
                            }
                            "abort" => {
                                let _ = app.emit(
                                    "error-logged",
                                    ErrorLogEntry {
                                        id: item.id.clone(),
                                        timestamp_ms: now_ms(),
                                        file_name: item.name.clone(),
                                        size: item.size,
                                        src_path: item.src_path.clone(),
                                        dst_path: dst_display.clone(),
                                        error_msg: saved_err,
                                    },
                                );
                                is_cancelled.store(true, Ordering::Relaxed);
                                break 'file_attempt;
                            }
                            _ => {
                                completed_count += 1;
                                let _ = app.emit(
                                    "error-logged",
                                    ErrorLogEntry {
                                        id: item.id.clone(),
                                        timestamp_ms: now_ms(),
                                        file_name: item.name.clone(),
                                        size: item.size,
                                        src_path: item.src_path.clone(),
                                        dst_path: dst_display.clone(),
                                        error_msg: saved_err,
                                    },
                                );
                                let _ = app.emit("file-error", item.id.clone());
                                break 'file_attempt;
                            }
                        }
                    }
                }
            }
        }

        let cancelled = is_cancelled.load(Ordering::Relaxed);
        if is_move && !cancelled && !dirs_to_cleanup.is_empty() {
            let mut sorted_dirs: Vec<PathBuf> = dirs_to_cleanup.into_iter().collect();
            sorted_dirs.sort_by(|a, b| b.as_os_str().len().cmp(&a.as_os_str().len()));
            for dir in sorted_dirs {
                let _ = fs::remove_dir(&dir).await;
            }
        }

        let elapsed_f = start_time.elapsed().as_secs_f64();
        let final_avg = if elapsed_f > 0.05 {
            total_transferred as f64 / elapsed_f
        } else {
            0.0
        };
        let final_total = total_bytes_atomic.load(Ordering::Relaxed);
        let final_count = total_count_atomic.load(Ordering::Relaxed);

        let _ = app.emit(
            "transfer-progress",
            ProgressPayload {
                current_id: String::new(),
                current_file: String::new(),
                current_src: String::new(),
                current_dst: String::new(),
                file_transferred: 0,
                file_total: 0,
                file_percent: if cancelled { 0.0 } else { 100.0 },
                total_transferred,
                total_bytes: final_total,
                total_percent: if cancelled { 0.0 } else { 100.0 },
                completed_count,
                total_count: final_count,
                speed_bps: 0.0,
                avg_speed_bps: final_avg,
                eta_seconds: 0,
                elapsed_seconds: start_time.elapsed().as_secs(),
                status: if cancelled {
                    "cancelled".into()
                } else {
                    "completed".into()
                },
            },
        );

        is_running.store(false, Ordering::SeqCst);
    });

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[tauri::command]
fn win_minimize(window: WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn win_toggle_maximize(window: WebviewWindow) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
fn win_close(window: WebviewWindow, state: State<'_, TransferState>) {
    if state.close_to_tray.load(Ordering::Relaxed) {
        let _ = window.hide();
    } else {
        let _ = window.close();
    }
}

#[tauri::command]
fn win_start_dragging(window: WebviewWindow) {
    let _ = window.start_dragging();
}
pub fn run() {
    #[cfg(target_os = "windows")]
    if !ensure_single_instance() {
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
            start_paste_interceptor(app.handle().clone());

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<TransferState>();
                if state.close_to_tray.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            scan_paths,
            check_disk_space,
            open_external_url,
            set_background_options,
            get_startup_args,
            get_integration_status,
            enable_startup_appdata,
            disable_startup,
            set_windows_integration,
            open_logs_folder,
            set_compact_window,
            set_always_on_top,
            enqueue_items,
            remove_queue_items,
            resolve_conflict,
            resolve_error,
            save_velox_file,
            load_velox_file,
            save_text_file,
            auto_save_report,
            execute_post_action,
            start_transfer,
            toggle_pause,
            cancel_transfer,
			win_minimize,
            win_toggle_maximize,
            win_close,
            win_start_dragging,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}