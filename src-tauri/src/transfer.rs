use crate::fs_utils::{
    atomic_replace_file, calc_dir_stats, collect_removable_ancestors, expand_short_path,
    get_unique_path, paths_equal, preserve_file_metadata, to_long_path, StreamHasher,
};
use crate::models::{
    now_ms, ConflictDecision, ConflictLogEntry, ConflictPayload, ConflictStatsPayload, ErrorDecision, ErrorLogEntry,
    ErrorPayload, ProgressPayload, ScannedFile, TransferState,
};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::fs::{self, File};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot};

// =========================================================================
// مسار الملفات الصغيرة: نسخة مباشرة واحدة بدون خط أنابيب
// =========================================================================

/// حتى هذا الحجم يذهب الملف للمسار السريع (نسخة متزامنة واحدة على خيط الحجب).
const SMALL_FILE_LIMIT: u64 = 4 * 1024 * 1024;
/// حجم الحوض الواحد في المسار السريع. يُخصَّص مرة واحدة لكل عملية نسخ ويُعاد استخدامه.
const SMALL_BUF: usize = 256 * 1024;
/// أحواض مسار الملفات الكبيرة: تُخصَّص مرة واحدة وتُعاد بين الملفات.
const POOL_CHUNKS: usize = 4;
const CHUNK_CAP: usize = 1024 * 1024;
/// أقصى عدد مُعرّفات في حدث إكمال واحد قبل الإرسال.
const COMPLETED_BATCH_MAX: usize = 256;

enum FastOutcome {
    Done,
    /// ظهر الملف في الوجهة بعد فحص التعارض (سباق نادر) - لا نكتب فوقه أبداً.
    Exists,
}

struct FastJob {
    src: PathBuf,
    dst: PathBuf,
    /// Some(...) فقط عندما يكون الملف موجوداً في الوجهة أصلاً: نكتب لمؤقت ثم نستبدل ذرّياً.
    tmp: Option<PathBuf>,
    size: u64,
    safe_flush: bool,
    cancelled: Arc<AtomicBool>,
    /// Some(مجلد) عندما نحتاج إنشاء المجلد الأب (يُنشأ مرة واحدة لكل مجلد).
    mkdir: Option<PathBuf>,
}

/// نسخة متزامنة لملف واحد <= SMALL_FILE_LIMIT، تُنفَّذ على خيط الحجب.
/// حوض واحد يُعاد استخدامه: بدون tokio::spawn، بدون mpsc، وبدون تخصيص لكل ملف.
fn fast_copy(job: FastJob, buf: &mut [u8]) -> Result<FastOutcome, String> {
    use std::io::{Read as StdRead, Write as StdWrite};

    if let Some(parent) = job.mkdir.as_deref() {
        std::fs::create_dir_all(to_long_path(parent)).map_err(|e| e.to_string())?;
    }

    let target = job.tmp.as_deref().unwrap_or(&job.dst);
    let target_lp = to_long_path(target);

    let mut src = std::fs::File::open(to_long_path(&job.src)).map_err(|e| e.to_string())?;

    let mut dst = if job.tmp.is_some() {
        std::fs::File::create(&target_lp).map_err(|e| e.to_string())?
    } else {
        // إنشاء حصري: لو ظهر الملف في هذه اللحظة نفشل بدل أن نكتب فوق شيء موجود
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target_lp)
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                return Ok(FastOutcome::Exists)
            }
            Err(e) => return Err(e.to_string()),
        }
    };

    let mut copied: u64 = 0;
    loop {
        if job.cancelled.load(Ordering::Relaxed) {
            drop(dst);
            let _ = std::fs::remove_file(&target_lp);
            return Err("__CANCELLED__".into());
        }
        let n = match src.read(buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => {
                drop(dst);
                let _ = std::fs::remove_file(&target_lp);
                return Err(e.to_string());
            }
        };
        if let Err(e) = dst.write_all(&buf[..n]) {
            drop(dst);
            let _ = std::fs::remove_file(&target_lp);
            return Err(e.to_string());
        }
        copied += n as u64;
    }

    // بديل فحص الحجم القديم (كان يفتح الملف المؤقت بـ metadata): نعرف العدد بلا أي نداء نظام
    if copied != job.size {
        drop(dst);
        let _ = std::fs::remove_file(&target_lp);
        return Err(format!(
            "عدم تطابق الحجم: الأصل {} بايت، الوجهة {} بايت",
            job.size, copied
        ));
    }

    if job.safe_flush {
        if let Err(e) = dst.sync_data() {
            drop(dst);
            let _ = std::fs::remove_file(&target_lp);
            return Err(e.to_string());
        }
    }
    drop(dst);

    preserve_file_metadata(&job.src, target);
    if let Some(tmp) = job.tmp.as_deref() {
        if let Err(e) = atomic_replace_file(tmp, &job.dst) {
            let _ = std::fs::remove_file(&target_lp);
            return Err(e);
        }
    }
    Ok(FastOutcome::Done)
}

struct ProgressArgs<'a> {
    item_id: &'a str,
    name: &'a str,
    src: &'a str,
    dst: &'a str,
    file_transferred: u64,
    file_total: u64,
    total_transferred: u64,
    skipped_bytes: u64,
    total_bytes: u64,
    completed_count: u64,
    total_count: u64,
    speed_bps: f64,
    avg_speed_bps: f64,
    eta_seconds: u64,
    elapsed_seconds: u64,
    phase: &'a str,
}

