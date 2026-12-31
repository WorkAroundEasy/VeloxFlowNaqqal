use crate::fs_utils::{get_appdata_root, shell_open_target};
use crate::models::{IntegrationStatus, TransferState};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::State;

#[cfg(target_os = "windows")]
use crate::models::ClipboardPastePayload;
#[cfg(target_os = "windows")]
use crate::win_api::*;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use std::sync::OnceLock;
#[cfg(target_os = "windows")]
use std::time::Duration;
#[cfg(target_os = "windows")]
use tauri::{AppHandle, Emitter, Manager};

static INTERCEPT_PASTE_ENABLED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static LAST_CLIP_WAS_CUT: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static BYPASS_NEXT_PASTE: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static PASTE_TX: OnceLock<std::sync::mpsc::Sender<isize>> = OnceLock::new();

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
fn is_text_input_focused(hwnd: isize) -> bool {
    unsafe {
        let tid = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());
        if tid == 0 {
            return false;
        }
        let mut gti = GuiThreadInfo {
            cb_size: std::mem::size_of::<GuiThreadInfo>() as u32,
            flags: 0,
            hwnd_active: 0,
            hwnd_focus: 0,
            hwnd_capture: 0,
            hwnd_menu_owner: 0,
            hwnd_move_size: 0,
            hwnd_caret: 0,
            rc_caret: Rect {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
        };
        if GetGUIThreadInfo(tid, &mut gti) == 0 {
            return false;
        }
        if gti.hwnd_caret != 0 {
            return true;
        }
        if gti.hwnd_focus != 0 {
            let cls = get_window_class(gti.hwnd_focus).to_lowercase();
            if cls.contains("edit")
                || cls.contains("inputsite")
                || cls.contains("desktopchildsitebridge")
                || cls.contains("xaml")
                || cls.contains("combobox")
                || cls.contains("textbox")
            {
                return true;
            }
        }
        false
    }
}

#[cfg(target_os = "windows")]
fn get_real_desktop_path() -> String {
    const FOLDERID_DESKTOP: Guid = Guid {
        data1: 0xB4BFCC3A,
        data2: 0xDB2C,
        data3: 0x424C,
        data4: [0xB0, 0x29, 0x7F, 0xE9, 0x9A, 0x87, 0xC6, 0x41],
    };
    let mut ptr: *mut u16 = std::ptr::null_mut();
    let hr = unsafe { SHGetKnownFolderPath(&FOLDERID_DESKTOP, 0, 0, &mut ptr) };
    if hr == 0 && !ptr.is_null() {
        let mut len = 0usize;
        unsafe {
            while *ptr.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            let path = String::from_utf16_lossy(slice);
            CoTaskMemFree(ptr as *mut std::ffi::c_void);
            if !path.is_empty() {
                return path;
            }
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile)
            .join("Desktop")
            .to_string_lossy()
            .to_string();
    }
    String::new()
}

