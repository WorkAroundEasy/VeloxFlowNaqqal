use crate::models::{DiskSpaceInfo, HistoryEntry, Preset, ScannedFile};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use crc32fast::Hasher as Crc32Fast;
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

#[cfg(target_os = "windows")]
use crate::win_api::*;
#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;

pub fn get_appdata_root() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("VeloxFlow")
    } else {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_else(|| PathBuf::from("."))
    }
}

pub fn get_default_logs_dir() -> PathBuf {
    get_appdata_root().join("Logs")
}

pub fn to_long_path(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let s = path.to_string_lossy().replace('/', "\\");
        if s.starts_with(r"\\?\") {
            return PathBuf::from(s);
        }
        if let Some(rest) = s.strip_prefix(r"\\") {
            return PathBuf::from(format!(r"\\?\UNC\{}", rest));
        }
        let bytes = s.as_bytes();
        if bytes.len() >= 2 && bytes[1] == b':' {
            return PathBuf::from(format!(r"\\?\{}", s));
        }
        PathBuf::from(s)
    }
    #[cfg(not(target_os = "windows"))]
    {
        path.to_path_buf()
    }
}

pub fn strip_long_prefix(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s
    }
}

pub fn expand_short_path(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let lp = to_long_path(path);
        let wide: Vec<u16> = lp
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let needed = GetLongPathNameW(wide.as_ptr(), std::ptr::null_mut(), 0);
            if needed > 0 {
                let mut buf = vec![0u16; needed as usize];
                let written = GetLongPathNameW(wide.as_ptr(), buf.as_mut_ptr(), needed);
                if written > 0 && written < needed {
                    let s = String::from_utf16_lossy(&buf[..written as usize]);
                    return PathBuf::from(strip_long_prefix(Path::new(&s)));
                }
            }
        }
        PathBuf::from(strip_long_prefix(path))
    }
    #[cfg(not(target_os = "windows"))]
    {
        path.to_path_buf()
    }
}

pub fn get_unique_path(path: &Path) -> PathBuf {
    if !to_long_path(path).exists() {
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
        if !to_long_path(&candidate).exists() {
            return candidate;
        }
        counter += 1;
    }
}

pub fn paths_equal(a: &Path, b: &Path) -> bool {
    let sa = a
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    let sb = b
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    sa == sb
}

pub fn calc_dir_stats(dir: &Path) -> (u64, u64) {
    let lp = to_long_path(dir);
    let mut total_size: u64 = 0;
    let mut file_count: u64 = 0;
    for entry in WalkDir::new(&lp).into_iter().filter_map(|e| e.ok()) {
        if entry.file_type().is_file() {
            file_count += 1;
            if let Ok(meta) = entry.metadata() {
                total_size = total_size.saturating_add(meta.len());
            }
        }
    }
    (total_size, file_count)
}