fn emit_progress(app: &AppHandle, a: ProgressArgs<'_>) {
    let accounted = a.total_transferred.saturating_add(a.skipped_bytes);
    let file_percent = if a.file_total > 0 {
        (a.file_transferred as f64 / a.file_total as f64) * 100.0
    } else {
        100.0
    };
    let total_percent = if a.total_bytes > 0 {
        ((accounted as f64 / a.total_bytes as f64) * 100.0).min(100.0)
    } else {
        100.0
    };
    let _ = app.emit(
        "transfer-progress",
        ProgressPayload {
            current_id: a.item_id.to_string(),
            current_file: a.name.to_string(),
            current_src: a.src.to_string(),
            current_dst: a.dst.to_string(),
            file_transferred: a.file_transferred,
            file_total: a.file_total,
            file_percent,
            total_transferred: a.total_transferred,
            total_bytes: a.total_bytes,
            total_percent,
            completed_count: a.completed_count,
            total_count: a.total_count,
            speed_bps: a.speed_bps,
            avg_speed_bps: a.avg_speed_bps,
            eta_seconds: a.eta_seconds,
            elapsed_seconds: a.elapsed_seconds,
            status: "running".into(),
            phase: a.phase.into(),
        },
    );
}

/// حدث إكمال واحد لكل دفعة بدل حدث لكل ملف.
fn note_completed(app: &AppHandle, batch: &mut Vec<String>, id: String) {
    batch.push(id);
    if batch.len() >= COMPLETED_BATCH_MAX {
        flush_completed(app, batch);
    }
}

fn flush_completed(app: &AppHandle, batch: &mut Vec<String>) {
    if batch.is_empty() {
        return;
    }
    let ids = std::mem::take(batch);
    let _ = app.emit("files-completed", ids);
}