#[cfg(target_os = "windows")]
fn is_explorer_or_desktop(cls: &str) -> bool {
    cls == "CabinetWClass"
        || cls == "ExploreWClass"
        || cls == "Progman"
        || cls == "WorkerW"
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn ll_keyboard_proc(n_code: i32, w_param: usize, l_param: isize) -> isize {
    if n_code >= 0 && w_param == 0x0100 && INTERCEPT_PASTE_ENABLED.load(Ordering::Relaxed) {
        let kb = unsafe { &*(l_param as *const KbdLlHookStruct) };
        let ctrl_down = (unsafe { GetAsyncKeyState(0x11) } as u16 & 0x8000) != 0;
        let alt_down = (unsafe { GetAsyncKeyState(0x12) } as u16 & 0x8000) != 0;
        let shift_down = (unsafe { GetAsyncKeyState(0x10) } as u16 & 0x8000) != 0;

        // تتبّع Ctrl+X و Ctrl+C في Explorer/Desktop كإشارة مساعدة بجانب Preferred DropEffect
        if ctrl_down && !alt_down && !shift_down && (kb.vk_code == 0x58 || kb.vk_code == 0x43) {
            let hwnd = unsafe { GetForegroundWindow() };
            let cls = get_window_class(hwnd);
            if is_explorer_or_desktop(&cls) && !is_text_input_focused(hwnd) {
                LAST_CLIP_WAS_CUT.store(kb.vk_code == 0x58, Ordering::Relaxed);
            }
        }

        let is_ctrl_v = kb.vk_code == 0x56 && ctrl_down && !alt_down && !shift_down;
        let is_shift_ins = kb.vk_code == 0x2D && shift_down && !ctrl_down && !alt_down;

        if (is_ctrl_v || is_shift_ins) && unsafe { IsClipboardFormatAvailable(15) } != 0 {
            if BYPASS_NEXT_PASTE.swap(false, Ordering::SeqCst) {
                return unsafe { CallNextHookEx(0, n_code, w_param, l_param) };
            }
            let hwnd = unsafe { GetForegroundWindow() };
            let cls = get_window_class(hwnd);
            if is_explorer_or_desktop(&cls) && !is_text_input_focused(hwnd) {
                if let Some(tx) = PASTE_TX.get() {
                    let _ = tx.send(hwnd);
                    return 1;
                }
            }
        }
    }
    unsafe { CallNextHookEx(0, n_code, w_param, l_param) }
}

#[cfg(target_os = "windows")]
fn read_clipboard_files() -> Option<(Vec<String>, bool)> {
    unsafe {
        let mut opened = false;
        for _ in 0..6 {
            if OpenClipboard(0) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        if !opened {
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

        let mut drop_effect: Option<u32> = None;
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
                    drop_effect = Some(*ptr);
                    GlobalUnlock(h_eff);
                }
            }
        }

        CloseClipboard();

        let cut_hint = LAST_CLIP_WAS_CUT.swap(false, Ordering::Relaxed);
        let is_move = match drop_effect {
            Some(eff) if (eff & 2) != 0 && (eff & 1) == 0 => true,
            Some(eff) if (eff & 1) != 0 && (eff & 2) == 0 => false,
            _ => cut_hint,
        };

        if paths.is_empty() {
            None
        } else {
            Some((paths, is_move))
        }
    }
}

#[cfg(target_os = "windows")]
struct ComPtr(*mut std::ffi::c_void);

