use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;
use tokio::sync::oneshot;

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
    #[serde(default)]
    pub structure_only: bool,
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
pub struct ClipboardPastePayload {
    pub paths: Vec<String>,
    pub destination: String,
    pub is_move: bool,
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
pub struct ConflictPayload {
    pub file_name: String,
    pub src_path: String,
    pub dst_path: String,
    pub src_size: u64,
    pub src_modified_ms: u64,
    pub src_count: u64,
    pub dst_size: u64,
    pub dst_modified_ms: u64,
    pub dst_count: u64,
    pub is_dir: bool,
    pub is_same_path: bool,
    #[serde(default)]
    pub stats_pending: bool,
}

#[derive(Clone, Serialize)]
pub struct ConflictStatsPayload {
    pub src_path: String,
    pub dst_path: String,
    pub src_size: u64,
    pub src_count: u64,
    pub dst_size: u64,
    pub dst_count: u64,
}

#[derive(Clone, Serialize)]
pub struct ErrorPayload {
    pub file_name: String,
    pub src_path: String,
    pub dst_path: String,
    pub error_msg: String,
}

#[derive(Clone, Serialize)]
pub struct ConflictLogEntry {
    pub timestamp_ms: u64,
    pub file_name: String,
    pub size: u64,
    pub action: String,
    pub src_path: String,
    pub dst_path: String,
    pub is_dir: bool,
}

#[derive(Clone, Serialize)]
pub struct ErrorLogEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub file_name: String,
    pub size: u64,
    pub src_path: String,
    pub dst_path: String,
    pub error_msg: String,
}

#[derive(Clone, Serialize)]
pub struct ProgressPayload {
    pub current_id: String,
    pub current_file: String,
    pub current_src: String,
    pub current_dst: String,
    pub file_transferred: u64,
    pub file_total: u64,
    pub file_percent: f64,
    pub total_transferred: u64,
    pub total_bytes: u64,
    pub total_percent: f64,
    pub completed_count: u64,
    pub total_count: u64,
    pub speed_bps: f64,
    pub avg_speed_bps: f64,
    pub eta_seconds: u64,
    pub elapsed_seconds: u64,
    pub status: String,
    #[serde(default)]
    pub phase: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub mode: String,
    pub destination: String,
    pub completed_count: u64,
    pub skipped_count: u64,
    pub error_count: u64,
    pub conflict_count: u64,
    pub total_bytes: u64,
    pub avg_speed_bps: f64,
    pub elapsed_seconds: u64,
    pub status: String,
    #[serde(default)]
    pub verify_mode: String,
    #[serde(default)]
    pub report_path: Option<String>,
}

pub struct TransferState {
    pub is_paused: Arc<AtomicBool>,
    pub is_cancelled: Arc<AtomicBool>,
    pub is_running: Arc<AtomicBool>,
    pub close_to_tray: Arc<AtomicBool>,
    pub frontend_ready: Arc<AtomicBool>,
    pub pending_external_paths: Arc<Mutex<Vec<String>>>,
    pub queue: Arc<Mutex<VecDeque<ScannedFile>>>,
    pub total_bytes: Arc<AtomicU64>,
    pub total_count: Arc<AtomicU64>,
    pub speed_limit_bps: Arc<AtomicU64>,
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
            frontend_ready: Arc::new(AtomicBool::new(false)),
            pending_external_paths: Arc::new(Mutex::new(Vec::new())),
            queue: Arc::new(Mutex::new(VecDeque::new())),
            total_bytes: Arc::new(AtomicU64::new(0)),
            total_count: Arc::new(AtomicU64::new(0)),
            speed_limit_bps: Arc::new(AtomicU64::new(0)),
            conflict_tx: Arc::new(Mutex::new(None)),
            error_tx: Arc::new(Mutex::new(None)),
        }
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