pub fn collect_removable_ancestors(item: &ScannedFile, set: &mut HashSet<PathBuf>) {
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

pub fn preserve_file_metadata(src: &Path, dst: &Path) {
    #[cfg(target_os = "windows")]
    unsafe {
        use std::ffi::c_void;
        let src_lp = to_long_path(src);
        let dst_lp = to_long_path(dst);
        let src_w: Vec<u16> = src_lp
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let dst_w: Vec<u16> = dst_lp
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let size = std::mem::size_of::<FileBasicInfo>() as u32;

        // 1. قراءة التواريخ والخصائص من المصدر بنداء واحد (بدل GetFileTime + GetFileAttributesW)
        let h_src = CreateFileW(
            src_w.as_ptr(),
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_ALL,
            0,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            0,
        );
        if h_src == INVALID_HANDLE_VALUE {
            return;
        }
        let mut info = FileBasicInfo::default();
        let got = GetFileInformationByHandleEx(
            h_src,
            FILE_BASIC_INFO_CLASS,
            &mut info as *mut FileBasicInfo as *mut c_void,
            size,
        );
        CloseHandle(h_src);
        if got == 0 {
            return;
        }

        // 2. كتابة التواريخ والخصائص على الوجهة بنداء واحد (بدل SetFileTime + SetFileAttributesW)
        info.change_time = 0; // 0 = لا تغيّر هذا الحقل
        info.file_attributes &= 0x27; // Read-Only / Hidden / System / Archive فقط
        let h_dst = CreateFileW(
            dst_w.as_ptr(),
            FILE_WRITE_ATTRIBUTES,
            FILE_SHARE_ALL,
            0,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            0,
        );
        if h_dst == INVALID_HANDLE_VALUE {
            return;
        }
        SetFileInformationByHandle(
            h_dst,
            FILE_BASIC_INFO_CLASS,
            &info as *const FileBasicInfo as *const c_void,
            size,
        );
        CloseHandle(h_dst);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (src, dst);
}

pub fn shell_open_target(target: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let op: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
        let file: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
        let res = unsafe {
            ShellExecuteW(
                0,
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1, // SW_SHOWNORMAL
            )
        };
        if res <= 32 {
            return Err(format!("تعذر فتح المسار أو الرابط (رمز الخطأ: {})", res));
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = target;
    Ok(())
}

pub fn atomic_replace_file(temp_path: &Path, dst_path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let src_lp = to_long_path(temp_path);
        let dst_lp = to_long_path(dst_path);
        let src_w: Vec<u16> = src_lp
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let dst_w: Vec<u16> = dst_lp
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        // لو الملف الهدف موجود ومحمّي بـ Read-Only نفك الحماية قبل الاستبدال الذرّي
        unsafe {
            let attrs = GetFileAttributesW(dst_w.as_ptr());
            if attrs != 0xFFFF_FFFF && (attrs & 0x01) != 0 {
                SetFileAttributesW(dst_w.as_ptr(), attrs & !0x01);
            }
            let ok = MoveFileExW(
                src_w.as_ptr(),
                dst_w.as_ptr(),
                MOVEFILE_REPLACE_EXISTING,
            );
            if ok != 0 {
                return Ok(());
            }
            let err = std::io::Error::last_os_error();
            Err(format!("تعذر إتمام الاستبدال الذرّي للملف: {}", err))
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::fs::rename(temp_path, dst_path).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn open_logs_folder(custom_folder: Option<String>) -> Result<(), String> {
    let dir = match custom_folder.filter(|f| !f.trim().is_empty()) {
        Some(f) => PathBuf::from(f),
        None => get_default_logs_dir(),
    };
    std::fs::create_dir_all(to_long_path(&dir)).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn open_html_report(
    folder: Option<String>,
    filename: String,
    content: String,
) -> Result<String, String> {
    let dir = match folder.filter(|f| !f.trim().is_empty()) {
        Some(f) => PathBuf::from(f),
        None => get_default_logs_dir(),
    };
    std::fs::create_dir_all(to_long_path(&dir)).map_err(|e| e.to_string())?;
    let full_path = dir.join(filename);
    std::fs::write(to_long_path(&full_path), content).map_err(|e| e.to_string())?;

    shell_open_target(&full_path.to_string_lossy())?;
    Ok(full_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn check_disk_space(path: String) -> Result<DiskSpaceInfo, String> {
    #[cfg(target_os = "windows")]
    {
        let mut target = PathBuf::from(&path);
        while !to_long_path(&target).exists() {
            if let Some(p) = target.parent() {
                target = p.to_path_buf();
            } else {
                break;
            }
        }
        let target_lp = to_long_path(&target);
        let wide: Vec<u16> = target_lp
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
pub fn save_velox_file(path: String, preset: Preset) -> Result<(), String> {
    let json = serde_json::to_string_pretty(&preset).map_err(|e| e.to_string())?;
    std::fs::write(to_long_path(Path::new(&path)), json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_velox_file(path: String) -> Result<Preset, String> {
    let content =
        std::fs::read_to_string(to_long_path(Path::new(&path))).map_err(|e| e.to_string())?;
    serde_json::from_str(&content).map_err(|e| format!("ملف غير صالح: {}", e))
}

#[tauri::command]
pub fn save_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(to_long_path(Path::new(&path)), content).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn auto_save_report(
    folder: Option<String>,
    filename: String,
    content: String,
) -> Result<String, String> {
    let dir = match folder.filter(|f| !f.trim().is_empty()) {
        Some(f) => PathBuf::from(f),
        None => get_default_logs_dir(),
    };
    std::fs::create_dir_all(to_long_path(&dir)).map_err(|e| e.to_string())?;
    let full_path = dir.join(filename);
    std::fs::write(to_long_path(&full_path), content).map_err(|e| e.to_string())?;
    Ok(full_path.to_string_lossy().to_string())
}


// =========================================================================
// البصمة الرقمية المُسرَّعة بالهاردوير (crc32fast SIMD + sha2 SHA-NI)
// =========================================================================
pub enum StreamHasher {
    None,
    Crc32(Crc32Fast),
    Sha256(Sha256),
}

impl StreamHasher {
    pub fn from_mode(mode: &str) -> Self {
        match mode {
            "crc32" => Self::Crc32(Crc32Fast::new()),
            "sha256" => Self::Sha256(Sha256::new()),
            _ => Self::None,
        }
    }

    pub fn is_enabled(&self) -> bool {
        !matches!(self, Self::None)
    }

    pub fn update(&mut self, data: &[u8]) {
        match self {
            Self::None => {}
            Self::Crc32(h) => h.update(data),
            Self::Sha256(h) => h.update(data),
        }
    }

    pub fn finalize_hex(self) -> Option<String> {
        match self {
            Self::None => None,
            Self::Crc32(h) => Some(format!("{:08x}", h.finalize())),
            Self::Sha256(h) => {
                let digest = h.finalize();
                let mut out = String::with_capacity(64);
                for b in digest {
                    out.push_str(&format!("{:02x}", b));
                }
                Some(out)
            }
        }
    }
}

// =========================================================================
// فلاتر الاستثناء والتضمين (Glob Matcher بدون مكتبات خارجية)
// =========================================================================
pub fn normalize_patterns(raw: Option<Vec<String>>) -> Vec<String> {
    raw.unwrap_or_default()
        .into_iter()
        .map(|p| p.trim().replace('/', "\\").to_lowercase())
        .filter(|p| !p.is_empty())
        .collect()
}

pub fn matches_glob(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

pub fn is_excluded(name: &str, rel_path: &str, excludes: &[String]) -> bool {
    if excludes.is_empty() {
        return false;
    }
    let name_l = name.to_lowercase();
    let rel_l = rel_path.replace('/', "\\").to_lowercase();
    for pat in excludes {
        if pat.contains('\\') {
            if matches_glob(pat, &rel_l) {
                return true;
            }
        } else if matches_glob(pat, &name_l) {
            return true;
        }
    }
    false
}

pub fn matches_include(name: &str, rel_path: &str, includes: &[String]) -> bool {
    if includes.is_empty() {
        return true;
    }
    let name_l = name.to_lowercase();
    let rel_l = rel_path.replace('/', "\\").to_lowercase();
    for pat in includes {
        if pat.contains('\\') {
            if matches_glob(pat, &rel_l) {
                return true;
            }
        } else if matches_glob(pat, &name_l) {
            return true;
        }
    }
    false
}

// =========================================================================
// سجل النقلات السابقة (Transfer History JSON)
// =========================================================================
const MAX_HISTORY_ENTRIES: usize = 100;

fn get_history_file_path() -> PathBuf {
    get_default_logs_dir().join("history.json")
}

fn read_history_vec() -> Vec<HistoryEntry> {
    let p = get_history_file_path();
    if let Ok(content) = std::fs::read_to_string(to_long_path(&p)) {
        serde_json::from_str(&content).unwrap_or_default()
    } else {
        Vec::new()
    }
}

fn write_history_vec(entries: &[HistoryEntry]) -> Result<(), String> {
    let dir = get_default_logs_dir();
    std::fs::create_dir_all(to_long_path(&dir)).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(entries).map_err(|e| e.to_string())?;
    std::fs::write(to_long_path(&get_history_file_path()), json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_transfer_history() -> Vec<HistoryEntry> {
    read_history_vec()
}

#[tauri::command]
pub fn append_history_entry(entry: HistoryEntry) -> Result<(), String> {
    let mut entries = read_history_vec();
    entries.retain(|e| e.id != entry.id);
    entries.insert(0, entry);
    if entries.len() > MAX_HISTORY_ENTRIES {
        entries.truncate(MAX_HISTORY_ENTRIES);
    }
    write_history_vec(&entries)
}

#[tauri::command]
pub fn update_history_report_path(id: String, report_path: String) -> Result<(), String> {
    let mut entries = read_history_vec();
    if let Some(e) = entries.iter_mut().find(|x| x.id == id) {
        e.report_path = Some(report_path);
        write_history_vec(&entries)?;
    }
    Ok(())
}

#[tauri::command]
pub fn delete_history_entry(id: String) -> Result<(), String> {
    let mut entries = read_history_vec();
    entries.retain(|e| e.id != id);
    write_history_vec(&entries)
}

#[tauri::command]
pub fn clear_transfer_history() -> Result<(), String> {
    write_history_vec(&[])
}

#[tauri::command]
pub fn open_saved_report(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.extension().map(|e| e.eq_ignore_ascii_case("html")).unwrap_or(false) {
        return Err("ملف التقرير غير صالح".into());
    }
    if !to_long_path(&p).exists() {
        return Err("ملف التقرير غير موجود أو تم نقله".into());
    }
    shell_open_target(&path)?;
    Ok(())
}

#[tauri::command]
pub async fn scan_paths(
    paths: Vec<String>,
    exclude_patterns: Option<Vec<String>>,
    include_patterns: Option<Vec<String>>,
) -> Result<Vec<ScannedFile>, String> {
    tokio::task::spawn_blocking(move || {
        let excludes = normalize_patterns(exclude_patterns);
        let includes = normalize_patterns(include_patterns);
        let mut results = Vec::new();
        let now_ns = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let mut counter: u64 = 0;

        for raw in paths {
            let src_path = expand_short_path(Path::new(&raw));
            let src_lp = to_long_path(&src_path);
            if src_lp.is_file() {
                if let Ok(meta) = std::fs::metadata(&src_lp) {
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

                    if !is_excluded(&name, &name, &excludes) && matches_include(&name, &name, &includes) {
                        results.push(ScannedFile {
                            id: format!("f_{}_{}", now_ns, counter),
                            name: name.clone(),
                            src_path: strip_long_prefix(&src_path),
                            rel_path: name,
                            size: meta.len(),
                            modified_ms,
                            is_dir: false,
                            custom_dest: None,
                        });
                    }
                }
            } else if src_lp.is_dir() {
                let root_name = src_path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "folder".into());

                let ex_ref = &excludes;
                let root_lp_clone = src_lp.clone();
                let walker = WalkDir::new(&src_lp)
                    .into_iter()
                    .filter_entry(|e| {
                        if ex_ref.is_empty() || e.path() == root_lp_clone.as_path() {
                            return true;
                        }
                        if e.file_type().is_dir() {
                            let d_name = e.file_name().to_string_lossy();
                            let d_rel = e
                                .path()
                                .strip_prefix(&root_lp_clone)
                                .map(|p| p.to_string_lossy().replace('\\', "/"))
                                .unwrap_or_default();
                            return !is_excluded(&d_name, &d_rel, ex_ref);
                        }
                        true
                    });
                for entry in walker.filter_map(|e| e.ok()) {
                    let ft = entry.file_type();
                    if ft.is_file() {
                        if let Ok(meta) = entry.metadata() {
                            counter += 1;
                            let raw_clean = strip_long_prefix(entry.path());
                            let entry_clean = if raw_clean.contains('~') {
                                expand_short_path(entry.path())
                            } else {
                                PathBuf::from(&raw_clean)
                            };
                            let rel = entry_clean
                                .strip_prefix(&src_path)
                                .or_else(|_| entry.path().strip_prefix(&src_lp))
                                .unwrap_or(Path::new(""));
                            let rel_full = Path::new(&root_name).join(rel);
                            let name = entry_clean
                                .file_name()
                                .map(|n| n.to_string_lossy().to_string())
                                .unwrap_or_else(|| entry.file_name().to_string_lossy().to_string());
                            let modified_ms = meta
                                .modified()
                                .ok()
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);

                            let rel_str = rel_full.to_string_lossy().replace('\\', "/");
                            if !is_excluded(&name, &rel_str, &excludes)
                                && matches_include(&name, &rel_str, &includes)
                            {
                                results.push(ScannedFile {
                                    id: format!("f_{}_{}", now_ns, counter),
                                    name,
                                    src_path: entry_clean.to_string_lossy().to_string(),
                                    rel_path: rel_str,
                                    size: meta.len(),
                                    modified_ms,
                                    is_dir: false,
                                    custom_dest: None,
                                });
                            }
                        }
                    } else if ft.is_dir() {
                        let is_empty_leaf = std::fs::read_dir(entry.path())
                            .map(|mut d| d.next().is_none())
                            .unwrap_or(false);
                        if is_empty_leaf {
                            counter += 1;
                            let raw_clean = strip_long_prefix(entry.path());
                            let entry_clean = if raw_clean.contains('~') {
                                expand_short_path(entry.path())
                            } else {
                                PathBuf::from(&raw_clean)
                            };
                            let rel = entry_clean
                                .strip_prefix(&src_path)
                                .or_else(|_| entry.path().strip_prefix(&src_lp))
                                .unwrap_or(Path::new(""));
                            let rel_full = if rel.as_os_str().is_empty() {
                                PathBuf::from(&root_name)
                            } else {
                                Path::new(&root_name).join(rel)
                            };
                            let name = entry_clean
                                .file_name()
                                .map(|n| n.to_string_lossy().to_string())
                                .unwrap_or_else(|| entry.file_name().to_string_lossy().to_string());
                            let modified_ms = entry
                                .metadata()
                                .ok()
                                .and_then(|m| m.modified().ok())
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);

                            let rel_str = rel_full.to_string_lossy().replace('\\', "/");
                            if includes.is_empty() && !is_excluded(&name, &rel_str, &excludes) {
                                results.push(ScannedFile {
                                    id: format!("d_{}_{}", now_ns, counter),
                                    name,
                                    src_path: entry_clean.to_string_lossy().to_string(),
                                    rel_path: rel_str,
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
        }
        results
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "velox_test_{}_{}_{}",
            label,
            std::process::id(),
            crate::models::now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_strip_long_prefix_variants() {
        assert_eq!(
            strip_long_prefix(Path::new(r"\\?\D:\Pro\Velox\test.txt")),
            r"D:\Pro\Velox\test.txt"
        );
        assert_eq!(
            strip_long_prefix(Path::new(r"\\?\UNC\server\share\doc.pdf")),
            r"\\server\share\doc.pdf"
        );
        assert_eq!(
            strip_long_prefix(Path::new(r"D:\Normal\file.txt")),
            r"D:\Normal\file.txt"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_to_long_path_windows_prefixes() {
        assert_eq!(
            to_long_path(Path::new(r"D:\Pro/Velox\test.txt")),
            PathBuf::from(r"\\?\D:\Pro\Velox\test.txt")
        );
        assert_eq!(
            to_long_path(Path::new(r"\\?\D:\Already\Prefixed.txt")),
            PathBuf::from(r"\\?\D:\Already\Prefixed.txt")
        );
        assert_eq!(
            to_long_path(Path::new(r"\\nas\media\video.mp4")),
            PathBuf::from(r"\\?\UNC\nas\media\video.mp4")
        );
    }

    #[test]
    fn test_paths_equal_normalization() {
        assert!(paths_equal(
            Path::new(r"D:\Pro\Velox\"),
            Path::new("d:/pro/velox")
        ));
        assert!(!paths_equal(
            Path::new(r"D:\Pro\Velox"),
            Path::new(r"D:\Pro\Other")
        ));
    }

    #[test]
    fn test_get_unique_path_increments() {
        let dir = make_temp_dir("unique");
        let base = dir.join("report.txt");
        assert_eq!(get_unique_path(&base), base);

        std::fs::write(&base, b"1").unwrap();
        let first = get_unique_path(&base);
        assert_eq!(first, dir.join("report (1).txt"));

        std::fs::write(&first, b"2").unwrap();
        let second = get_unique_path(&base);
        assert_eq!(second, dir.join("report (2).txt"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_calc_dir_stats_recursive() {
        let dir = make_temp_dir("stats");
        let sub = dir.join("nested");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(dir.join("a.bin"), vec![0u8; 120]).unwrap();
        std::fs::write(sub.join("b.bin"), vec![1u8; 380]).unwrap();

        let (total_size, file_count) = calc_dir_stats(&dir);
        assert_eq!(file_count, 2);
        assert_eq!(total_size, 500);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_collect_removable_ancestors_nested() {
        let item = ScannedFile {
            id: "1".into(),
            name: "doc.txt".into(),
            src_path: r"D:\Src\Root\Sub\doc.txt".into(),
            rel_path: "Root/Sub/doc.txt".into(),
            size: 10,
            modified_ms: 0,
            is_dir: false,
            custom_dest: None,
        };
        let mut set = HashSet::new();
        collect_removable_ancestors(&item, &mut set);
        assert_eq!(set.len(), 2);
    }

    #[test]
    fn test_crc32_known_vector() {
        let mut h = StreamHasher::from_mode("crc32");
        h.update(b"123456789");
        assert_eq!(h.finalize_hex().as_deref(), Some("cbf43926"));
    }

    #[test]
    fn test_sha256_known_vectors() {
        let h_empty = StreamHasher::from_mode("sha256");
        assert_eq!(
            h_empty.finalize_hex().as_deref(),
            Some("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        );
        let mut h_abc = StreamHasher::from_mode("sha256");
        h_abc.update(b"abc");
        assert_eq!(
            h_abc.finalize_hex().as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
        let mut h_multi = StreamHasher::from_mode("sha256");
        h_multi.update(b"abcdbcdecdefdefgefghfghighij");
        h_multi.update(b"hijkijkljklmklmnlmnomnopnopq");
        assert_eq!(
            h_multi.finalize_hex().as_deref(),
            Some("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
        );
    }

    #[test]
    fn test_glob_filters_exclude_include() {
        let excludes = normalize_patterns(Some(vec![
            "node_modules".into(),
            "*.tmp".into(),
           r"cache\*".into(),
        ]));
        assert!(is_excluded("node_modules", "proj/node_modules", &excludes));
        assert!(is_excluded("dump.TMP", "proj/dump.TMP", &excludes));
        assert!(is_excluded("a.bin", "cache/a.bin", &excludes));
        assert!(!is_excluded("main.rs", "src/main.rs", &excludes));

        let includes = normalize_patterns(Some(vec!["*.mp4".into(), "report_?.pdf".into()]));
        assert!(matches_include("video.MP4", "media/video.MP4", &includes));
        assert!(matches_include("report_1.pdf", "docs/report_1.pdf", &includes));
        assert!(!matches_include("report_12.pdf", "docs/report_12.pdf", &includes));
        assert!(!matches_include("notes.txt", "docs/notes.txt", &includes));
    }
}