#[cfg(target_os = "windows")]
impl ComPtr {
    fn as_ptr(&self) -> *mut std::ffi::c_void {
        self.0
    }
    unsafe fn vtable(&self) -> *const *const std::ffi::c_void {
        *(self.0 as *const *const *const std::ffi::c_void)
    }
    unsafe fn query_interface(&self, riid: &Guid) -> Option<ComPtr> {
        type QiFn = unsafe extern "system" fn(
            *mut std::ffi::c_void,
            *const Guid,
            *mut *mut std::ffi::c_void,
        ) -> i32;
        let qi: QiFn = std::mem::transmute(*self.vtable().add(0));
        let mut out: *mut std::ffi::c_void = std::ptr::null_mut();
        if qi(self.0, riid, &mut out) >= 0 && !out.is_null() {
            Some(ComPtr(out))
        } else {
            None
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                type RelFn = unsafe extern "system" fn(*mut std::ffi::c_void) -> u32;
                let rel: RelFn = std::mem::transmute(*self.vtable().add(2));
                rel(self.0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn replay_native_ctrl_v() {
    BYPASS_NEXT_PASTE.store(true, Ordering::SeqCst);
    const INPUT_KEYBOARD: u32 = 1;
    const KEYEVENTF_KEYUP: u32 = 0x0002;
    const VK_CONTROL: u16 = 0x11;
    const VK_V: u16 = 0x56;
    let inputs = [
        Input {
            r#type: INPUT_KEYBOARD,
            u: InputUnion {
                ki: KeybdInput { w_vk: VK_CONTROL, w_scan: 0, dw_flags: 0, time: 0, dw_extra_info: 0 },
            },
        },
        Input {
            r#type: INPUT_KEYBOARD,
            u: InputUnion {
                ki: KeybdInput { w_vk: VK_V, w_scan: 0, dw_flags: 0, time: 0, dw_extra_info: 0 },
            },
        },
        Input {
            r#type: INPUT_KEYBOARD,
            u: InputUnion {
                ki: KeybdInput { w_vk: VK_V, w_scan: 0, dw_flags: KEYEVENTF_KEYUP, time: 0, dw_extra_info: 0 },
            },
        },
        Input {
            r#type: INPUT_KEYBOARD,
            u: InputUnion {
                ki: KeybdInput { w_vk: VK_CONTROL, w_scan: 0, dw_flags: KEYEVENTF_KEYUP, time: 0, dw_extra_info: 0 },
            },
        },
    ];
    unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<Input>() as i32,
        );
    }
}

/// قراءة مسار التاب النشطة في Windows 10/11 Explorer عبر COM مباشر من Rust (بدون PowerShell أو DLL خارجي)
#[cfg(target_os = "windows")]
fn get_explorer_path_for_hwnd(hwnd: isize) -> String {
    let cls = get_window_class(hwnd);
    if cls == "Progman" || cls == "WorkerW" {
        return get_real_desktop_path();
    }

    const CLSID_SHELL_WINDOWS: Guid = Guid {
        data1: 0x9BA0_5972, data2: 0xF6A8, data3: 0x11CF,
        data4: [0xA4, 0x42, 0x00, 0xA0, 0xC9, 0x0A, 0x8F, 0x39],
    };
    const IID_ISHELL_WINDOWS: Guid = Guid {
        data1: 0x85CB_6900, data2: 0x4D95, data3: 0x11CF,
        data4: [0x96, 0x0C, 0x00, 0x80, 0xC7, 0xF4, 0xEE, 0x85],
    };
    const IID_ISERVICE_PROVIDER: Guid = Guid {
        data1: 0x6D51_40C1, data2: 0x7436, data3: 0x11CE,
        data4: [0x80, 0x34, 0x00, 0xAA, 0x00, 0x60, 0x09, 0xFA],
    };
    const SID_STOP_LEVEL_BROWSER: Guid = Guid {
        data1: 0x4C96_BE40, data2: 0x915C, data3: 0x11CF,
        data4: [0x99, 0xD3, 0x00, 0xAA, 0x00, 0x4A, 0xE8, 0x37],
    };
    const IID_ISHELL_BROWSER: Guid = Guid {
        data1: 0x0002_14E2, data2: 0x0000, data3: 0x0000,
        data4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
    };
    const IID_IFOLDER_VIEW: Guid = Guid {
        data1: 0xCDE7_25B0, data2: 0xCCC9, data3: 0x4519,
        data4: [0x91, 0x7E, 0x32, 0x5D, 0x72, 0xFA, 0xB4, 0xCE],
    };
    const IID_IPERSIST_FOLDER2: Guid = Guid {
        data1: 0x1AC3_D9F0, data2: 0x175C, data3: 0x11D1,
        data4: [0x95, 0xBE, 0x00, 0x60, 0x97, 0x97, 0xEA, 0x4F],
    };

    // في ويندوز 11: أول طفل من نوع ShellTabWindowClass هو التاب النشطة حالياً
    let tab_cls: Vec<u16> = "ShellTabWindowClass"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let active_tab_hwnd = unsafe { FindWindowExW(hwnd, 0, tab_cls.as_ptr(), std::ptr::null()) };

    unsafe {
        let mut sw_raw: *mut std::ffi::c_void = std::ptr::null_mut();
        if CoCreateInstance(
            &CLSID_SHELL_WINDOWS,
            std::ptr::null_mut(),
            0x17, // CLSCTX_ALL
            &IID_ISHELL_WINDOWS,
            &mut sw_raw,
        ) < 0
            || sw_raw.is_null()
        {
            return String::new();
        }
        let sw = ComPtr(sw_raw);

        type GetCountFn = unsafe extern "system" fn(*mut std::ffi::c_void, *mut i32) -> i32;
        type ItemFn = unsafe extern "system" fn(
            *mut std::ffi::c_void,
            Variant,
            *mut *mut std::ffi::c_void,
        ) -> i32;
        let get_count: GetCountFn = std::mem::transmute(*sw.vtable().add(7));
        let item_fn: ItemFn = std::mem::transmute(*sw.vtable().add(8));

        let mut count: i32 = 0;
        if get_count(sw.as_ptr(), &mut count) < 0 || count <= 0 {
            return String::new();
        }

        let mut fallback_path = String::new();

        for i in 0..count {
            let mut disp_raw: *mut std::ffi::c_void = std::ptr::null_mut();
            if item_fn(sw.as_ptr(), Variant::from_i32(i), &mut disp_raw) < 0 || disp_raw.is_null() {
                continue;
            }
            let disp = ComPtr(disp_raw);

            let Some(sp) = disp.query_interface(&IID_ISERVICE_PROVIDER) else {
                continue;
            };

            type QueryServiceFn = unsafe extern "system" fn(
                *mut std::ffi::c_void,
                *const Guid,
                *const Guid,
                *mut *mut std::ffi::c_void,
            ) -> i32;
            let qs: QueryServiceFn = std::mem::transmute(*sp.vtable().add(3));

            let mut sb_raw: *mut std::ffi::c_void = std::ptr::null_mut();
            if qs(sp.as_ptr(), &SID_STOP_LEVEL_BROWSER, &IID_ISHELL_BROWSER, &mut sb_raw) < 0
                || sb_raw.is_null()
            {
                continue;
            }
            let sb = ComPtr(sb_raw);

            type GetWindowFn = unsafe extern "system" fn(*mut std::ffi::c_void, *mut isize) -> i32;
            let get_win: GetWindowFn = std::mem::transmute(*sb.vtable().add(3));
            let mut tab_hwnd: isize = 0;
            if get_win(sb.as_ptr(), &mut tab_hwnd) < 0 || tab_hwnd == 0 {
                continue;
            }

            let root_hwnd = GetAncestor(tab_hwnd, 2); // GA_ROOT = 2
            let is_same_window = tab_hwnd == hwnd || root_hwnd == hwnd;
            if !is_same_window {
                continue;
            }

            let is_exact_tab = active_tab_hwnd != 0 && tab_hwnd == active_tab_hwnd;

            // استخراج مسار المجلد من IShellBrowser -> IShellView -> IFolderView -> IPersistFolder2
            type QueryViewFn = unsafe extern "system" fn(
                *mut std::ffi::c_void,
                *mut *mut std::ffi::c_void,
            ) -> i32;
            let qv: QueryViewFn = std::mem::transmute(*sb.vtable().add(15));
            let mut sv_raw: *mut std::ffi::c_void = std::ptr::null_mut();
            if qv(sb.as_ptr(), &mut sv_raw) < 0 || sv_raw.is_null() {
                continue;
            }
            let sv = ComPtr(sv_raw);

            let Some(fv) = sv.query_interface(&IID_IFOLDER_VIEW) else {
                continue;
            };

            type GetFolderFn = unsafe extern "system" fn(
                *mut std::ffi::c_void,
                *const Guid,
                *mut *mut std::ffi::c_void,
            ) -> i32;
            let gf: GetFolderFn = std::mem::transmute(*fv.vtable().add(5));
            let mut pf2_raw: *mut std::ffi::c_void = std::ptr::null_mut();
            if gf(fv.as_ptr(), &IID_IPERSIST_FOLDER2, &mut pf2_raw) < 0 || pf2_raw.is_null() {
                continue;
            }
            let pf2 = ComPtr(pf2_raw);

            type GetCurFolderFn = unsafe extern "system" fn(
                *mut std::ffi::c_void,
                *mut *mut std::ffi::c_void,
            ) -> i32;
            let gcf: GetCurFolderFn = std::mem::transmute(*pf2.vtable().add(5));
            let mut pidl: *mut std::ffi::c_void = std::ptr::null_mut();
            if gcf(pf2.as_ptr(), &mut pidl) < 0 || pidl.is_null() {
                continue;
            }

            let mut path_buf = [0u16; 1024];
            let ok = SHGetPathFromIDListW(pidl, path_buf.as_mut_ptr());
            ILFree(pidl);

            if ok != 0 {
                let len = path_buf.iter().position(|&c| c == 0).unwrap_or(0);
                let path = String::from_utf16_lossy(&path_buf[..len]);
                if !path.is_empty() {
                    if is_exact_tab || active_tab_hwnd == 0 {
                        return path;
                    }
                    if fallback_path.is_empty() {
                        fallback_path = path;
                    }
                }
            }
        }

        fallback_path
    }
}

#[cfg(target_os = "windows")]
pub fn start_paste_interceptor(app: AppHandle) {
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
        unsafe {
            let _ = OleInitialize(0);
        }
        while let Ok(hwnd) = rx.recv() {
            if let Some((paths, is_move)) = read_clipboard_files() {
                let destination = get_explorer_path_for_hwnd(hwnd);
                // لو المجلد افتراضي (زي This PC أو Recycle Bin) نرجّع اللصقة للويندوز عشان ما تسكتش
                if destination.is_empty() {
                    replay_native_ctrl_v();
                    continue;
                }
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
            } else {
                replay_native_ctrl_v();
            }
        }
    });
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("رابط غير صالح".into());
    }
    shell_open_target(&url)
}

