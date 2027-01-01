#![allow(dead_code)]

pub const CREATE_NO_WINDOW: u32 = 0x08000000;
pub const MOVEFILE_REPLACE_EXISTING: u32 = 0x0000_0001;
pub const MOVEFILE_WRITE_THROUGH: u32 = 0x0000_0008;

// صلاحيات وأنماط فتح الملفات (تُستخدم عند نقل التواريخ والخصائص)
pub const FILE_READ_ATTRIBUTES: u32 = 0x0080;
pub const FILE_WRITE_ATTRIBUTES: u32 = 0x0100;
pub const FILE_SHARE_ALL: u32 = 0x0000_0007;
pub const OPEN_EXISTING: u32 = 3;
pub const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
pub const INVALID_HANDLE_VALUE: isize = -1;
/// FileBasicInfo من تعداد FILE_INFO_BY_HANDLE_CLASS
pub const FILE_BASIC_INFO_CLASS: i32 = 0;

/// FILE_BASIC_INFO: التواريخ الأربعة + الخصائص في نداء واحد
#[repr(C)]
#[derive(Default, Copy, Clone)]
pub struct FileBasicInfo {
    pub creation_time: i64,
    pub last_access_time: i64,
    pub last_write_time: i64,
    pub change_time: i64,
    pub file_attributes: u32,
    pub _pad: u32,
}

#[repr(C)]
pub struct KbdLlHookStruct {
    pub vk_code: u32,
    pub scan_code: u32,
    pub flags: u32,
    pub time: u32,
    pub dw_extra_info: usize,
}

#[repr(C)]
#[derive(Default, Copy, Clone)]
pub struct FileTime {
    pub dw_low_date_time: u32,
    pub dw_high_date_time: u32,
}

#[repr(C)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

#[repr(C)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[repr(C)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[repr(C)]
pub struct GuiThreadInfo {
    pub cb_size: u32,
    pub flags: u32,
    pub hwnd_active: isize,
    pub hwnd_focus: isize,
    pub hwnd_capture: isize,
    pub hwnd_menu_owner: isize,
    pub hwnd_move_size: isize,
    pub hwnd_caret: isize,
    pub rc_caret: Rect,
}


#[repr(C)]
#[derive(Copy, Clone)]
pub struct Variant {
    pub vt: u16,
    pub r1: u16,
    pub r2: u16,
    pub r3: u16,
    pub val_lo: u64,
    pub val_hi: u64,
}