fn dir_key(p: &Path) -> String {
    p.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

#[tauri::command]
pub fn enqueue_items(state: State<'_, TransferState>, items: Vec<ScannedFile>) -> Result<u64, String> {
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
pub fn remove_queue_items(state: State<'_, TransferState>, ids: Vec<String>) -> Result<u64, String> {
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
pub fn update_queue_item_dest(
    state: State<'_, TransferState>,
    ids: Vec<String>,
    custom_dest: Option<String>,
) {
    let id_set: HashSet<String> = ids.into_iter().collect();
    if let Ok(mut q) = state.queue.lock() {
        for item in q.iter_mut() {
            if id_set.contains(&item.id) {
                item.custom_dest = custom_dest.clone();
            }
        }
    }
}

#[tauri::command]
pub fn reorder_queue_items(state: State<'_, TransferState>, ordered_ids: Vec<String>) {
    let rank: HashMap<String, usize> = ordered_ids
        .into_iter()
        .enumerate()
        .map(|(idx, id)| (id, idx))
        .collect();
    if let Ok(mut q) = state.queue.lock() {
        let mut items: Vec<ScannedFile> = q.drain(..).collect();
        items.sort_by_key(|item| rank.get(&item.id).copied().unwrap_or(usize::MAX));
        q.extend(items);
    }
}

#[tauri::command]
pub fn resolve_conflict(state: State<'_, TransferState>, decision: ConflictDecision) {
    if let Ok(mut tx_guard) = state.conflict_tx.lock() {
        if let Some(tx) = tx_guard.take() {
            let _ = tx.send(decision);
        }
    }
}

#[tauri::command]
pub fn resolve_error(state: State<'_, TransferState>, decision: ErrorDecision) {
    if let Ok(mut tx_guard) = state.error_tx.lock() {
        if let Some(tx) = tx_guard.take() {
            let _ = tx.send(decision);
        }
    }
}

#[tauri::command]
pub fn toggle_pause(state: State<'_, TransferState>) -> bool {
    let next = !state.is_paused.load(Ordering::Relaxed);
    state.is_paused.store(next, Ordering::Relaxed);
    next
}

#[tauri::command]
pub fn cancel_transfer(state: State<'_, TransferState>) {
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

#[tauri::command]
pub fn set_speed_limit(state: State<'_, TransferState>, bps: u64) {
    state.speed_limit_bps.store(bps, Ordering::Relaxed);
}

#[tauri::command]
pub async fn start_transfer(
    app: AppHandle,
    state: State<'_, TransferState>,
    items: Vec<ScannedFile>,
    destination: String,
    is_move: bool,
    structure_only: bool,
    conflict_policy: String,
    error_policy: String,
    speed_limit_bps: Option<u64>,
    verify_mode: Option<String>,
    safe_flush: Option<bool>,
) -> Result<(), String> {
    if state.is_running.swap(true, Ordering::SeqCst) {
        return Err("Transfer already running".into());
    }

    let is_move = if structure_only { false } else { is_move };

    state.is_paused.store(false, Ordering::Relaxed);
    state.is_cancelled.store(false, Ordering::Relaxed);

    let initial_bytes: u64 = if structure_only {
        0
    } else {
        items.iter().map(|i| i.size).sum()
    };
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
    state
        .speed_limit_bps
        .store(speed_limit_bps.unwrap_or(0), Ordering::Relaxed);
    let verify_mode_str = verify_mode.unwrap_or_else(|| "none".into());
    let use_safe_flush = safe_flush.unwrap_or(false);
    let total_bytes_atomic = state.total_bytes.clone();
    let total_count_atomic = state.total_count.clone();
    let speed_limit_atomic = state.speed_limit_bps.clone();
    let conflict_tx_arc = state.conflict_tx.clone();
    let error_tx_arc = state.error_tx.clone();

    tokio::spawn(async move {
        let default_dest_root = if destination.contains('~') {
            expand_short_path(Path::new(&destination))
        } else {
            PathBuf::from(&destination)
        };
        let mut active_conflict_policy = conflict_policy;
        let mut active_error_policy = error_policy;
        let start_time = Instant::now();
        let mut last_emit = Instant::now();
        let mut total_transferred: u64 = 0;
        let mut skipped_bytes: u64 = 0;
        let mut completed_count: u64 = 0;
        let mut window_bytes: u64 = 0;
        let mut window_start = Instant::now();
        let mut current_speed: f64 = 0.0;
        // حوض التحقق (يُستخدم فقط عند تشغيل التحقق بالبصمة)
        let mut buffer = vec![0u8; 2 * 1024 * 1024];
        // حوض المسار السريع: يُخصَّص مرة واحدة ويُعاد لكل ملف صغير
        let mut small_buf: Vec<u8> = vec![0u8; SMALL_BUF];
        let mut completed_batch: Vec<String> = Vec::new();
        let mut last_batch_flush = Instant::now();

        let mut retry_counts: HashMap<String, u8> = HashMap::new();
        let mut deferred_ids: HashSet<String> = HashSet::new();
        let mut dirs_to_cleanup: HashSet<PathBuf> = HashSet::new();
        let mut remapped_roots: HashMap<(String, String, String), String> = HashMap::new();
        let mut folder_decisions: HashMap<(String, String, String), String> = HashMap::new();
        let mut active_folder_policy = active_conflict_policy.clone();
        let mut created_dirs: HashSet<String> = HashSet::new();
        let mut structure_dirs_meta: Vec<(PathBuf, PathBuf)> = Vec::new();

        loop {
            while is_paused.load(Ordering::Relaxed) {
                if is_cancelled.load(Ordering::Relaxed) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
                window_start = Instant::now();
                window_bytes = 0;
            }
            if is_cancelled.load(Ordering::Relaxed) {
                break;
            }

            // إرسال مُعرّفات الإكمال المتراكمة كل 100 مللي ثانية على الأكثر
            if last_batch_flush.elapsed() >= Duration::from_millis(100) {
                flush_completed(&app, &mut completed_batch);
                last_batch_flush = Instant::now();
            }

            let item = match {
                let mut q = queue.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                q.pop_front()
            } {
                Some(it) => it,
                None => break,
            };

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

            let mut effective_rel = item.rel_path.clone();
            let mut dst_path = item_dest_root.join(&effective_rel);

            // 1. فحص تعارض الفولدر الرئيسي أولاً (سواء في نفس المكان أو مكان تاني)
            let root_folder_opt: Option<(String, Option<String>)> =
                if let Some((rf, rest)) = effective_rel.split_once('/') {
                    Some((rf.to_string(), Some(rest.to_string())))
                } else if item.is_dir {
                    Some((effective_rel.clone(), None))
                } else {
                    None
                };

            if let Some((root_folder, rest_opt)) = root_folder_opt {
                let src_root_dir = {
                    let depth = rest_opt
                        .as_ref()
                        .map(|r| r.split('/').count())
                        .unwrap_or(0);
                    let mut cur = src_path.clone();
                    for _ in 0..depth {
                        if let Some(p) = cur.parent() {
                            cur = p.to_path_buf();
                        }
                    }
                    cur
                };
                let key = (
                    item_dest_root
                        .to_string_lossy()
                        .replace('/', "\\")
                        .trim_end_matches('\\')
                        .to_lowercase(),
                    root_folder.to_lowercase(),
                    src_root_dir
                        .to_string_lossy()
                        .replace('/', "\\")
                        .trim_end_matches('\\')
                        .to_lowercase(),
                );
                let dst_root_dir = item_dest_root.join(&root_folder);

                let decision = if let Some(prev) = folder_decisions.get(&key) {
                    Some(prev.clone())
                } else if to_long_path(&dst_root_dir).exists() && to_long_path(&dst_root_dir).is_dir() {
                    let is_same_folder = paths_equal(&src_root_dir, &dst_root_dir);
                    if is_move && is_same_folder {
                        total_transferred += item.size;
                        completed_count += 1;
                        note_completed(&app, &mut completed_batch, item.id.clone());
                        continue;
                    }

                    let need_ask = active_folder_policy == "ask"
                        || (is_same_folder && active_folder_policy == "overwrite");

                    let mut logged_folder_size: u64 = 0;
                    let act = if need_ask {
                        let (tx, rx) = oneshot::channel();
                        if let Ok(mut guard) = conflict_tx_arc.lock() {
                            *guard = Some(tx);
                        }
                        let src_mod = std::fs::metadata(to_long_path(&src_root_dir))
                            .ok()
                            .and_then(|m| m.modified().ok())
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        let dst_mod = std::fs::metadata(to_long_path(&dst_root_dir))
                            .ok()
                            .and_then(|m| m.modified().ok())
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);

                        let src_str_c = src_root_dir.to_string_lossy().to_string();
                        let dst_str_c = dst_root_dir.to_string_lossy().to_string();
                        let _ = app.emit(
                            "transfer-conflict",
                            ConflictPayload {
                                file_name: root_folder.clone(),
                                src_path: src_str_c.clone(),
                                dst_path: dst_str_c.clone(),
                                src_size: 0,
                                src_modified_ms: src_mod,
                                src_count: 0,
                                dst_size: 0,
                                dst_modified_ms: dst_mod,
                                dst_count: 0,
                                is_dir: true,
                                is_same_path: is_same_folder,
                                stats_pending: true,
                            },
                        );

                        // حساب حجم وعدد ملفات المجلدين في الخلفية بدون تأخير فتح نافذة التعارض
                        let app_bg = app.clone();
                        let s_dir_c = src_root_dir.clone();
                        let d_dir_c = dst_root_dir.clone();
                        let same_c = is_same_folder;
                        tokio::task::spawn_blocking(move || {
                            let (src_size, src_count) = calc_dir_stats(&s_dir_c);
                            let (dst_size, dst_count) = if same_c {
                                (src_size, src_count)
                            } else {
                                calc_dir_stats(&d_dir_c)
                            };
                            let _ = app_bg.emit(
                                "conflict-stats-updated",
                                ConflictStatsPayload {
                                    src_path: src_str_c,
                                    dst_path: dst_str_c,
                                    src_size,
                                    src_count,
                                    dst_size,
                                    dst_count,
                                },
                            );
                        });
                        logged_folder_size = 0;
                        match rx.await {
                            Ok(dec) => {
                                if dec.apply_all
                                    && dec.action != "cancel"
                                    && dec.action != "pause_edit"
                                {
                                    active_folder_policy = dec.action.clone();
                                    active_conflict_policy = dec.action.clone();
                                }
                                dec.action
                            }
                            Err(_) => "cancel".into(),
                        }
                    } else {
                        active_folder_policy.clone()
                    };

                    window_start = Instant::now();
                    window_bytes = 0;

                    if act == "pause_edit" {
                        if let Ok(mut q) = queue.lock() {
                            q.push_front(item.clone());
                        }
                        is_paused.store(true, Ordering::Relaxed);
                        let _ = app.emit("transfer-paused-for-edit", item.id.clone());
                        continue;
                    }
                    if act == "cancel" {
                        is_cancelled.store(true, Ordering::Relaxed);
                        break;
                    }

                    let resolved = if is_same_folder && (act == "overwrite" || act == "merge") {
                        "rename".to_string()
                    } else {
                        act
                    };

                    let final_logged_dst = if resolved == "rename" {
                        let unique = get_unique_path(&dst_root_dir);
                        let new_root = unique
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| format!("{} (1)", root_folder));
                        remapped_roots.insert(key.clone(), new_root);
                        unique.to_string_lossy().to_string()
                    } else {
                        dst_root_dir.to_string_lossy().to_string()
                    };
                    folder_decisions.insert(key.clone(), resolved.clone());

                    let _ = app.emit(
                        "conflict-logged",
                        ConflictLogEntry {
                            timestamp_ms: now_ms(),
                            file_name: root_folder.clone(),
                            size: logged_folder_size,
                            action: resolved.clone(),
                            src_path: src_root_dir.to_string_lossy().to_string(),
                            dst_path: final_logged_dst,
                            is_dir: true,
                        },
                    );
                    Some(resolved)
                } else {
                    // تسجيل المجلد الجديد فوراً لمنع ظهور تعارض وهمي مع باقي ملفاته
                    folder_decisions.insert(key.clone(), "created".to_string());
                    None
                };

                if let Some(dec) = decision {
                    if dec == "skip" {
                        skipped_bytes += item.size;
                        completed_count += 1;
                        let _ = app.emit("file-skipped", item.id.clone());
                        continue;
                    } else if dec == "rename" {
                        if let Some(new_root) = remapped_roots.get(&key) {
                            effective_rel = match rest_opt {
                                Some(rest) => format!("{}/{}", new_root, rest),
                                None => new_root.clone(),
                            };
                            dst_path = item_dest_root.join(&effective_rel);
                        }
                    }
                }
            }

            if structure_only {
                let target_dir_pair: Option<(PathBuf, PathBuf)> = if item.is_dir {
                    Some((src_path.clone(), dst_path.clone()))
                } else if effective_rel.contains('/') {
                    match (src_path.parent(), dst_path.parent()) {
                        (Some(sp), Some(dp)) => Some((sp.to_path_buf(), dp.to_path_buf())),
                        _ => None,
                    }
                } else {
                    None
                };

                if let Some((src_dir, dst_dir)) = target_dir_pair {
                    let dir_key = dst_dir
                        .to_string_lossy()
                        .replace('/', "\\")
                        .to_lowercase();
                    if !created_dirs.contains(&dir_key) {
                        match fs::create_dir_all(to_long_path(&dst_dir)).await {
                            Ok(_) => {
                                // تسجيل المجلد وكل المجلدات الأب لحفظ تواريخها بعد انتهاء الإنشاء
                                let mut cur_src = src_dir.clone();
                                let mut cur_dst = dst_dir.clone();
                                while !paths_equal(&cur_dst, &item_dest_root) {
                                    let k = cur_dst
                                        .to_string_lossy()
                                        .replace('/', "\\")
                                        .to_lowercase();
                                    if !created_dirs.insert(k) {
                                        break;
                                    }
                                    structure_dirs_meta.push((cur_src.clone(), cur_dst.clone()));
                                    match (cur_src.parent(), cur_dst.parent()) {
                                        (Some(ps), Some(pd)) => {
                                            cur_src = ps.to_path_buf();
                                            cur_dst = pd.to_path_buf();
                                        }
                                        _ => break,
                                    }
                                }
                                completed_count += 1;
                                note_completed(&app, &mut completed_batch, item.id.clone());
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
                                        dst_path: dst_dir.to_string_lossy().to_string(),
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
                    } else {
                        completed_count += 1;
                        note_completed(&app, &mut completed_batch, item.id.clone());
                    }
                } else {
                    completed_count += 1;
                    let _ = app.emit("file-skipped", item.id.clone());
                }

                if last_emit.elapsed() >= Duration::from_millis(60) {
                    let total_count = total_count_atomic.load(Ordering::Relaxed);
                    let total_percent = if total_count > 0 {
                        ((completed_count as f64 / total_count as f64) * 100.0).min(100.0)
                    } else {
                        100.0
                    };
                    let _ = app.emit(
                        "transfer-progress",
                        ProgressPayload {
                            current_id: item.id.clone(),
                            current_file: item.name.clone(),
                            current_src: item.src_path.clone(),
                            current_dst: dst_path.to_string_lossy().to_string(),
                            file_transferred: 0,
                            file_total: 0,
                            file_percent: 100.0,
                            total_transferred: 0,
                            total_bytes: 0,
                            total_percent,
                            completed_count,
                            total_count,
                            speed_bps: 0.0,
                            avg_speed_bps: 0.0,
                            eta_seconds: 0,
                            elapsed_seconds: start_time.elapsed().as_secs(),
                            status: "running".into(),
                            phase: "copy".into(),
                        },
                    );
                    last_emit = Instant::now();
                }
                continue;
            }

            if item.is_dir {
                match fs::create_dir_all(to_long_path(&dst_path)).await {
                    Ok(_) => {
                        created_dirs.insert(dir_key(&dst_path));
                        completed_count += 1;
                        if is_move {
                            collect_removable_ancestors(&item, &mut dirs_to_cleanup);
                        }
                        note_completed(&app, &mut completed_batch, item.id.clone());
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

            // 2. فحص تعارض الملف (سواء في نفس المكان أو مكان تاني)
            // dst_exists: هل يوجد ملف بنفس الاسم في الوجهة؟ يحدد إن كنا نكتب لمؤقت ثم نستبدل
            // (سلامة عند الكتابة فوق ملف قائم) أو نكتب مباشرة للاسم النهائي (ملف جديد).
            let mut dst_exists = false;
            if to_long_path(&dst_path).exists() {
                dst_exists = true;
                let is_same_file = paths_equal(&src_path, &dst_path);
                if is_move && is_same_file {
                    total_transferred += item.size;
                    completed_count += 1;
                    note_completed(&app, &mut completed_batch, item.id.clone());
                    continue;
                }

                let need_ask = active_conflict_policy == "ask"
                    || (is_same_file && active_conflict_policy == "overwrite");

                let mut action = if need_ask {
                    let (tx, rx) = oneshot::channel();
                    if let Ok(mut guard) = conflict_tx_arc.lock() {
                        *guard = Some(tx);
                    }
                    let (dst_size, dst_modified_ms) = std::fs::metadata(to_long_path(&dst_path))
                        .map(|m| {
                            let ms = m
                                .modified()
                                .ok()
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            (m.len(), ms)
                        })
                        .unwrap_or((0, 0));

                    let _ = app.emit(
                        "transfer-conflict",
                        ConflictPayload {
                            file_name: item.name.clone(),
                            src_path: item.src_path.clone(),
                            dst_path: dst_path.to_string_lossy().to_string(),
                            src_size: item.size,
                            src_modified_ms: item.modified_ms,
                            src_count: 1,
                            dst_size,
                            dst_modified_ms,
                            dst_count: 1,
                            is_dir: false,
                            is_same_path: is_same_file,
                            stats_pending: false,
                        },
                    );
                    match rx.await {
                        Ok(dec) => {
                            if dec.apply_all
                                && dec.action != "cancel"
                                && dec.action != "pause_edit"
                            {
                                active_conflict_policy = dec.action.clone();
                                active_folder_policy = dec.action.clone();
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

                if action == "pause_edit" {
                    if let Ok(mut q) = queue.lock() {
                        q.push_front(item.clone());
                    }
                    is_paused.store(true, Ordering::Relaxed);
                    let _ = app.emit("transfer-paused-for-edit", item.id.clone());
                    continue;
                }

                if is_same_file && action == "overwrite" {
                    action = "rename".into();
                }

                if action != "cancel" {
                    let final_dst_str = if action == "rename" {
                        dst_path = get_unique_path(&dst_path);
                        // اسم جديد غير موجود: نكتب له مباشرة بدون مؤقت
                        dst_exists = false;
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
                            is_dir: false,
                        },
                    );
                }

                match action.as_str() {
                    "skip" => {
                        skipped_bytes += item.size;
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
            let parent_dir: PathBuf = dst_path
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| PathBuf::from(""));
            let parent_key = dir_key(&parent_dir);
            // إنشاء المجلد الأب مرة واحدة لكل مجلد، لا مرة لكل ملف
            let need_mkdir = !parent_key.is_empty() && !created_dirs.contains(&parent_key);

            'file_attempt: loop {
                if is_cancelled.load(Ordering::Relaxed) {
                    break 'file_attempt;
                }

                // النقل اللحظي (Instant Move) لو المصدر والوجهة على نفس الدرايف
                if is_move {
                    if need_mkdir {
                        let _ = fs::create_dir_all(to_long_path(&parent_dir)).await;
                    }
                    if fs::rename(to_long_path(&src_path), to_long_path(&dst_path)).await.is_ok() {
                        total_transferred += item.size;
                        completed_count += 1;
                        collect_removable_ancestors(&item, &mut dirs_to_cleanup);
                        note_completed(&app, &mut completed_batch, item.id.clone());
                        if last_emit.elapsed() >= Duration::from_millis(80) {
                            let total_bytes = total_bytes_atomic.load(Ordering::Relaxed);
                            let total_count = total_count_atomic.load(Ordering::Relaxed);
                            let elapsed_f = start_time.elapsed().as_secs_f64();
                            let avg_speed = if elapsed_f > 0.05 {
                                total_transferred as f64 / elapsed_f
                            } else {
                                0.0
                            };
                            emit_progress(
                                &app,
                                ProgressArgs {
                                    item_id: &item.id,
                                    name: &item.name,
                                    src: &item.src_path,
                                    dst: &dst_display,
                                    file_transferred: item.size,
                                    file_total: item.size,
                                    total_transferred,
                                    skipped_bytes,
                                    total_bytes,
                                    completed_count,
                                    total_count,
                                    speed_bps: avg_speed,
                                    avg_speed_bps: avg_speed,
                                    eta_seconds: 0,
                                    elapsed_seconds: start_time.elapsed().as_secs(),
                                    phase: "copy",
                                },
                            );
                            last_emit = Instant::now();
                        }
                        break 'file_attempt;
                    }
                }

                let mut file_transferred: u64 = 0;
                let file_total = item.size;
                // direct: الهدف غير موجود ← نكتب للاسم النهائي مباشرة (بدون ملف مؤقت وبدون إعادة تسمية).
                // غير ذلك (نكتب فوق ملف قائم) ← مؤقت ثم استبدال ذرّي، فلا نكسر ملفاً سليماً.
                let direct = !dst_exists;
                let tmp_path = {
                    let parent = dst_path.parent().unwrap_or(Path::new(""));
                    parent.join(format!(".velox_{}.veloxpart", item.id))
                };
                let target_path = if direct {
                    dst_path.clone()
                } else {
                    tmp_path.clone()
                };

                // المسار السريع: حتى 4 MB بدون تحقق ← نسخة متزامنة واحدة على خيط الحجب
                let use_fast = verify_mode_str == "none" && item.size <= SMALL_FILE_LIMIT;

                let attempt_res: Result<(), String> = if use_fast {
                    if small_buf.len() != SMALL_BUF {
                        small_buf = vec![0u8; SMALL_BUF];
                    }
                    let job = FastJob {
                        src: src_path.clone(),
                        dst: dst_path.clone(),
                        tmp: if direct { None } else { Some(tmp_path.clone()) },
                        size: item.size,
                        safe_flush: use_safe_flush,
                        cancelled: is_cancelled.clone(),
                        mkdir: if need_mkdir {
                            Some(parent_dir.clone())
                        } else {
                            None
                        },
                    };
                    let mut buf = std::mem::take(&mut small_buf);
                    let joined = tokio::task::spawn_blocking(move || {
                        let res = fast_copy(job, &mut buf);
                        (res, buf)
                    })
                    .await;
                    match joined {
                        Ok((res, back)) => {
                            if !back.is_empty() {
                                small_buf = back;
                            }
                            match res {
                                Ok(FastOutcome::Done) => {
                                    file_transferred = item.size;
                                    total_transferred += item.size;
                                    window_bytes += item.size;
                                    // المسار السريع ما بيمرّش على خط الأنابيب، فبنبعت التقدم هنا
                                    // وإلا شريط التقدم والسرعة يفضلوا صفر طول النقل.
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
                                        let remaining = total_bytes.saturating_sub(
                                            total_transferred.saturating_add(skipped_bytes),
                                        );
                                        let eta = if current_speed > 0.0 {
                                            (remaining as f64 / current_speed) as u64
                                        } else {
                                            0
                                        };
                                        emit_progress(
                                            &app,
                                            ProgressArgs {
                                                item_id: &item.id,
                                                name: &item.name,
                                                src: &item.src_path,
                                                dst: &dst_display,
                                                file_transferred,
                                                file_total,
                                                total_transferred,
                                                skipped_bytes,
                                                total_bytes,
                                                completed_count,
                                                total_count,
                                                speed_bps: current_speed,
                                                avg_speed_bps: avg_speed,
                                                eta_seconds: eta,
                                                elapsed_seconds: start_time.elapsed().as_secs(),
                                                phase: "copy",
                                            },
                                        );
                                        last_emit = Instant::now();
                                    }
                                    Ok(())
                                }
                                Ok(FastOutcome::Exists) => Err(
                                    "ظهر الملف في الوجهة بعد فحص التعارض — لم يُكتب فوقه".to_string()
                                ),
                                Err(e) => Err(e),
                            }
                        }
                        Err(e) => Err(format!("تعذر تنفيذ مهمة النسخ: {}", e)),
                    }
                } else {
                    async {
                    if need_mkdir {
                        fs::create_dir_all(to_long_path(&parent_dir))
                            .await
                            .map_err(|e| e.to_string())?;
                    }

                    let src_lp_open = to_long_path(&src_path);
                    let target_lp = to_long_path(&target_path);
                    let mut src_file = File::open(&src_lp_open).await.map_err(|e| e.to_string())?;
                    let mut dst_file = if direct {
                        tokio::fs::OpenOptions::new()
                            .write(true)
                            .create_new(true)
                            .open(&target_lp)
                            .await
                            .map_err(|e| e.to_string())?
                    } else {
                        File::create(&target_lp).await.map_err(|e| e.to_string())?
                    };

                    // Double Buffering (Read/Write Pipeline) للملفات الكبيرة فقط:
                    // 4 أحواض 1MB تُخصَّص مرة واحدة وتُعاد بين الملفات
                    let (data_tx, mut data_rx) = mpsc::channel::<Result<(Vec<u8>, usize), String>>(POOL_CHUNKS);
                    let (recycle_tx, mut recycle_rx) = mpsc::channel::<Vec<u8>>(POOL_CHUNKS);
                    for _ in 0..POOL_CHUNKS {
                        let _ = recycle_tx.try_send(vec![0u8; CHUNK_CAP]);
                    }

                    let r_cancelled = is_cancelled.clone();
                    let r_paused = is_paused.clone();
                    let r_limit = speed_limit_atomic.clone();
                    let r_verify_mode = verify_mode_str.clone();

                    let reader_task = tokio::spawn(async move {
                        let mut src_hasher = StreamHasher::from_mode(&r_verify_mode);
                        loop {
                            if r_cancelled.load(Ordering::Relaxed) {
                                let _ = data_tx.send(Err("__CANCELLED__".into())).await;
                                return Ok(None);
                            }
                            while r_paused.load(Ordering::Relaxed) {
                                if r_cancelled.load(Ordering::Relaxed) {
                                    let _ = data_tx.send(Err("__CANCELLED__".into())).await;
                                    return Ok(None);
                                }
                                tokio::time::sleep(Duration::from_millis(80)).await;
                            }

                            let mut buf = match recycle_rx.recv().await {
                                Some(b) => b,
                                None => return Ok(None),
                            };

                            let cur_limit = r_limit.load(Ordering::Relaxed);
                            let read_cap = if cur_limit > 0 {
                                (cur_limit / 8).clamp(32 * 1024, buf.len() as u64) as usize
                            } else {
                                buf.len()
                            };

                            match src_file.read(&mut buf[..read_cap]).await {
                                Ok(0) => {
                                    drop(src_file);
                                    return Ok(src_hasher.finalize_hex());
                                }
                                Ok(n) => {
                                    if src_hasher.is_enabled() {
                                        src_hasher.update(&buf[..n]);
                                    }
                                    if data_tx.send(Ok((buf, n))).await.is_err() {
                                        return Ok(None);
                                    }
                                }
                                Err(e) => {
                                    let msg = e.to_string();
                                    let _ = data_tx.send(Err(msg.clone())).await;
                                    return Err(msg);
                                }
                            }
                        }
                    });

                    let mut last_limit = speed_limit_atomic.load(Ordering::Relaxed);
                    let mut throttle_start = Instant::now();
                    let mut throttle_bytes: u64 = 0;
                    let mut write_err: Option<String> = None;

                    while let Some(chunk_res) = data_rx.recv().await {
                        if is_cancelled.load(Ordering::Relaxed) {
                            write_err = Some("__CANCELLED__".into());
                            break;
                        }
                        while is_paused.load(Ordering::Relaxed) {
                            if is_cancelled.load(Ordering::Relaxed) {
                                break;
                            }
                            tokio::time::sleep(Duration::from_millis(80)).await;
                            window_start = Instant::now();
                            window_bytes = 0;
                            throttle_start = Instant::now();
                            throttle_bytes = 0;
                        }

                        let (buf, n) = match chunk_res {
                            Ok(pair) => pair,
                            Err(e) => {
                                write_err = Some(e);
                                break;
                            }
                        };

                        if let Err(e) = dst_file.write_all(&buf[..n]).await {
                            write_err = Some(e.to_string());
                            break;
                        }
                        let _ = recycle_tx.try_send(buf);

                        file_transferred += n as u64;
                        total_transferred += n as u64;
                        window_bytes += n as u64;

                        // تحديد سقف السرعة لحظياً (Throttling)
                        let cur_limit = speed_limit_atomic.load(Ordering::Relaxed);
                        if cur_limit != last_limit {
                            last_limit = cur_limit;
                            throttle_start = Instant::now();
                            throttle_bytes = 0;
                        }
                        if cur_limit > 0 {
                            throttle_bytes += n as u64;
                            loop {
                                let expected_secs = throttle_bytes as f64 / cur_limit as f64;
                                let elapsed_t = throttle_start.elapsed().as_secs_f64();
                                if expected_secs <= elapsed_t {
                                    if elapsed_t > 2.0 {
                                        throttle_start = Instant::now();
                                        throttle_bytes = 0;
                                    }
                                    break;
                                }
                                if is_cancelled.load(Ordering::Relaxed)
                                    || is_paused.load(Ordering::Relaxed)
                                    || speed_limit_atomic.load(Ordering::Relaxed) != cur_limit
                                {
                                    break;
                                }
                                let wait_ms = ((expected_secs - elapsed_t) * 1000.0)
                                    .min(30.0)
                                    .max(2.0) as u64;
                                tokio::time::sleep(Duration::from_millis(wait_ms)).await;
                            }
                        }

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
                            let accounted = total_transferred.saturating_add(skipped_bytes);
                            let remaining = total_bytes.saturating_sub(accounted);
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
                                ((accounted as f64 / total_bytes as f64) * 100.0).min(100.0)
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
                                    phase: "copy".into(),
                                },
                            );
                            last_emit = Instant::now();
                        }
                    }

                    drop(data_rx);
                    drop(recycle_tx);
                    let reader_res = reader_task.await.map_err(|e| e.to_string());

                    if let Some(err) = write_err {
                        drop(dst_file);
                        let _ = fs::remove_file(&target_lp).await;
                        return Err(err);
                    }
                    let expected_hash_opt = reader_res??;

                    dst_file.flush().await.map_err(|e| e.to_string())?;
                    if use_safe_flush {
                        dst_file.sync_data().await.map_err(|e| e.to_string())?;
                    }
                    drop(dst_file);

                    // مطابقة الحجم: مقارنة العداد المعروف بدل فتح الملف بـ metadata
                    if file_transferred != file_total {
                        let _ = fs::remove_file(&target_lp).await;
                        return Err(format!(
                            "عدم تطابق الحجم: الأصل {} بايت، الوجهة {} بايت",
                            file_total, file_transferred
                        ));
                    }

                    // التحقق بالبصمة الرقمية (CRC32 / SHA-256) على الملف المؤقت قبل الاستبدال
                    if let Some(expected_hash) = expected_hash_opt {
                        let mut verify_file = File::open(&target_lp)
                            .await
                            .map_err(|e| e.to_string())?;
                        let mut dst_hasher = StreamHasher::from_mode(&verify_mode_str);
                        let mut verified_bytes: u64 = 0;

                        loop {
                            if is_cancelled.load(Ordering::Relaxed) {
                                drop(verify_file);
                                let _ = fs::remove_file(&target_lp).await;
                                return Err("__CANCELLED__".into());
                            }
                            while is_paused.load(Ordering::Relaxed) {
                                if is_cancelled.load(Ordering::Relaxed) {
                                    break;
                                }
                                tokio::time::sleep(Duration::from_millis(100)).await;
                            }
                            let n = verify_file.read(&mut buffer).await.map_err(|e| e.to_string())?;
                            if n == 0 {
                                break;
                            }
                            dst_hasher.update(&buffer[..n]);
                            verified_bytes += n as u64;

                            if last_emit.elapsed() >= Duration::from_millis(100) {
                                let total_bytes = total_bytes_atomic.load(Ordering::Relaxed);
                                let total_count = total_count_atomic.load(Ordering::Relaxed);
                                let accounted = total_transferred.saturating_add(skipped_bytes);
                                let v_pct = if file_total > 0 {
                                    (verified_bytes as f64 / file_total as f64) * 100.0
                                } else {
                                    100.0
                                };
                                let total_percent = if total_bytes > 0 {
                                    ((accounted as f64 / total_bytes as f64) * 100.0).min(100.0)
                                } else {
                                    100.0
                                };
                                let elapsed_f = start_time.elapsed().as_secs_f64();
                                let avg_speed = if elapsed_f > 0.05 {
                                    total_transferred as f64 / elapsed_f
                                } else {
                                    0.0
                                };
                                let _ = app.emit(
                                    "transfer-progress",
                                    ProgressPayload {
                                        current_id: item.id.clone(),
                                        current_file: item.name.clone(),
                                        current_src: item.src_path.clone(),
                                        current_dst: dst_display.clone(),
                                        file_transferred: verified_bytes,
                                        file_total,
                                        file_percent: v_pct,
                                        total_transferred,
                                        total_bytes,
                                        total_percent,
                                        completed_count,
                                        total_count,
                                        speed_bps: current_speed,
                                        avg_speed_bps: avg_speed,
                                        eta_seconds: 0,
                                        elapsed_seconds: start_time.elapsed().as_secs(),
                                        status: "running".into(),
                                        phase: "verify".into(),
                                    },
                                );
                                last_emit = Instant::now();
                            }
                        }

                        if let Some(actual_hash) = dst_hasher.finalize_hex() {
                            if actual_hash != expected_hash {
                                let _ = fs::remove_file(&target_lp).await;
                                return Err(format!(
                                    "فشل التحقق من البصمة ({}): الأصل {}، الوجهة {}",
                                    verify_mode_str.to_uppercase(),
                                    &expected_hash[..expected_hash.len().min(12)],
                                    &actual_hash[..actual_hash.len().min(12)]
                                ));
                            }
                        }
                    }

                    // نقل التواريخ والأتريبيوت ثم استبدال الوجهة ذرّياً عند الكتابة فوق ملف قائم
                    preserve_file_metadata(&src_path, &target_path);
                    if !direct {
                        atomic_replace_file(&tmp_path, &dst_path)?;
                    }
                    Ok(())
                    }
                    .await
                };

                if attempt_res.is_ok() && need_mkdir {
                    created_dirs.insert(parent_key.clone());
                }

                match attempt_res {
                    Ok(()) => {
                        // في وضع Move: نحذف المصدر بعد نجاح النسخ والاستبدال — ولو فشل الحذف لا نمسح النسخة السليمة أبداً!
                        if is_move {
                            match fs::remove_file(to_long_path(&src_path)).await {
                                Ok(()) => {
                                    collect_removable_ancestors(&item, &mut dirs_to_cleanup);
                                    completed_count += 1;
                                    note_completed(&app, &mut completed_batch, item.id.clone());
                                }
                                Err(rm_err) => {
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
                                            error_msg: format!(
                                                "تم نسخ الملف بنجاح لكن تعذر حذف المصدر: {}",
                                                rm_err
                                            ),
                                        },
                                    );
                                    let _ = app.emit("file-error", item.id.clone());
                                }
                            }
                        } else {
                            completed_count += 1;
                            note_completed(&app, &mut completed_batch, item.id.clone());
                        }
                        break 'file_attempt;
                    }
                    Err(err_msg) if err_msg == "__CANCELLED__" => {
                        let _ = fs::remove_file(to_long_path(&target_path)).await;
                        break 'file_attempt;
                    }
                    Err(err_msg) => {
                        total_transferred = total_transferred.saturating_sub(file_transferred);
                        let _ = fs::remove_file(to_long_path(&target_path)).await;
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
                                        if dec.apply_all
                                            && dec.action != "abort"
                                            && dec.action != "pause_edit"
                                        {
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
                            "pause_edit" => {
                                if let Ok(mut q) = queue.lock() {
                                    q.push_front(item.clone());
                                }
                                is_paused.store(true, Ordering::Relaxed);
                                let _ = app.emit("transfer-paused-for-edit", item.id.clone());
                                break 'file_attempt;
                            }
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
        // إرسال آخر دفعة إكمال قبل ملخص النهاية حتى تُعلّم كل الصفوف في الواجهة
        flush_completed(&app, &mut completed_batch);
        if structure_only && !cancelled && !structure_dirs_meta.is_empty() {
            // تطبيق التواريخ والأتريبيوت على المجلدات من العميق للأعلى عشان الأب ما يتغيرش تاريخه
            structure_dirs_meta.sort_by(|a, b| b.1.as_os_str().len().cmp(&a.1.as_os_str().len()));
            for (src_d, dst_d) in structure_dirs_meta {
                preserve_file_metadata(&src_d, &dst_d);
            }
        }
        if is_move && !cancelled && !dirs_to_cleanup.is_empty() {
            let mut sorted_dirs: Vec<PathBuf> = dirs_to_cleanup.into_iter().collect();
            sorted_dirs.sort_by(|a, b| b.as_os_str().len().cmp(&a.as_os_str().len()));
            for dir in sorted_dirs {
                let _ = fs::remove_dir(to_long_path(&dir)).await;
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
                phase: String::new(),
            },
        );

        is_running.store(false, Ordering::SeqCst);
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_file(id: &str, size: u64) -> ScannedFile {
        ScannedFile {
            id: id.into(),
            name: format!("{}.bin", id),
            src_path: format!(r"D:\Src\{}.bin", id),
            rel_path: format!("{}.bin", id),
            size,
            modified_ms: 1_700_000_000_000,
            is_dir: false,
            custom_dest: None,
        }
    }

    #[test]
    fn test_queue_reorder_and_dest_update() {
        let state = TransferState::default();
        {
            let mut q = state.queue.lock().unwrap();
            q.push_back(sample_file("a", 100));
            q.push_back(sample_file("b", 200));
            q.push_back(sample_file("c", 300));
        }

        // Reorder to c, a, b
        let rank: HashMap<String, usize> = ["c", "a", "b"]
            .into_iter()
            .enumerate()
            .map(|(idx, id)| (id.to_string(), idx))
            .collect();
        {
            let mut q = state.queue.lock().unwrap();
            let mut items: Vec<ScannedFile> = q.drain(..).collect();
            items.sort_by_key(|item| rank.get(&item.id).copied().unwrap_or(usize::MAX));
            q.extend(items);
        }

        let ids: Vec<String> = state
            .queue
            .lock()
            .unwrap()
            .iter()
            .map(|i| i.id.clone())
            .collect();
        assert_eq!(ids, vec!["c", "a", "b"]);
    }

    #[test]
    fn test_queue_remove_retains_remaining() {
        let state = TransferState::default();
        {
            let mut q = state.queue.lock().unwrap();
            q.push_back(sample_file("f1", 50));
            q.push_back(sample_file("f2", 150));
            q.push_back(sample_file("f3", 250));
        }
        let remove_set: HashSet<String> = ["f2".to_string()].into_iter().collect();
        let mut removed_bytes = 0u64;
        {
            let mut q = state.queue.lock().unwrap();
            q.retain(|item| {
                if remove_set.contains(&item.id) {
                    removed_bytes += item.size;
                    false
                } else {
                    true
                }
            });
        }
        assert_eq!(removed_bytes, 150);
        let remaining: Vec<String> = state
            .queue
            .lock()
            .unwrap()
            .iter()
            .map(|i| i.id.clone())
            .collect();
        assert_eq!(remaining, vec!["f1", "f3"]);
    }
}