#[tauri::command]
pub fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    unsafe {
        let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        let byte_len = wide.len() * 2;
        if OpenClipboard(0) == 0 {
            return Err("تعذر فتح الحافظة".into());
        }
        EmptyClipboard();
        let h_mem = GlobalAlloc(0x0002, byte_len);
        if h_mem == 0 {
            CloseClipboard();
            return Err("تعذر حجز ذاكرة للحافظة".into());
        }
        let ptr = GlobalLock(h_mem) as *mut u16;
        if ptr.is_null() {
            GlobalFree(h_mem);
            CloseClipboard();
            return Err("تعذر قفل ذاكرة الحافظة".into());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        GlobalUnlock(h_mem);
        if SetClipboardData(13, h_mem) == 0 {
            GlobalFree(h_mem);
            CloseClipboard();
            return Err("تعذر النسخ إلى الحافظة".into());
        }
        CloseClipboard();
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = text;
        Ok(())
    }
}

#[tauri::command]
pub fn set_background_options(
    state: State<'_, TransferState>,
    close_to_tray: bool,
    intercept_paste: bool,
) {
    state.close_to_tray.store(close_to_tray, Ordering::Relaxed);
    INTERCEPT_PASTE_ENABLED.store(intercept_paste, Ordering::Relaxed);
}

#[tauri::command]
pub fn get_integration_status() -> IntegrationStatus {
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
pub fn enable_startup_appdata() -> Result<String, String> {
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
        let exe_val = format!("\"{}\" --autostart", target_exe.to_string_lossy());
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
pub fn disable_startup() -> Result<(), String> {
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

#[cfg(target_os = "windows")]
pub fn upgrade_startup_reg_if_needed() {
    if let Ok(out) = std::process::Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "VeloxFlow",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if out.status.success() {
            let txt = String::from_utf8_lossy(&out.stdout);
            if !txt.to_lowercase().contains("--autostart") {
                let target_exe = get_appdata_root().join("VeloxFlow.exe");
                if target_exe.exists() {
                    let exe_val = format!("\"{}\" --autostart", target_exe.to_string_lossy());
                    let _ = run_reg(&[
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
                }
            }
        }
    }
}

#[tauri::command]
pub fn set_windows_integration(enable: bool) -> Result<(), String> {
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
pub fn execute_post_action(action: String, target_path: Option<String>) -> Result<(), String> {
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
                return shell_open_target(&path);
            }
            _ => return Ok(()),
        };
        cmd.creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