impl Variant {
    pub fn from_i32(v: i32) -> Self {
        Self {
            vt: 3, // VT_I4
            r1: 0,
            r2: 0,
            r3: 0,
            val_lo: (v as u32) as u64,
            val_hi: 0,
        }
    }
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct KeybdInput {
    pub w_vk: u16,
    pub w_scan: u16,
    pub dw_flags: u32,
    pub time: u32,
    pub dw_extra_info: usize,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub union InputUnion {
    pub ki: KeybdInput,
    pub _pad: [u8; 32],
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct Input {
    pub r#type: u32,
    pub u: InputUnion,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    pub fn GetDiskFreeSpaceExW(
        lpDirectoryName: *const u16,
        lpFreeBytesAvailableToCaller: *mut u64,
        lpTotalNumberOfBytes: *mut u64,
        lpTotalNumberOfFreeBytes: *mut u64,
    ) -> i32;
    pub fn GlobalAlloc(uFlags: u32, dwBytes: usize) -> isize;
    pub fn GlobalFree(hMem: isize) -> isize;
    pub fn GlobalLock(hMem: isize) -> *mut u8;
    pub fn GlobalUnlock(hMem: isize) -> i32;
    pub fn GetLongPathNameW(
        lpszShortPath: *const u16,
        lpszLongPath: *mut u16,
        cchBuffer: u32,
    ) -> u32;
    pub fn CreateMutexW(
        lpMutexAttributes: isize,
        bInitialOwner: i32,
        lpName: *const u16,
    ) -> isize;
    pub fn GetLastError() -> u32;
    pub fn GetFileAttributesW(lpFileName: *const u16) -> u32;
    pub fn SetFileAttributesW(lpFileName: *const u16, dwFileAttributes: u32) -> i32;
    pub fn CreateFileW(
        lpFileName: *const u16,
        dwDesiredAccess: u32,
        dwShareMode: u32,
        lpSecurityAttributes: isize,
        dwCreationDisposition: u32,
        dwFlagsAndAttributes: u32,
        hTemplateFile: isize,
    ) -> isize;
    pub fn GetFileTime(
        hFile: isize,
        lpCreationTime: *mut FileTime,
        lpLastAccessTime: *mut FileTime,
        lpLastWriteTime: *mut FileTime,
    ) -> i32;
    pub fn SetFileTime(
        hFile: isize,
        lpCreationTime: *const FileTime,
        lpLastAccessTime: *const FileTime,
        lpLastWriteTime: *const FileTime,
    ) -> i32;
    pub fn CloseHandle(hObject: isize) -> i32;
    pub fn GetFileInformationByHandleEx(
        hFile: isize,
        FileInformationClass: i32,
        lpFileInformation: *mut std::ffi::c_void,
        dwBufferSize: u32,
    ) -> i32;
    pub fn SetFileInformationByHandle(
        hFile: isize,
        FileInformationClass: i32,
        lpFileInformation: *const std::ffi::c_void,
        dwBufferSize: u32,
    ) -> i32;
    pub fn CreateNamedPipeW(
        lpName: *const u16,
        dwOpenMode: u32,
        dwPipeMode: u32,
        nMaxInstances: u32,
        nOutBufferSize: u32,
        nInBufferSize: u32,
        nDefaultTimeOut: u32,
        lpSecurityAttributes: isize,
    ) -> isize;
    pub fn ConnectNamedPipe(hNamedPipe: isize, lpOverlapped: isize) -> i32;
    pub fn DisconnectNamedPipe(hNamedPipe: isize) -> i32;
    pub fn WaitNamedPipeW(lpNamedPipeName: *const u16, nTimeOut: u32) -> i32;
    pub fn ReadFile(
        hFile: isize,
        lpBuffer: *mut u8,
        nNumberOfBytesToRead: u32,
        lpNumberOfBytesRead: *mut u32,
        lpOverlapped: isize,
    ) -> i32;
    pub fn WriteFile(
        hFile: isize,
        lpBuffer: *const u8,
        nNumberOfBytesToWrite: u32,
        lpNumberOfBytesWritten: *mut u32,
        lpOverlapped: isize,
    ) -> i32;
    pub fn FlushFileBuffers(hFile: isize) -> i32;
    pub fn MoveFileExW(
        lpExistingFileName: *const u16,
        lpNewFileName: *const u16,
        dwFlags: u32,
    ) -> i32;
}

#[link(name = "user32")]
unsafe extern "system" {
    pub fn SetWindowsHookExW(
        idHook: i32,
        lpfn: unsafe extern "system" fn(i32, usize, isize) -> isize,
        hmod: isize,
        dwThreadId: u32,
    ) -> isize;
    pub fn CallNextHookEx(hhk: isize, nCode: i32, wParam: usize, lParam: isize) -> isize;
    pub fn GetMessageW(
        lpMsg: *mut [u8; 48],
        hWnd: isize,
        wMsgFilterMin: u32,
        wMsgFilterMax: u32,
    ) -> i32;
    pub fn GetAsyncKeyState(vKey: i32) -> i16;
    pub fn GetForegroundWindow() -> isize;
    pub fn GetClassNameW(hWnd: isize, lpClassName: *mut u16, nMaxCount: i32) -> i32;
    pub fn IsClipboardFormatAvailable(format: u32) -> i32;
    pub fn OpenClipboard(hWndNewOwner: isize) -> i32;
    pub fn GetClipboardData(uFormat: u32) -> isize;
    pub fn CloseClipboard() -> i32;
    pub fn RegisterClipboardFormatW(lpszFormat: *const u16) -> u32;
    pub fn FindWindowW(lpClassName: *const u16, lpWindowName: *const u16) -> isize;
    pub fn FindWindowExW(
        hWndParent: isize,
        hWndChildAfter: isize,
        lpszClass: *const u16,
        lpszWindow: *const u16,
    ) -> isize;
    pub fn ShowWindow(hWnd: isize, nCmdShow: i32) -> i32;
    pub fn SetForegroundWindow(hWnd: isize) -> i32;
    pub fn GetWindowThreadProcessId(hWnd: isize, lpdwProcessId: *mut u32) -> u32;
    pub fn GetGUIThreadInfo(idThread: u32, pgui: *mut GuiThreadInfo) -> i32;
    pub fn EmptyClipboard() -> i32;
    pub fn SetClipboardData(uFormat: u32, hMem: isize) -> isize;
    pub fn ReleaseCapture() -> i32;
    pub fn PostMessageW(hWnd: isize, Msg: u32, wParam: usize, lParam: isize) -> i32;
    pub fn GetCursorPos(lpPoint: *mut Point) -> i32;
    pub fn GetAncestor(hwnd: isize, gaFlags: u32) -> isize;
    pub fn SendInput(cInputs: u32, pInputs: *const Input, cbSize: i32) -> u32;
}

#[link(name = "shell32")]
unsafe extern "system" {
    pub fn DragQueryFileW(hDrop: isize, iFile: u32, lpszFile: *mut u16, cch: u32) -> u32;
    pub fn SHGetKnownFolderPath(
        rfid: *const Guid,
        dwFlags: u32,
        hToken: isize,
        ppszPath: *mut *mut u16,
    ) -> i32;
    pub fn ShellExecuteW(
        hwnd: isize,
        lpOperation: *const u16,
        lpFile: *const u16,
        lpParameters: *const u16,
        lpDirectory: *const u16,
        nShowCmd: i32,
    ) -> isize;
    pub fn SHGetPathFromIDListW(pidl: *const std::ffi::c_void, pszPath: *mut u16) -> i32;
    pub fn ILFree(pidl: *mut std::ffi::c_void);
}

#[link(name = "ole32")]
unsafe extern "system" {
    pub fn CoTaskMemFree(pv: *mut std::ffi::c_void);
    pub fn OleInitialize(pvReserved: isize) -> i32;
    pub fn CoCreateInstance(
        rclsid: *const Guid,
        pUnkOuter: *mut std::ffi::c_void,
        dwClsContext: u32,
        riid: *const Guid,
        ppv: *mut *mut std::ffi::c_void,
    ) -> i32;
}
