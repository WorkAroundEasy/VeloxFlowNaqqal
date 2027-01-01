import { i18n } from "./locales.js";
import {
  playCompletionChime, escapeHtml, formatBytes, formatDate, formatClock,
  formatTime, getParentDir, getBaseName, getVolumeRoot, parsePatternList, jsMatchesGlob
} from "./utils.js";
import {
  pulseState, configurePulseContext, drawActivePulseCanvas,
  startPulseLoop, resetCharts, recordSpeedHistory
} from "./pulse.js";
import { generateHtmlReport as buildHtmlReport, generateCsvReport as buildCsvReport } from "./report.js";
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { open, save } = window.__TAURI__.dialog;

const ICONS = {
  folder: `<svg class="ic-sm ic-folder" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`,
  file: `<svg class="ic-sm ic-file" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
  done: `<svg class="ic-sm ic-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><polyline points="20 6 9 17 4 12"/></svg>`,
  skipped: `<svg class="ic-sm" style="color:#f59e0b" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>`,
  errored: `<svg class="ic-sm" style="color:#ef4444" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`,
  active: `<svg class="ic-sm" style="color:#22d3ee" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
  drag: `<svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/></svg>`,
  chevDown: `<svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>`,
  chevSide: `<svg class="ic-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>`
};

const settings = {
  lang: localStorage.getItem("velox_lang") || "ar",
  theme: localStorage.getItem("velox_theme") || "dark",
  pulseBar: localStorage.getItem("velox_pulse") !== "false",
  soundOnDone: localStorage.getItem("velox_sound") !== "false",
  showDoneOverlay: localStorage.getItem("velox_done_popup") !== "false",
  closeToTray: localStorage.getItem("velox_close_tray") !== "false",
  interceptPaste: localStorage.getItem("velox_intercept_paste") === "true",
  safeFlush: localStorage.getItem("velox_safe_flush") === "true",
  autoReport: localStorage.getItem("velox_auto_report") || "manual",
  reportDir: localStorage.getItem("velox_report_dir") || "",
  speedLimitMb: parseInt(localStorage.getItem("velox_speed_limit_mb") || "0", 10) || 0,
  verifyMode: localStorage.getItem("velox_verify_mode") || "none",
  excludePatterns: localStorage.getItem("velox_exclude_patterns") || "",
  includePatterns: localStorage.getItem("velox_include_patterns") || ""
};

function saveSettings() {
  localStorage.setItem("velox_lang", settings.lang);
  localStorage.setItem("velox_theme", settings.theme);
  localStorage.setItem("velox_pulse", String(settings.pulseBar));
  localStorage.setItem("velox_sound", String(settings.soundOnDone));
  localStorage.setItem("velox_done_popup", String(settings.showDoneOverlay));
  localStorage.setItem("velox_close_tray", String(settings.closeToTray));
  localStorage.setItem("velox_intercept_paste", String(settings.interceptPaste));
  localStorage.setItem("velox_safe_flush", String(settings.safeFlush));
  localStorage.setItem("velox_auto_report", settings.autoReport);
  localStorage.setItem("velox_report_dir", settings.reportDir);
  localStorage.setItem("velox_speed_limit_mb", String(settings.speedLimitMb));
  localStorage.setItem("velox_verify_mode", settings.verifyMode);
  localStorage.setItem("velox_exclude_patterns", settings.excludePatterns);
  localStorage.setItem("velox_include_patterns", settings.includePatterns);
}

async function syncBackgroundOptions() {
  try {
    await invoke("set_background_options", {
      closeToTray: settings.closeToTray,
      interceptPaste: settings.interceptPaste
    });
  } catch (_) {}
}

let searchQuery = "";
let filterMode = "all";
let scannedItems = [];
let selectedIds = new Set();
let lastClickedRowIdx = -1;
let completedIds = new Set();
let skippedIds = new Set();
let erroredIds = new Set();
let collapsedFolders = new Set();
let activeFileId = null;
let destinationPath = "";
let lastDestFreeBytes = null;
let spaceShortfallInfo = null;
let postFilePath = "";
let postVeloxPath = "";
let isTransferring = false;
let isPausedState = false;
let isTreeView = localStorage.getItem("velox_tree_view") !== "false";
let isAutoFollow = localStorage.getItem("velox_auto_follow") !== "false";
let isCompactMode = false;
let isAlwaysOnTop = false;
let sortState = { key: null, dir: 1 };

let pendingDropItems = null;
let pendingDropRowDest = null;
let hoveredDropRowDest = null;
let activeConflictPayload = null;
let historyEntriesCache = [];
let pendingVeloxPreset = null;
let integrationInfo = { startup_enabled: false, shell_enabled: false, appdata_exe: "", logs_dir: "" };

let errorLogs = [];
let conflictLogs = [];
let lastRunItems = [];
let lastRunStats = { completed: 0, totalBytes: 0, avgSpeed: 0, elapsed: 0, status: "" };
let activeReportTab = "transferred";
let lastRunHistoryId = null;
let lastRunMode = "copy";
let lastRunVerifyMode = "none";

// حالة القائمة الافتراضية (Virtual Scrolling) للجدول الرئيسي وجدول التقرير
const ROW_HEIGHT = 28;
let visibleRows = [];
let rowIndexById = new Map();
let vScrollRaf = null;
let searchDebounceTimer = null;
let ctxCopyMode = "src";
let ctxClickedRow = null;

const REP_ROW_HEIGHT = 27;
let repTreeMode = true;
let repSearchQuery = "";
let repStatusFilter = "all";
let repCollapsedFolders = new Set();
let repVisibleRows = [];
let repScrollRaf = null;
let toastTimer = null;

// عناصر DOM
const fullView = document.getElementById("full-view");
const compactView = document.getElementById("compact-view");
const tableWrap = document.getElementById("table-wrap");
const tbody = document.getElementById("files-tbody");
const repTrWrap = document.getElementById("rep-tr-wrap");
const trLogTbody = document.getElementById("tr-log-tbody");
const toastMsg = document.getElementById("toast-msg");
const emptyState = document.getElementById("empty-state");
const dropZone = document.getElementById("drop-zone");
const scanSummary = document.getElementById("scan-summary");
const scanLoader = document.getElementById("scan-loader");
const destInput = document.getElementById("dest-input");
const destFreeBadge = document.getElementById("dest-free-badge");
const filterSelect = document.getElementById("filter-select");
const searchInput = document.getElementById("search-input");
const btnSearchClear = document.getElementById("btn-search-clear");
const conflictSelect = document.getElementById("conflict-select");
const errorSelect = document.getElementById("error-select");
const postActionSelect = document.getElementById("post-action-select");
const postPresetBox = document.getElementById("post-preset-box");
const postPresetInput = document.getElementById("post-preset-input");
const postFileBox = document.getElementById("post-file-box");
const postFileInput = document.getElementById("post-file-input");
const contextMenu = document.getElementById("context-menu");
const aboutModal = document.getElementById("about-modal");
const settingsModal = document.getElementById("settings-modal");
const startupModal = document.getElementById("startup-modal");
const reportModal = document.getElementById("report-modal");
const doneModal = document.getElementById("done-modal");
const conflictModal = document.getElementById("conflict-modal");
const errorModal = document.getElementById("error-modal");
const spaceModal = document.getElementById("space-modal");
const dropDestModal = document.getElementById("drop-dest-modal");
const veloxOpenModal = document.getElementById("velox-open-modal");
const btnOpenReport = document.getElementById("btn-open-report");
const reportIssuesDot = document.getElementById("report-issues-dot");
const btnStart = document.getElementById("btn-start");
const btnPause = document.getElementById("btn-pause");
const pauseTooltip = document.getElementById("pause-tooltip");
const pauseIconSvg = document.getElementById("pause-icon-svg");
const destInputWrap = document.getElementById("dest-input-wrap");
const btnCancel = document.getElementById("btn-cancel");
const cmpBtnStart = document.getElementById("cmp-btn-start");
const cmpBtnPause = document.getElementById("cmp-btn-pause");
const cmpBtnCancel = document.getElementById("cmp-btn-cancel");
const chkTreeView = document.getElementById("chk-tree-view");
const chkAutoFollow = document.getElementById("chk-auto-follow");
const chkSelectAll = document.getElementById("chk-select-all");
const speedLimitSelect = document.getElementById("speed-limit-select");
const verifyModeSelect = document.getElementById("verify-mode-select");
const filtersModal = document.getElementById("filters-modal");
const filtersActiveDot = document.getElementById("filters-active-dot");
const btnFilters = document.getElementById("btn-filters");
const excludeInput = document.getElementById("exclude-patterns-input");
const includeInput = document.getElementById("include-patterns-input");
const historyModal = document.getElementById("history-modal");
const historyTbody = document.getElementById("history-tbody");

function getScanFilterPayload() {
  const ex = parsePatternList(settings.excludePatterns);
  const inc = parsePatternList(settings.includePatterns);
  return {
    excludePatterns: ex.length ? ex : null,
    includePatterns: inc.length ? inc : null
  };
}

function itemMatchesCurrentFilters(item) {
  const ex = parsePatternList(settings.excludePatterns);
  const inc = parsePatternList(settings.includePatterns);
  const parts = (item.rel_path || item.name).split("/");
  for (const pat of ex) {
    const normP = pat.replace(/\//g, "\\").toLowerCase();
    if (normP.includes("\\")) {
      if (jsMatchesGlob(normP, item.rel_path)) return false;
    } else if (parts.some(part => jsMatchesGlob(normP, part))) {
      return false;
    }
  }
  if (inc.length) {
    if (item.is_dir) return false;
    const hit = inc.some(pat => pat.includes("/") || pat.includes("\\")
      ? jsMatchesGlob(pat, item.rel_path)
      : jsMatchesGlob(pat, item.name));
    if (!hit) return false;
  }
  return true;
}

function updateFilterBadgeUI() {
  const count = parsePatternList(settings.excludePatterns).length + parsePatternList(settings.includePatterns).length;
  if (filtersActiveDot) {
    filtersActiveDot.textContent = String(count);
    filtersActiveDot.classList.toggle("hidden", count === 0);
  }
  if (btnFilters) btnFilters.classList.toggle("has-rules", count > 0);
}

function syncExcludeChipStates() {
  const set = new Set(parsePatternList(excludeInput.value).map(s => s.toLowerCase()));
  document.querySelectorAll("#exclude-chips .chip-btn").forEach(btn => {
    btn.classList.toggle("active", set.has(btn.dataset.chip.toLowerCase()));
  });
}

function initPowerControls() {
  if (speedLimitSelect) {
    speedLimitSelect.value = String(settings.speedLimitMb);
    if (!speedLimitSelect.value) speedLimitSelect.value = "0";
  }
  if (verifyModeSelect) {
    verifyModeSelect.value = settings.verifyMode;
    if (!verifyModeSelect.value) verifyModeSelect.value = "none";
  }
  updateFilterBadgeUI();
}

speedLimitSelect?.addEventListener("change", async () => {
  settings.speedLimitMb = parseInt(speedLimitSelect.value, 10) || 0;
  saveSettings();
  try {
    await invoke("set_speed_limit", { bps: settings.speedLimitMb * 1024 * 1024 });
  } catch (_) {}
});

verifyModeSelect?.addEventListener("change", () => {
  settings.verifyMode = verifyModeSelect.value || "none";
  saveSettings();
});

btnFilters?.addEventListener("click", () => {
  excludeInput.value = settings.excludePatterns;
  includeInput.value = settings.includePatterns;
  syncExcludeChipStates();
  filtersModal.classList.remove("hidden");
});
excludeInput?.addEventListener("input", syncExcludeChipStates);
document.querySelectorAll("#exclude-chips .chip-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const chip = btn.dataset.chip;
    const list = parsePatternList(excludeInput.value);
    const idx = list.findIndex(x => x.toLowerCase() === chip.toLowerCase());
    if (idx > -1) list.splice(idx, 1);
    else list.push(chip);
    excludeInput.value = list.join(", ");
    syncExcludeChipStates();
  });
});
document.getElementById("btn-filters-clear")?.addEventListener("click", () => {
  excludeInput.value = "";
  includeInput.value = "";
  syncExcludeChipStates();
});
document.getElementById("btn-filters-save")?.addEventListener("click", () => {
  settings.excludePatterns = excludeInput.value.trim();
  settings.includePatterns = includeInput.value.trim();
  saveSettings();
  updateFilterBadgeUI();
  filtersModal.classList.add("hidden");
});
document.getElementById("btn-filters-apply-list")?.addEventListener("click", () => {
  settings.excludePatterns = excludeInput.value.trim();
  settings.includePatterns = includeInput.value.trim();
  saveSettings();
  updateFilterBadgeUI();
  filtersModal.classList.add("hidden");
  if (isTransferring || !scannedItems.length) return;
  const before = scannedItems.length;
  scannedItems = scannedItems.filter(itemMatchesCurrentFilters);
  const removed = before - scannedItems.length;
  selectedIds.clear();
  updateSummary();
  renderView();
  verifyDestinationSpace(false);
  if (removed > 0) showToast((i18n[settings.lang] || i18n.ar).filtersAppliedToast(removed));
});

function drawFilteredHistoryRows() {
  const dict = i18n[settings.lang] || i18n.ar;
  const q = (document.getElementById("history-search-input")?.value || "").trim().toLowerCase();
  const mFilter = document.getElementById("history-mode-filter")?.value || "all";
  const sFilter = document.getElementById("history-status-filter")?.value || "all";

  const filtered = historyEntriesCache.filter(h => {
    if (mFilter !== "all" && h.mode !== mFilter) return false;
    if (sFilter !== "all" && h.status !== sFilter) return false;
    if (q) {
      const hay = `${h.destination || ""} ${h.mode || ""} ${h.verify_mode || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    historyTbody.innerHTML = `<tr><td colspan="7" class="report-empty">${escapeHtml(dict.historyEmpty)}</td></tr>`;
    return;
  }
  historyTbody.innerHTML = filtered.map(h => {
    const modeLabel = h.mode === "move" ? dict.move : (h.mode === "structure" ? dict.structureOnly : dict.copy);
    const modeCls = h.mode === "move" ? "hist-mode-move" : (h.mode === "structure" ? "hist-mode-structure" : "hist-mode-copy");
    const stCls = h.status === "completed" ? "dec-done" : "dec-skip";
    const stLbl = h.status === "completed" ? dict.histCompleted : dict.histCancelled;
    const verifyTag = (h.verify_mode && h.verify_mode !== "none")
      ? `<div class="hist-verify-tag">${escapeHtml(h.verify_mode.toUpperCase())}</div>`
      : "";
    const issueStr = (h.error_count || h.conflict_count)
      ? `<div class="muted-text" style="font-size:0.64rem;margin-top:2px;">⚠ ${h.conflict_count || 0} / ✕ ${h.error_count || 0}</div>`
      : "";
    const loadBtn = h.destination
      ? `<button class="btn-mini" data-hist-load="${escapeHtml(h.destination)}" data-hist-mode="${escapeHtml(h.mode || "copy")}" title="${escapeHtml(h.destination)}">${escapeHtml(dict.historyLoadDest)}</button>`
      : "";
    const openBtn = h.report_path
      ? `<button class="btn-mini accent-btn" data-hist-open="${escapeHtml(h.report_path)}">${escapeHtml(dict.historyOpenReport)}</button>`
      : "";
    return `<tr>
      <td class="nowrap-cell">${escapeHtml(formatDate(h.timestamp_ms, settings.lang))}</td>
      <td class="nowrap-cell"><span class="hist-mode-pill ${modeCls}">${escapeHtml(modeLabel)}</span>${verifyTag}</td>
      <td class="path-cell" title="${escapeHtml(h.destination)}">${escapeHtml(h.destination || "—")}</td>
      <td class="nowrap-cell">${escapeHtml(formatBytes(h.total_bytes || 0))}<div class="muted-text" style="font-size:0.64rem;">(${h.completed_count || 0})</div></td>
      <td class="nowrap-cell">${escapeHtml(formatBytes(h.avg_speed_bps || 0))}/s<div class="muted-text" style="font-size:0.64rem;">${escapeHtml(formatTime(h.elapsed_seconds || 0))}</div></td>
      <td class="nowrap-cell"><span class="decision-pill ${stCls}">${escapeHtml(stLbl)}</span>${issueStr}</td>
      <td class="nowrap-cell"><div class="hist-actions">${loadBtn}${openBtn}<button class="btn-mini danger-text-inline" data-hist-del="${escapeHtml(h.id)}" title="Delete">×</button></div></td>
    </tr>`;
  }).join("");
}

async function renderHistoryModal() {
  try { historyEntriesCache = await invoke("get_transfer_history"); } catch (_) { historyEntriesCache = []; }
  drawFilteredHistoryRows();
}

document.getElementById("history-search-input")?.addEventListener("input", drawFilteredHistoryRows);
document.getElementById("history-mode-filter")?.addEventListener("change", drawFilteredHistoryRows);
document.getElementById("history-status-filter")?.addEventListener("change", drawFilteredHistoryRows);

document.getElementById("btn-history")?.addEventListener("click", async () => {
  await renderHistoryModal();
  historyModal.classList.remove("hidden");
});
document.getElementById("btn-history-close")?.addEventListener("click", () => historyModal.classList.add("hidden"));
document.getElementById("btn-history-clear")?.addEventListener("click", async () => {
  try { await invoke("clear_transfer_history"); } catch (_) {}
  await renderHistoryModal();
});
historyTbody?.addEventListener("click", async (e) => {
  const loadBtn = e.target.closest("[data-hist-load]");
  if (loadBtn) {
    if (!isTransferring) {
      destinationPath = loadBtn.dataset.histLoad;
      destInput.value = destinationPath;
      if (loadBtn.dataset.histMode) setSelectedMode(loadBtn.dataset.histMode, false);
      renderView();
      verifyDestinationSpace(false);
      historyModal.classList.add("hidden");
      showToast((i18n[settings.lang] || i18n.ar).historyLoadedToast);
    }
    return;
  }
  const openBtn = e.target.closest("[data-hist-open]");
  if (openBtn) {
    try { await invoke("open_saved_report", { path: openBtn.dataset.histOpen }); }
    catch (err) { alert(err); }
    return;
  }
  const delBtn = e.target.closest("[data-hist-del]");
  if (delBtn) {
    try { await invoke("delete_history_entry", { id: delBtn.dataset.histDel }); } catch (_) {}
    await renderHistoryModal();
  }
});

function showToast(msg) {
  if (!toastMsg) return;
  toastMsg.textContent = msg;
  toastMsg.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastMsg.classList.add("hidden"), 1800);
}

function updatePauseButtonUI(paused) {
  const dict = i18n[settings.lang] || i18n.ar;
  const txt = paused ? dict.resume : dict.pause;
  if (pauseTooltip) pauseTooltip.textContent = txt;
  if (btnPause) {
    btnPause.classList.toggle("is-paused", !!paused);
    btnPause.setAttribute("aria-label", txt);
  }
  if (pauseIconSvg) {
    pauseIconSvg.innerHTML = paused
      ? `<polygon points="6 4 20 12 6 20 6 4"/>`
      : `<rect x="6" y="4" width="4.5" height="16" rx="1.2"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.2"/>`;
  }
  cmpBtnPause.textContent = txt;
}

function resetProgressDisplays() {
  document.getElementById("current-file-name").textContent = "—";
  document.getElementById("file-percent-text").textContent = "0%";
  document.getElementById("file-bar-fill").style.width = "0%";
  document.getElementById("total-percent-text").textContent = "0%";
  document.getElementById("total-bar-fill").style.width = "0%";
  document.getElementById("total-bytes-text").textContent = "0 B / 0 B";
  document.getElementById("total-count-text").textContent = "(0 / 0)";
  document.getElementById("stat-speed").textContent = "0 MB/s";
  document.getElementById("stat-avg-speed").textContent = "0 MB/s";
  document.getElementById("stat-eta").textContent = "--:--";
  document.getElementById("stat-elapsed").textContent = "00:00";

  document.getElementById("cmp-file-name").textContent = "—";
  document.getElementById("cmp-file-percent").textContent = "0%";
  document.getElementById("cmp-file-bar").style.width = "0%";
  document.getElementById("cmp-total-percent").textContent = "0%";
  document.getElementById("cmp-total-bar").style.width = "0%";
  document.getElementById("cmp-counts").textContent = "0 / 0";
  document.getElementById("cmp-bytes").textContent = "0 B / 0 B";
  document.getElementById("cmp-speed").textContent = "0 MB/s";
  document.getElementById("cmp-avg").textContent = "0 MB/s";
  document.getElementById("cmp-eta").textContent = "--:--";
  document.getElementById("cmp-src").textContent = "—";
  document.getElementById("cmp-dst").textContent = "—";
}

function clearWorkspace(clearDestination = false) {
  if (isTransferring) return;
  scannedItems = [];
  selectedIds.clear();
  completedIds.clear();
  skippedIds.clear();
  erroredIds.clear();
  collapsedFolders.clear();
  activeFileId = null;
  lastClickedRowIdx = -1;
  if (clearDestination) {
    destinationPath = "";
    destInput.value = "";
    destFreeBadge.classList.add("hidden");
    lastDestFreeBytes = null;
    btnOpenReport.classList.add("hidden");
  }
  resetCharts();
  resetProgressDisplays();
  updateSummary();
  renderView();
  verifyDestinationSpace(false);
}

configurePulseContext(() => ({
  pulseBar: settings.pulseBar,
  theme: settings.theme,
  isCompactMode,
  isTransferring,
  isPausedState
}));

function updateModeSlider(instant = false) {
  const seg = document.getElementById("mode-segmented");
  const slider = document.getElementById("mode-seg-slider");
  const checked = seg?.querySelector('input[name="mode"]:checked');
  if (!seg || !slider || !checked) return;
  const span = checked.nextElementSibling;
  if (!span) return;
  const segRect = seg.getBoundingClientRect();
  const spanRect = span.getBoundingClientRect();
  if (segRect.width <= 0 || spanRect.width <= 0) return;

  const offsetX = spanRect.left - segRect.left - seg.clientLeft;
  if (instant) slider.style.transition = "none";
  slider.style.width = `${spanRect.width}px`;
  slider.style.transform = `translate3d(${offsetX}px, 0, 0)`;
  if (instant) {
    slider.offsetWidth;
    slider.style.transition = "";
  }
  seg.classList.toggle("is-move", checked.value === "move");
  seg.classList.toggle("is-structure", checked.value === "structure");
  seg.classList.toggle("is-disabled", !!checked.disabled);
}

function setSelectedMode(modeValue, instant = false) {
  const radio = document.querySelector(`input[name="mode"][value="${modeValue}"]`);
  if (radio) radio.checked = true;
  updateModeSlider(instant);
}

function loadUiPreferences() {
  chkTreeView.checked = isTreeView;
  chkAutoFollow.checked = isAutoFollow;
  const savedConf = localStorage.getItem("velox_conflict_policy");
  if (savedConf && conflictSelect.querySelector(`option[value="${savedConf}"]`)) {
    conflictSelect.value = savedConf;
  }
  const savedErr = localStorage.getItem("velox_error_policy");
  if (savedErr && errorSelect.querySelector(`option[value="${savedErr}"]`)) {
    errorSelect.value = savedErr;
  }
  try {
    const savedCols = JSON.parse(localStorage.getItem("velox_col_widths") || "null");
    if (Array.isArray(savedCols)) {
      const cols = document.querySelectorAll("#files-table colgroup col");
      savedCols.forEach((w, idx) => {
        if (cols[idx] && w) cols[idx].style.width = w;
      });
    }
  } catch (_) {}
}

conflictSelect.addEventListener("change", () => localStorage.setItem("velox_conflict_policy", conflictSelect.value));
errorSelect.addEventListener("change", () => localStorage.setItem("velox_error_policy", errorSelect.value));

window.addEventListener("resize", () => {
  drawActivePulseCanvas();
  renderVirtualWindow();
  updateModeSlider(true);
  if (!reportModal.classList.contains("hidden") && activeReportTab === "transferred") {
    renderReportVirtualWindow();
  }
});

// =========================================================================
// 2. التقارير (HTML + SVG Speed History + CSV + نافذة التقرير)
// =========================================================================
function getStatusLabel(status) {
  const dict = i18n[settings.lang] || i18n.ar;
  if (status === "done") return dict.statusDone;
  if (status === "skipped") return dict.statusSkipped;
  if (status === "error") return dict.statusError;
  return dict.statusPending;
}

function generateHtmlReport() {
  return buildHtmlReport({ lang: settings.lang, lastRunItems, lastRunStats, errorLogs, conflictLogs });
}

function generateCsvReport() {
  return buildCsvReport({ lang: settings.lang, lastRunItems, errorLogs, conflictLogs });
}

function updateReportBadge() {
  const issues = errorLogs.length + conflictLogs.length;
  reportIssuesDot.textContent = String(issues);
  reportIssuesDot.classList.toggle("hidden", issues === 0);
  document.getElementById("badge-tr-count").textContent = String(lastRunItems.length);
  document.getElementById("badge-err-count").textContent = String(errorLogs.length);
  document.getElementById("badge-conf-count").textContent = String(conflictLogs.length);
  document.getElementById("btn-retry-failed").classList.toggle("hidden", errorLogs.length === 0 || isTransferring);
}

function rebuildReportTransferredRows() {
  const q = repSearchQuery;
  const filtered = lastRunItems.filter(it => {
    if (repStatusFilter !== "all" && it.status !== repStatusFilter) return false;
    if (q) {
      return it.name.toLowerCase().includes(q)
        || it.src_path.toLowerCase().includes(q)
        || it.dest_path.toLowerCase().includes(q);
    }
    return true;
  });

  repVisibleRows = [];
  if (!filtered.length) {
    renderReportVirtualWindow();
    return;
  }

  if (!repTreeMode) {
    for (const item of filtered) {
      repVisibleRows.push({ type: "file", item, depth: 0 });
    }
  } else {
    const root = { children: new Map(), files: [] };
    for (const item of filtered) {
      const parts = (item.rel_path || item.name).split("/");
      let curr = root, acc = "";
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        acc = acc ? `${acc}/${part}` : part;
        if (!curr.children.has(part)) {
          curr.children.set(part, { name: part, path: acc, children: new Map(), files: [], size: 0, count: 0, sampleSrc: "", sampleDst: "" });
        }
        curr = curr.children.get(part);
        curr.size += item.size || 0;
        curr.count += 1;
        if (!curr.sampleSrc) {
          const suffix = (item.rel_path || "").slice(acc.length).replace(/\//g, "\\");
          curr.sampleSrc = suffix && item.src_path.endsWith(suffix) ? item.src_path.slice(0, item.src_path.length - suffix.length) : getParentDir(item.src_path);
          curr.sampleDst = suffix && item.dest_path.endsWith(suffix) ? item.dest_path.slice(0, item.dest_path.length - suffix.length) : getParentDir(item.dest_path);
        }
      }
      curr.files.push(item);
    }
    function walk(node, depth) {
      for (const folder of node.children.values()) {
        const isCollapsed = !q && repCollapsedFolders.has(folder.path);
        repVisibleRows.push({ type: "folder", folder, depth, isCollapsed });
        if (!isCollapsed) walk(folder, depth + 1);
      }
      for (const item of node.files) {
        repVisibleRows.push({ type: "file", item, depth });
      }
    }
    walk(root, 0);
  }
  renderReportVirtualWindow();
}

function renderReportVirtualWindow() {
  const dict = i18n[settings.lang] || i18n.ar;
  if (!repVisibleRows.length) {
    trLogTbody.innerHTML = `<tr><td colspan="5" class="report-empty">${dict.noTransferred}</td></tr>`;
    return;
  }
  const scrollTop = repTrWrap.scrollTop;
  const viewH = repTrWrap.clientHeight || 300;
  const startIdx = Math.max(0, Math.floor(scrollTop / REP_ROW_HEIGHT) - 10);
  const endIdx = Math.min(repVisibleRows.length, Math.ceil((scrollTop + viewH) / REP_ROW_HEIGHT) + 10);

  const htmlParts = [];
  if (startIdx > 0) {
    htmlParts.push(`<tr class="v-spacer" style="height:${startIdx * REP_ROW_HEIGHT}px;"><td colspan="5"></td></tr>`);
  }
  for (let i = startIdx; i < endIdx; i++) {
    const r = repVisibleRows[i];
    if (r.type === "folder") {
      const f = r.folder;
      htmlParts.push(`
        <tr class="folder-row">
          <td title="${escapeHtml(f.name)}"><div class="tree-cell" style="padding-inline-start:${r.depth * 14}px;">
            <button class="chevron-btn" data-rep-toggle="${escapeHtml(f.path)}">${r.isCollapsed ? ICONS.chevSide : ICONS.chevDown}</button>
            ${ICONS.folder}<span>${escapeHtml(f.name)}</span>
            <span class="muted-text" style="font-size:0.68rem;">(${f.count})</span>
          </div></td>
          <td class="path-cell" title="${escapeHtml(f.sampleSrc)}">${escapeHtml(f.sampleSrc || "—")}</td>
          <td class="path-cell" title="${escapeHtml(f.sampleDst)}">${escapeHtml(f.sampleDst || "—")}</td>
          <td class="nowrap-cell">${formatBytes(f.size)}</td>
          <td class="nowrap-cell">—</td>
        </tr>`);
    } else {
      const it = r.item;
      const ic = it.status === "done" ? ICONS.done : (it.status === "error" ? ICONS.errored : (it.status === "skipped" ? ICONS.skipped : (it.is_dir ? ICONS.folder : ICONS.file)));
      const pad = repTreeMode ? (r.depth * 14 + 16) : 0;
      htmlParts.push(`
        <tr>
          <td title="${escapeHtml(it.name)}"><div class="tree-cell" style="padding-inline-start:${pad}px;">${ic}<span>${escapeHtml(it.name)}</span></div></td>
          <td class="path-cell" title="${escapeHtml(it.src_path)}">${escapeHtml(it.src_path)}</td>
          <td class="path-cell" title="${escapeHtml(it.dest_path)}">${escapeHtml(it.dest_path)}</td>
          <td class="nowrap-cell">${it.is_dir ? "—" : formatBytes(it.size)}</td>
          <td class="nowrap-cell"><span class="decision-pill dec-${escapeHtml(it.status)}">${escapeHtml(getStatusLabel(it.status))}</span></td>
        </tr>`);
    }
  }
  const rem = repVisibleRows.length - endIdx;
  if (rem > 0) {
    htmlParts.push(`<tr class="v-spacer" style="height:${rem * REP_ROW_HEIGHT}px;"><td colspan="5"></td></tr>`);
  }
  trLogTbody.innerHTML = htmlParts.join("");
}

repTrWrap.addEventListener("scroll", () => {
  if (repScrollRaf !== null) return;
  repScrollRaf = requestAnimationFrame(() => {
    repScrollRaf = null;
    renderReportVirtualWindow();
  });
});

trLogTbody.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-rep-toggle]");
  if (!btn) return;
  const p = btn.dataset.repToggle;
  if (repCollapsedFolders.has(p)) repCollapsedFolders.delete(p);
  else repCollapsedFolders.add(p);
  rebuildReportTransferredRows();
});

document.getElementById("rep-tree-chk").addEventListener("change", (e) => {
  repTreeMode = e.target.checked;
  repTrWrap.scrollTop = 0;
  rebuildReportTransferredRows();
});
document.getElementById("rep-status-filter").addEventListener("change", (e) => {
  repStatusFilter = e.target.value;
  repTrWrap.scrollTop = 0;
  rebuildReportTransferredRows();
});
document.getElementById("rep-search-input").addEventListener("input", (e) => {
  repSearchQuery = e.target.value.trim().toLowerCase();
  repTrWrap.scrollTop = 0;
  rebuildReportTransferredRows();
});

function renderReportModal() {
  const dict = i18n[settings.lang];
  updateReportBadge();
  document.getElementById("err-log-tbody").innerHTML = errorLogs.length
    ? errorLogs.map(e => `<tr><td class="nowrap-cell">${escapeHtml(formatClock(e.timestamp_ms, settings.lang))}</td><td><strong>${escapeHtml(e.file_name)}</strong></td><td class="nowrap-cell">${escapeHtml(formatBytes(e.size))}</td><td class="path-cell">${escapeHtml(e.src_path)}</td><td class="path-cell">${escapeHtml(e.dst_path)}</td><td class="danger-text-inline">${escapeHtml(e.error_msg)}</td></tr>`).join("")
    : `<tr><td colspan="6" class="report-empty">${dict.noErrors}</td></tr>`;
  document.getElementById("conf-log-tbody").innerHTML = conflictLogs.length
    ? conflictLogs.map(c => `<tr><td class="nowrap-cell">${escapeHtml(formatClock(c.timestamp_ms, settings.lang))}</td><td>${c.is_dir ? "📁" : "📄"} <strong>${escapeHtml(c.file_name)}</strong></td><td class="nowrap-cell">${(c.is_dir && !c.size) ? "—" : escapeHtml(formatBytes(c.size))}</td><td class="nowrap-cell"><span class="decision-pill dec-${escapeHtml(c.action)}">${escapeHtml(c.action)}</span></td><td class="path-cell">${escapeHtml(c.src_path)}</td><td class="path-cell">${escapeHtml(c.dst_path)}</td></tr>`).join("")
    : `<tr><td colspan="6" class="report-empty">${dict.noConflicts}</td></tr>`;

  document.getElementById("tab-transferred").classList.toggle("active", activeReportTab === "transferred");
  document.getElementById("tab-errors").classList.toggle("active", activeReportTab === "errors");
  document.getElementById("tab-conflicts").classList.toggle("active", activeReportTab === "conflicts");
  document.getElementById("pane-transferred").classList.toggle("hidden", activeReportTab !== "transferred");
  document.getElementById("pane-errors").classList.toggle("hidden", activeReportTab !== "errors");
  document.getElementById("pane-conflicts").classList.toggle("hidden", activeReportTab !== "conflicts");

  if (activeReportTab === "transferred") {
    rebuildReportTransferredRows();
  }
}

function openReportModal(defaultTab = null) {
  activeReportTab = defaultTab || (errorLogs.length > 0 ? "errors" : (conflictLogs.length > 0 ? "conflicts" : "transferred"));
  renderReportModal();
  reportModal.classList.remove("hidden");
  if (activeReportTab === "transferred") {
    requestAnimationFrame(renderReportVirtualWindow);
  }
}

document.getElementById("tab-transferred").addEventListener("click", () => { activeReportTab = "transferred"; renderReportModal(); });
document.getElementById("tab-errors").addEventListener("click", () => { activeReportTab = "errors"; renderReportModal(); });
document.getElementById("tab-conflicts").addEventListener("click", () => { activeReportTab = "conflicts"; renderReportModal(); });
document.getElementById("btn-open-report").addEventListener("click", () => openReportModal());
document.getElementById("btn-done-report").addEventListener("click", () => { doneModal.classList.add("hidden"); openReportModal(); });
document.getElementById("btn-report-close").addEventListener("click", () => reportModal.classList.add("hidden"));
document.getElementById("btn-report-open-folder").addEventListener("click", () => invoke("open_logs_folder", { customFolder: settings.reportDir || null }));

document.getElementById("btn-open-html-direct").addEventListener("click", async () => {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  try {
    const savedPath = await invoke("open_html_report", {
      folder: settings.reportDir || null,
      filename: `Velox_Report_${stamp}.html`,
      content: generateHtmlReport()
    });
    if (lastRunHistoryId && savedPath) {
      try { await invoke("update_history_report_path", { id: lastRunHistoryId, reportPath: savedPath }); } catch (_) {}
    }
  } catch (err) {
    alert(err);
  }
});

document.getElementById("btn-export-html").addEventListener("click", async () => {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const path = await save({ filters: [{ name: "HTML Report", extensions: ["html"] }], defaultPath: `Velox_Report_${stamp}.html` });
  if (path) await invoke("save_text_file", { path, content: generateHtmlReport() });
});
document.getElementById("btn-export-csv").addEventListener("click", async () => {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const path = await save({ filters: [{ name: "CSV Log", extensions: ["csv"] }], defaultPath: `Velox_Log_${stamp}.csv` });
  if (path) await invoke("save_text_file", { path, content: generateCsvReport() });
});
document.getElementById("btn-retry-failed").addEventListener("click", () => {
  if (isTransferring || !errorLogs.length) return;
  const failedSet = new Set(errorLogs.map(e => e.id));
  scannedItems.forEach(i => { i.checked = failedSet.has(i.id); });
  reportModal.classList.add("hidden");
  updateSummary(); renderView(); handleStartTransfer();
});

// =========================================================================
// 3. عن البرنامج (About) + الإعدادات + System Tray + Ctrl+V + Startup
// =========================================================================
document.getElementById("btn-about").addEventListener("click", () => aboutModal.classList.remove("hidden"));
document.getElementById("btn-about-close").addEventListener("click", () => aboutModal.classList.add("hidden"));
document.getElementById("btn-about-github").addEventListener("click", () => invoke("open_external_url", { url: "https://github.com/workaroundeasy" }));
document.getElementById("btn-about-facebook").addEventListener("click", () => invoke("open_external_url", { url: "https://www.facebook.com/workaroundeasy/" }));

async function refreshIntegrationStatus() {
  try {
    integrationInfo = await invoke("get_integration_status");
    document.getElementById("set-startup-chk").checked = integrationInfo.startup_enabled;
    document.getElementById("set-shell-chk").checked = integrationInfo.shell_enabled;
  } catch (_) {}
}

function applySettingsUI() {
  document.documentElement.setAttribute("data-theme", settings.theme);
  document.getElementById("pulse-bar-wrap").classList.toggle("hidden", !settings.pulseBar);
  document.getElementById("classic-bar-wrap").classList.toggle("hidden", settings.pulseBar);
  document.getElementById("cmp-pulse-wrap").classList.toggle("hidden", !settings.pulseBar);
  document.getElementById("cmp-classic-wrap").classList.toggle("hidden", settings.pulseBar);

  document.getElementById("set-lang-select").value = settings.lang;
  document.getElementById("set-theme-select").value = settings.theme;
  document.getElementById("set-pulse-chk").checked = settings.pulseBar;
  document.getElementById("set-sound-chk").checked = settings.soundOnDone;
  document.getElementById("set-done-chk").checked = settings.showDoneOverlay;
  document.getElementById("done-show-always-chk").checked = settings.showDoneOverlay;
  document.getElementById("set-tray-chk").checked = settings.closeToTray;
  document.getElementById("set-paste-chk").checked = settings.interceptPaste;
  document.getElementById("set-safe-flush-chk").checked = settings.safeFlush;
  document.getElementById("set-report-auto-select").value = settings.autoReport;
  document.getElementById("set-report-dir-input").value = settings.reportDir;
  drawActivePulseCanvas();
}

document.getElementById("btn-settings").addEventListener("click", async () => {
  applySettingsUI();
  await refreshIntegrationStatus();
  settingsModal.classList.remove("hidden");
});
document.getElementById("btn-settings-close").addEventListener("click", () => settingsModal.classList.add("hidden"));
document.getElementById("set-lang-select").addEventListener("change", (e) => { settings.lang = e.target.value; saveSettings(); applyLanguage(); });
document.getElementById("set-theme-select").addEventListener("change", (e) => { settings.theme = e.target.value; saveSettings(); applySettingsUI(); });
document.getElementById("set-pulse-chk").addEventListener("change", (e) => { settings.pulseBar = e.target.checked; saveSettings(); applySettingsUI(); });
document.getElementById("set-sound-chk").addEventListener("change", (e) => { settings.soundOnDone = e.target.checked; saveSettings(); });
document.getElementById("set-done-chk").addEventListener("change", (e) => {
  settings.showDoneOverlay = e.target.checked;
  document.getElementById("done-show-always-chk").checked = settings.showDoneOverlay;
  saveSettings();
});
document.getElementById("done-show-always-chk").addEventListener("change", (e) => {
  settings.showDoneOverlay = e.target.checked;
  document.getElementById("set-done-chk").checked = settings.showDoneOverlay;
  saveSettings();
});
document.getElementById("set-tray-chk").addEventListener("change", (e) => {
  settings.closeToTray = e.target.checked;
  saveSettings();
  syncBackgroundOptions();
});
document.getElementById("set-paste-chk").addEventListener("change", (e) => {
  settings.interceptPaste = e.target.checked;
  saveSettings();
  syncBackgroundOptions();
});
document.getElementById("set-safe-flush-chk").addEventListener("change", (e) => {
  settings.safeFlush = e.target.checked;
  saveSettings();
});
document.getElementById("set-report-auto-select").addEventListener("change", (e) => { settings.autoReport = e.target.value; saveSettings(); });
document.getElementById("btn-open-logs-dir").addEventListener("click", () => invoke("open_logs_folder", { customFolder: settings.reportDir || null }));
document.getElementById("btn-report-dir-browse").addEventListener("click", async () => {
  const dir = await open({ directory: true });
  if (dir) { settings.reportDir = dir; saveSettings(); applySettingsUI(); }
});
document.getElementById("btn-report-dir-clear").addEventListener("click", () => { settings.reportDir = ""; saveSettings(); applySettingsUI(); });
document.getElementById("btn-test-sound").addEventListener("click", playCompletionChime);
document.getElementById("btn-done-ok").addEventListener("click", () => doneModal.classList.add("hidden"));
document.getElementById("btn-done-clear").addEventListener("click", () => {
  doneModal.classList.add("hidden");
  clearWorkspace(false);
});
document.getElementById("btn-done-close").addEventListener("click", () => {
  doneModal.classList.add("hidden");
  invoke("win_close");
});

document.getElementById("set-startup-chk").addEventListener("change", async (e) => {
  if (e.target.checked) {
    e.target.checked = false;
    await refreshIntegrationStatus();
    document.getElementById("startup-exe-path").textContent = integrationInfo.appdata_exe;
    document.getElementById("startup-logs-path").textContent = integrationInfo.logs_dir;
    startupModal.classList.remove("hidden");
  } else {
    try { await invoke("disable_startup"); } catch (err) { alert(err); }
    await refreshIntegrationStatus();
  }
});

document.getElementById("btn-startup-confirm").addEventListener("click", async () => {
  startupModal.classList.add("hidden");
  try {
    await invoke("enable_startup_appdata");
    if (document.getElementById("set-shell-chk").checked) {
      await invoke("set_windows_integration", { enable: true });
    }
  } catch (err) { alert(err); }
  await refreshIntegrationStatus();
});
document.getElementById("btn-startup-cancel").addEventListener("click", () => startupModal.classList.add("hidden"));

document.getElementById("set-shell-chk").addEventListener("change", async (e) => {
  try { await invoke("set_windows_integration", { enable: e.target.checked }); } catch (err) { alert(err); }
  await refreshIntegrationStatus();
});

// استقبال حدث اعتراض Ctrl+V من Windows Explorer
listen("clipboard-paste-transfer", async (event) => {
  const { paths, destination, is_move } = event.payload || {};
  if (!paths || !paths.length) return;

  scanLoader.classList.remove("hidden");
  try {
    const newlyScanned = await invoke("scan_paths", { paths, ...getScanFilterPayload() });
    if (!newlyScanned.length) return;

    if (isTransferring) {
      await commitAddedItems(newlyScanned, destination || null);
      return;
    }

    scannedItems = newlyScanned.map(f => ({ ...f, custom_dest: null, checked: true }));
    completedIds.clear(); skippedIds.clear(); erroredIds.clear(); selectedIds.clear();
    collapsedFolders = getAllFolderPaths(scannedItems);
    if (destination) {
      destinationPath = destination;
      destInput.value = destination;
    }
    setSelectedMode(is_move ? "move" : "copy", false);

    updateSummary();
    renderView();
    await verifyDestinationSpace(false);

    if (destination) {
      handleStartTransfer();
    }
  } finally {
    scanLoader.classList.add("hidden");
  }
});

// استقبال ملفات/مجلدات من كليك يمين Explorer عبر Named Pipe (تُحمَّل فقط بدون بدء نقل تلقائي)
async function handleExternalPaths(paths) {
  if (!paths || !paths.length) return;
  const veloxFile = paths.find(a => a.toLowerCase().endsWith(".velox"));
  if (veloxFile && !isTransferring) {
    try {
      const preset = await invoke("load_velox_file", { path: veloxFile });
      if (!preset.name) preset.name = getBaseName(veloxFile);
      commitPreset(preset, false, "saved");
    } catch (_) {}
    return;
  }
  scanLoader.classList.remove("hidden");
  try {
    const newlyScanned = await invoke("scan_paths", { paths, ...getScanFilterPayload() });
    if (!newlyScanned.length) return;
    const existingSrcs = new Set(scannedItems.map(i => i.src_path.toLowerCase()));
    const fresh = newlyScanned.filter(i => !existingSrcs.has(i.src_path.toLowerCase()));
    if (!fresh.length) return;
    const ready = fresh.map(f => ({ ...f, custom_dest: null, checked: true }));
    scannedItems.push(...ready);
    collapseFoldersForItems(ready);
    if (isTransferring) {
      await invoke("enqueue_items", { items: ready.map(stripUiFields) });
    }
    updateSummary();
    renderView();
    if (!isTransferring) await verifyDestinationSpace(false);
  } finally {
    scanLoader.classList.add("hidden");
  }
}

listen("external-paths-received", (event) => {
  handleExternalPaths(event.payload || []);
});

// الوضع المصغر
async function toggleCompactMode(enable) {
  isCompactMode = enable;
  fullView.classList.toggle("hidden", enable);
  compactView.classList.toggle("hidden", !enable);
  if (!enable) { isAlwaysOnTop = false; document.getElementById("btn-pin-top").classList.remove("pin-active"); }
  try { await invoke("set_compact_window", { compact: enable }); } catch (_) {}
  requestAnimationFrame(() => { drawActivePulseCanvas(); if (!enable) updateModeSlider(true); });
}
document.getElementById("btn-compact-enter").addEventListener("click", () => toggleCompactMode(true));
document.getElementById("btn-compact-exit").addEventListener("click", () => toggleCompactMode(false));
document.getElementById("btn-pin-top").addEventListener("click", async () => {
  isAlwaysOnTop = !isAlwaysOnTop;
  document.getElementById("btn-pin-top").classList.toggle("pin-active", isAlwaysOnTop);
  try { await invoke("set_always_on_top", { onTop: isAlwaysOnTop }); } catch (_) {}
});

function stripUiFields(item) { const { checked, ...rest } = item; return rest; }
function isItemLocked(id) {
  return isTransferring && (id === activeFileId || completedIds.has(id) || skippedIds.has(id) || erroredIds.has(id));
}

function initColumnResizers() {
  const cols = document.querySelectorAll("#files-table colgroup col");
  document.querySelectorAll(".col-resizer").forEach(handle => {
    handle.addEventListener("click", (e) => e.stopPropagation());
    handle.addEventListener("mousedown", (e) => {
      e.preventDefault(); e.stopPropagation();
      const col = cols[parseInt(handle.dataset.colIdx, 10)];
      if (!col) return;
      const startX = e.clientX;
      const startWidth = handle.parentElement.getBoundingClientRect().width;
      const isRtl = document.documentElement.dir === "rtl";
      handle.classList.add("resizing");
      function onMove(ev) {
        const delta = isRtl ? (startX - ev.clientX) : (ev.clientX - startX);
        col.style.width = `${Math.max(55, Math.round(startWidth + delta))}px`;
      }
      function onUp() {
        handle.classList.remove("resizing");
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        try {
          const widths = Array.from(cols).map(c => c.style.width || "");
          localStorage.setItem("velox_col_widths", JSON.stringify(widths));
        } catch (_) {}
      }
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  });
}

function initPointerReorder() {
  let dragId = null, dragRow = null, targetRow = null, insertAfter = false;
  tbody.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest(".drag-handle");
    if (!handle || isTreeView || (isTransferring && !isPausedState)) return;
    const tr = handle.closest("tr[data-row-type='file']");
    if (!tr || isItemLocked(tr.dataset.id)) return;
    e.preventDefault(); e.stopPropagation();
    dragId = tr.dataset.id; dragRow = tr;
    tr.classList.add("dragging-row");
    document.body.style.cursor = "grabbing";
    function onMove(ev) {
      if (targetRow) { targetRow.classList.remove("drag-target-top", "drag-target-bottom"); targetRow = null; }
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const overTr = el ? el.closest("tr[data-row-type='file']") : null;
      if (overTr && overTr !== dragRow && !isItemLocked(overTr.dataset.id)) {
        const rect = overTr.getBoundingClientRect();
        insertAfter = ev.clientY > rect.top + rect.height / 2;
        targetRow = overTr;
        targetRow.classList.add(insertAfter ? "drag-target-bottom" : "drag-target-top");
      }
    }
    async function onUp() {
      document.body.style.cursor = "";
      if (dragRow) dragRow.classList.remove("dragging-row");
      if (targetRow) {
        targetRow.classList.remove("drag-target-top", "drag-target-bottom");
        const targetId = targetRow.dataset.id;
        const fromIdx = scannedItems.findIndex(i => i.id === dragId);
        let toIdx = scannedItems.findIndex(i => i.id === targetId);
        if (fromIdx > -1 && toIdx > -1 && fromIdx !== toIdx) {
          const [moved] = scannedItems.splice(fromIdx, 1);
          toIdx = scannedItems.findIndex(i => i.id === targetId);
          if (insertAfter) toIdx += 1;
          scannedItems.splice(toIdx, 0, moved);
          sortState = { key: null, dir: 1 };
          updateSortIndicators(); renderView();
          if (isTransferring && isPausedState) {
            const orderedIds = scannedItems
              .filter(i => i.checked && !isItemLocked(i.id))
              .map(i => i.id);
            try { await invoke("reorder_queue_items", { orderedIds }); } catch (_) {}
          }
        }
      }
      dragId = null; dragRow = null; targetRow = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });
}

filterSelect.addEventListener("change", () => { filterMode = filterSelect.value; renderView(); });
searchInput.addEventListener("input", () => {
  const val = searchInput.value.trim().toLowerCase();
  btnSearchClear.classList.toggle("hidden", !val);
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    searchQuery = val;
    tableWrap.scrollTop = 0;
    renderView();
  }, 110);
});
btnSearchClear.addEventListener("click", () => { searchInput.value = ""; searchQuery = ""; btnSearchClear.classList.add("hidden"); renderView(); });
chkAutoFollow.addEventListener("change", () => { isAutoFollow = chkAutoFollow.checked; localStorage.setItem("velox_auto_follow", String(isAutoFollow)); });

function getFolderSourcePath(folder) {
  const sample = folder.allFiles[0];
  if (!sample) return "—";
  const relSuffix = sample.rel_path.slice(folder.path.length).replace(/\//g, "\\");
  if (relSuffix && sample.src_path.endsWith(relSuffix)) {
    return sample.src_path.slice(0, sample.src_path.length - relSuffix.length);
  }
  return getParentDir(sample.src_path);
}
function getEffectiveDestBase(item) { return item.custom_dest || destinationPath || ""; }
function computeDest(relPath, customBase = null) {
  const base = customBase || destinationPath;
  if (!base) return "—";
  return `${base.replace(/[\\/]+$/, "")}\\${relPath.replace(/\//g, "\\")}`;
}

function getSelectedMode() {
  return document.querySelector('input[name="mode"]:checked')?.value || "copy";
}

async function verifyDestinationSpace(showModalOnShortfall = true) {
  const mode = getSelectedMode();
  const isMove = mode === "move";
  const isStructure = mode === "structure";
  if (destinationPath) {
    try {
      const info = await invoke("check_disk_space", { path: destinationPath });
      lastDestFreeBytes = info.free_bytes;
      const defVol = getVolumeRoot(destinationPath);
      const reqOnDefVol = isStructure
        ? 0
        : scannedItems
            .filter(i => i.checked && !i.is_dir)
            .filter(i => {
              const eff = getEffectiveDestBase(i);
              if (!eff || getVolumeRoot(eff) !== defVol) return false;
              return !(isMove && defVol && getVolumeRoot(i.src_path) === defVol);
            })
            .reduce((acc, i) => acc + i.size, 0);
      destFreeBadge.textContent = i18n[settings.lang].freeLabel(formatBytes(lastDestFreeBytes));
      destFreeBadge.classList.toggle("low", reqOnDefVol > lastDestFreeBytes);
      destFreeBadge.classList.remove("hidden");
    } catch (_) { destFreeBadge.classList.add("hidden"); lastDestFreeBytes = null; }
  } else { destFreeBadge.classList.add("hidden"); lastDestFreeBytes = null; }

  if (!showModalOnShortfall || isTransferring || isStructure) return;
  const volMap = new Map();
  for (const item of scannedItems) {
    if (!item.checked || item.is_dir) continue;
    const eff = getEffectiveDestBase(item);
    if (!eff) continue;
    const vol = getVolumeRoot(eff) || eff.toLowerCase();
    if (isMove && getVolumeRoot(item.src_path) === vol) continue;
    if (!volMap.has(vol)) volMap.set(vol, { samplePath: eff, reqBytes: 0 });
    volMap.get(vol).reqBytes += item.size;
  }
  for (const [volKey, data] of volMap.entries()) {
    try {
      const info = await invoke("check_disk_space", { path: data.samplePath });
      if (data.reqBytes > info.free_bytes) {
        spaceShortfallInfo = { volKey, destPath: data.samplePath, freeBytes: info.free_bytes };
        document.getElementById("space-target-path").textContent = data.samplePath;
        document.getElementById("space-req-val").textContent = formatBytes(data.reqBytes);
        document.getElementById("space-avail-val").textContent = formatBytes(info.free_bytes);
        document.getElementById("space-short-val").textContent = formatBytes(data.reqBytes - info.free_bytes);
        spaceModal.classList.remove("hidden");
        return;
      }
    } catch (_) {}
  }
}

document.getElementById("btn-space-autofit").addEventListener("click", () => {
  if (spaceShortfallInfo) {
    const { volKey, freeBytes } = spaceShortfallInfo;
    const isMove = document.querySelector('input[name="mode"]:checked').value === "move";
    let used = 0;
    for (const item of sortList(scannedItems)) {
      if (!item.checked || item.is_dir) continue;
      const eff = getEffectiveDestBase(item);
      if ((getVolumeRoot(eff) || eff.toLowerCase()) !== volKey) continue;
      const sameVolMove = isMove && getVolumeRoot(item.src_path) === volKey;
      if (sameVolMove || used + item.size <= freeBytes) { if (!sameVolMove) used += item.size; }
      else item.checked = false;
    }
    updateSummary(); renderView(); verifyDestinationSpace(false);
  }
  spaceModal.classList.add("hidden");
});
document.getElementById("btn-space-change").addEventListener("click", async () => {
  spaceModal.classList.add("hidden");
  const dir = await open({ directory: true });
  if (dir) {
    if (spaceShortfallInfo && spaceShortfallInfo.destPath !== destinationPath) {
      scannedItems.forEach(i => { if (i.custom_dest === spaceShortfallInfo.destPath) i.custom_dest = dir; });
    } else { destinationPath = dir; destInput.value = dir; }
    renderView(); await verifyDestinationSpace(true);
  }
});
document.getElementById("btn-space-continue").addEventListener("click", () => spaceModal.classList.add("hidden"));
document.getElementById("btn-space-cancel").addEventListener("click", () => spaceModal.classList.add("hidden"));
document.querySelectorAll('input[name="mode"]').forEach(r => r.addEventListener("change", () => { updateModeSlider(false); verifyDestinationSpace(false); }));

function applyLanguage() {
  const dict = i18n[settings.lang] || i18n.ar;
  document.documentElement.lang = settings.lang;
  document.documentElement.dir = dict.dir || "ltr";
  document.querySelectorAll("[data-i18n]").forEach(el => {
    const key = el.getAttribute("data-i18n");
    if (dict[key]) el.textContent = dict[key];
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach(el => {
    const key = el.getAttribute("data-i18n-placeholder");
    if (dict[key]) el.placeholder = dict[key];
  });
  updatePauseButtonUI(isPausedState);
  if (lastDestFreeBytes !== null) destFreeBadge.textContent = dict.freeLabel(formatBytes(lastDestFreeBytes));
  updateSummary(); renderView();
  requestAnimationFrame(() => updateModeSlider(true));
}

function updateSummary() {
  const dict = i18n[settings.lang];
  if (!scannedItems.length) {
    scanSummary.textContent = dict.dropHint;
    chkSelectAll.checked = false; chkSelectAll.indeterminate = false;
    emptyState.classList.remove("hidden");
    return;
  }
  emptyState.classList.add("hidden");
  const selected = scannedItems.filter(i => i.checked);
  const totalSize = selected.reduce((acc, item) => acc + item.size, 0);
  scanSummary.textContent = dict.summary(selected.length, scannedItems.length, formatBytes(totalSize));
  chkSelectAll.checked = selected.length === scannedItems.length;
  chkSelectAll.indeterminate = selected.length > 0 && selected.length < scannedItems.length;
}

function getFilteredItems() {
  return scannedItems.filter(i => {
    if (filterMode === "checked" && !i.checked) return false;
    if (filterMode === "unchecked" && i.checked) return false;
    if (searchQuery) {
      const m = i.name.toLowerCase().includes(searchQuery) || i.src_path.toLowerCase().includes(searchQuery) ||
                i.rel_path.toLowerCase().includes(searchQuery) || (i.custom_dest && i.custom_dest.toLowerCase().includes(searchQuery));
      if (!m) return false;
    }
    return true;
  });
}

function buildTree(items) {
  const root = { children: new Map(), files: [] };
  for (const item of items) {
    const parts = item.rel_path.split("/");
    let curr = root, pathAcc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      pathAcc = pathAcc ? `${pathAcc}/${part}` : part;
      if (!curr.children.has(part)) curr.children.set(part, { name: part, path: pathAcc, children: new Map(), files: [], allFiles: [] });
      curr = curr.children.get(part);
      curr.allFiles.push(item);
    }
    curr.files.push(item);
  }
  return root;
}

function sortList(arr) {
  if (!sortState.key) return arr;
  return [...arr].sort((a, b) => {
    const k = sortState.key;
    if (k === "name") return a.name.localeCompare(b.name) * sortState.dir;
    if (k === "src_path") return a.src_path.localeCompare(b.src_path) * sortState.dir;
    if (k === "dest") return computeDest(a.rel_path, a.custom_dest).localeCompare(computeDest(b.rel_path, b.custom_dest)) * sortState.dir;
    return (a[k] - b[k]) * sortState.dir;
  });
}

function renderFileRowHtml(item, depthPadding, draggable, rowIdx) {
  const isDone = completedIds.has(item.id), isSkipped = skippedIds.has(item.id), isErrored = erroredIds.has(item.id);
  const isActive = item.id === activeFileId, isSelected = selectedIds.has(item.id), locked = isItemLocked(item.id);
  const stateCls = isDone ? "done" : (isErrored ? "errored" : (isSkipped ? "skipped" : (isActive ? "active" : "")));
  const baseIcon = item.is_dir ? ICONS.folder : ICONS.file;
  const statusIcon = isDone ? ICONS.done : (isErrored ? ICONS.errored : (isSkipped ? ICONS.skipped : (isActive ? ICONS.active : baseIcon)));
  const srcDir = item.is_dir ? item.src_path : getParentDir(item.src_path);
  const dstFull = computeDest(item.rel_path, item.custom_dest);
  const hasCustom = !!item.custom_dest;
  const emptyTag = item.is_dir ? `<span class="empty-tag">${i18n[settings.lang].emptyDirTag}</span>` : "";

  return `
    <tr class="${`${stateCls} ${isSelected ? "row-selected" : ""}`.trim()}" data-id="${item.id}" data-row-type="file" data-row-idx="${rowIdx}">
      <td style="text-align:center;"><input type="checkbox" class="file-chk" data-id="${item.id}" ${item.checked ? "checked" : ""} ${locked ? "disabled" : ""}/></td>
      <td>${(draggable && !locked && (!isTransferring || isPausedState)) ? `<span class="drag-handle">${ICONS.drag}</span>` : ""}</td>
      <td title="${escapeHtml(item.name)}"><div class="tree-cell" style="padding-inline-start:${depthPadding}px;">${statusIcon}<span>${escapeHtml(item.name)}</span>${emptyTag}</div></td>
      <td class="path-cell" title="${escapeHtml(item.src_path)}">${escapeHtml(srcDir)}</td>
      <td class="path-cell ${hasCustom ? "custom-dest-cell" : ""}" title="${escapeHtml(dstFull)}">${hasCustom ? '<span class="custom-pin"></span>' : ""}${escapeHtml(dstFull)}</td>
      <td>${item.is_dir ? "—" : formatBytes(item.size)}</td>
      <td>${formatDate(item.modified_ms, settings.lang)}</td>
    </tr>`;
}

function renderFolderRowHtml(r, rowIdx) {
  const allSelected = r.childIds.length > 0 && r.childIds.every(id => selectedIds.has(id));
  const sizeTitle = r.allChecked
    ? formatBytes(r.folderSize)
    : `${formatBytes(r.checkedSize)} / ${formatBytes(r.folderSize)}`;
  const sizeCellHtml = r.allChecked
    ? formatBytes(r.folderSize)
    : `<span class="${r.someChecked ? "teal-text" : "muted-text"}">${formatBytes(r.checkedSize)}</span> <span class="muted-text" style="font-size:0.65rem;">/ ${formatBytes(r.folderSize)}</span>`;
  return `
    <tr class="folder-row ${allSelected ? "row-selected" : ""}" data-folder="${escapeHtml(r.path)}" data-row-type="folder" data-row-idx="${rowIdx}">
      <td style="text-align:center;"><input type="checkbox" class="folder-chk" data-row-idx="${rowIdx}" ${r.allChecked ? "checked" : ""} data-indeterminate="${r.someChecked}" ${r.allLocked ? "disabled" : ""}/></td>
      <td></td>
      <td title="${escapeHtml(r.name)}"><div class="tree-cell" style="padding-inline-start:${r.depth * 14}px;">
        <button class="chevron-btn" data-toggle-folder="${escapeHtml(r.path)}">${r.isCollapsed ? ICONS.chevSide : ICONS.chevDown}</button>
        ${ICONS.folder}<span>${escapeHtml(r.name)}</span>
        <span class="muted-text" style="font-size:0.68rem;">(${r.count})</span>
      </div></td>
      <td class="path-cell" title="${escapeHtml(r.folderSrc)}">${escapeHtml(r.folderSrc)}</td>
      <td class="path-cell ${r.isCustomFolder ? "custom-dest-cell" : ""}" title="${escapeHtml(r.folderDestText)}">${r.isCustomFolder ? '<span class="custom-pin"></span>' : ""}${escapeHtml(r.folderDestText)}</td>
      <td title="${escapeHtml(sizeTitle)}">${sizeCellHtml}</td>
      <td>${formatDate(r.folderModifiedMs, settings.lang)}</td>
    </tr>`;
}

function renderVirtualWindow() {
  const total = visibleRows.length;
  if (!total) {
    tbody.innerHTML = "";
    return;
  }
  const scrollTop = tableWrap.scrollTop;
  const viewH = tableWrap.clientHeight || 420;
  const overscan = 14;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - overscan);
  const endIdx = Math.min(total, Math.ceil((scrollTop + viewH) / ROW_HEIGHT) + overscan);

  const parts = [];
  if (startIdx > 0) {
    parts.push(`<tr class="v-spacer" style="height:${startIdx * ROW_HEIGHT}px;"><td colspan="7"></td></tr>`);
  }
  for (let i = startIdx; i < endIdx; i++) {
    const r = visibleRows[i];
    if (r.type === "folder") parts.push(renderFolderRowHtml(r, i));
    else parts.push(renderFileRowHtml(r.item, r.depthPadding, r.draggable, i));
  }
  const remaining = total - endIdx;
  if (remaining > 0) {
    parts.push(`<tr class="v-spacer" style="height:${remaining * ROW_HEIGHT}px;"><td colspan="7"></td></tr>`);
  }
  tbody.innerHTML = parts.join("");
  tbody.querySelectorAll('input.folder-chk[data-indeterminate="true"]').forEach(el => { el.indeterminate = true; });
}

tableWrap.addEventListener("scroll", () => {
  if (vScrollRaf !== null) return;
  vScrollRaf = requestAnimationFrame(() => {
    vScrollRaf = null;
    renderVirtualWindow();
  });
});

function scrollRowIntoView(idx, center = false) {
  if (idx < 0 || idx >= visibleRows.length) return;
  const headerH = 30;
  const rowTop = idx * ROW_HEIGHT;
  const rowBottom = rowTop + ROW_HEIGHT;
  const viewH = Math.max(ROW_HEIGHT, tableWrap.clientHeight - headerH);
  if (center) {
    tableWrap.scrollTop = Math.max(0, rowTop - Math.floor(viewH / 2));
  } else if (rowTop < tableWrap.scrollTop) {
    tableWrap.scrollTop = rowTop;
  } else if (rowBottom > tableWrap.scrollTop + viewH) {
    tableWrap.scrollTop = rowBottom - viewH;
  }
  renderVirtualWindow();
}

function renderView() {
  const visibleItems = getFilteredItems();
  visibleRows = [];
  rowIndexById.clear();

  if (!visibleItems.length) {
    tbody.innerHTML = "";
    return;
  }

  if (!isTreeView) {
    const sorted = sortList(visibleItems);
    for (let i = 0; i < sorted.length; i++) {
      const item = sorted[i];
      rowIndexById.set(item.id, visibleRows.length);
      visibleRows.push({ type: "file", item, depthPadding: 0, draggable: true });
    }
  } else {
    const tree = buildTree(sortList(visibleItems));
    function walk(node, depth) {
      const folders = Array.from(node.children.values());
      if (sortState.key === "name") folders.sort((a, b) => a.name.localeCompare(b.name) * sortState.dir);
      else if (sortState.key === "dest") {
        folders.sort((a, b) => computeDest(a.path, a.allFiles[0]?.custom_dest || null).localeCompare(computeDest(b.path, b.allFiles[0]?.custom_dest || null)) * sortState.dir);
      } else if (sortState.key === "size") {
        folders.sort((a, b) => (a.allFiles.reduce((s, f) => s + f.size, 0) - b.allFiles.reduce((s, f) => s + f.size, 0)) * sortState.dir);
      } else if (sortState.key === "modified_ms") {
        const maxM = (fl) => fl.reduce((m, f) => Math.max(m, f.modified_ms || 0), 0);
        folders.sort((a, b) => (maxM(a.allFiles) - maxM(b.allFiles)) * sortState.dir);
      }
      for (const folder of folders) {
        const isCollapsed = !searchQuery && collapsedFolders.has(folder.path);
        const allFiles = folder.allFiles;
        const count = allFiles.length;
        let checkedCount = 0, folderSize = 0, checkedSize = 0, folderModifiedMs = 0, allLocked = true;
        const childIds = new Array(count);
        const uniqueBases = new Set();
        for (let i = 0; i < count; i++) {
          const f = allFiles[i];
          childIds[i] = f.id;
          folderSize += f.size;
          if (f.checked) { checkedCount++; checkedSize += f.size; }
          if ((f.modified_ms || 0) > folderModifiedMs) folderModifiedMs = f.modified_ms || 0;
          if (allLocked && !isItemLocked(f.id)) allLocked = false;
          uniqueBases.add(f.custom_dest || "");
        }
        const allChecked = checkedCount === count;
        const someChecked = checkedCount > 0 && !allChecked;
        const folderSrc = getFolderSourcePath(folder);

        let folderDestText = computeDest(folder.path), isCustomFolder = false;
        let singleCustomBase = null;
        if (uniqueBases.size > 1) { folderDestText = i18n[settings.lang].mixedDest; isCustomFolder = true; }
        else {
          const onlyBase = uniqueBases.values().next().value;
          if (onlyBase) { singleCustomBase = onlyBase; folderDestText = computeDest(folder.path, onlyBase); isCustomFolder = true; }
        }

        visibleRows.push({
          type: "folder",
          path: folder.path,
          name: folder.name,
          depth,
          isCollapsed,
          childIds,
          count,
          allChecked,
          someChecked,
          allLocked,
          folderSize,
          checkedSize,
          folderModifiedMs,
          folderSrc,
          folderDestText,
          isCustomFolder,
          isMixedDest: uniqueBases.size > 1,
          singleCustomBase
        });
        if (!isCollapsed) walk(folder, depth + 1);
      }
      for (const item of node.files) {
        rowIndexById.set(item.id, visibleRows.length);
        visibleRows.push({ type: "file", item, depthPadding: depth * 14 + 16, draggable: false });
      }
    }
    walk(tree, 0);
  }

  const maxScroll = Math.max(0, visibleRows.length * ROW_HEIGHT - (tableWrap.clientHeight || 400) + 40);
  if (tableWrap.scrollTop > maxScroll) tableWrap.scrollTop = maxScroll;
  renderVirtualWindow();
}

function getRowIdsByIdx(idx) {
  const r = visibleRows[idx];
  if (!r) return [];
  return r.type === "file" ? [r.item.id] : r.childIds;
}

function updateSelectionClasses() {
  const rows = tbody.children;
  for (let i = 0; i < rows.length; i++) {
    const tr = rows[i];
    if (tr.classList.contains("v-spacer")) continue;
    const idx = parseInt(tr.dataset.rowIdx, 10);
    const ids = getRowIdsByIdx(idx);
    const isSel = ids.length > 0 && ids.every(id => selectedIds.has(id));
    tr.classList.toggle("row-selected", isSel);
  }
}

tbody.addEventListener("click", (e) => {
  hideContextMenu();
  const toggleBtn = e.target.closest("[data-toggle-folder]");
  if (toggleBtn) {
    const path = toggleBtn.dataset.toggleFolder;
    if (collapsedFolders.has(path)) collapsedFolders.delete(path); else collapsedFolders.add(path);
    renderView(); return;
  }
  if (e.target.closest("input[type='checkbox']") || e.target.closest(".drag-handle")) return;
  const tr = e.target.closest("tr[data-row-idx]");
  if (!tr) return;
  const currIdx = parseInt(tr.dataset.rowIdx, 10);
  const rowIds = getRowIdsByIdx(currIdx);

  if (e.shiftKey && lastClickedRowIdx > -1 && lastClickedRowIdx < visibleRows.length) {
    const [start, end] = [Math.min(lastClickedRowIdx, currIdx), Math.max(lastClickedRowIdx, currIdx)];
    if (!e.ctrlKey && !e.metaKey) selectedIds.clear();
    for (let i = start; i <= end; i++) {
      const ids = getRowIdsByIdx(i);
      for (let j = 0; j < ids.length; j++) selectedIds.add(ids[j]);
    }
  } else if (e.ctrlKey || e.metaKey) {
    const allIn = rowIds.every(id => selectedIds.has(id));
    for (let j = 0; j < rowIds.length; j++) {
      if (allIn) selectedIds.delete(rowIds[j]); else selectedIds.add(rowIds[j]);
    }
    lastClickedRowIdx = currIdx;
  } else {
    selectedIds.clear();
    for (let j = 0; j < rowIds.length; j++) selectedIds.add(rowIds[j]);
    lastClickedRowIdx = currIdx;
  }
  updateSelectionClasses();
});

function hideContextMenu() {
  contextMenu.classList.add("hidden");
  document.getElementById("ctx-tree-group")?.classList.remove("open");
}

async function removeSelectedItems() {
  if ((isTransferring && !isPausedState) || !selectedIds.size) return;
  const removableIds = [];
  for (const item of scannedItems) {
    if (selectedIds.has(item.id) && !isItemLocked(item.id)) {
      removableIds.push(item.id);
    }
  }
  if (!removableIds.length) return;
  const remSet = new Set(removableIds);
  if (isTransferring) {
    try { await invoke("remove_queue_items", { ids: removableIds }); } catch (_) {}
  }
  scannedItems = scannedItems.filter(i => !remSet.has(i.id));
  removableIds.forEach(id => selectedIds.delete(id));
  if (!selectedIds.size) lastClickedRowIdx = -1;
  updateSummary();
  renderView();
  verifyDestinationSpace(false);
}
document.addEventListener("click", (e) => { if (!e.target.closest("#context-menu")) hideContextMenu(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    hideContextMenu();
    aboutModal.classList.add("hidden");
    settingsModal.classList.add("hidden");
    reportModal.classList.add("hidden");
    startupModal.classList.add("hidden");
    filtersModal.classList.add("hidden");
    historyModal.classList.add("hidden");
  }
});

// اختصارات الكيبورد لقائمة النقل (الأسهم، Space، Ctrl+A، Delete، Home/End) — متوافقة مع Virtual Scrolling
document.addEventListener("keydown", async (e) => {
  if (e.target.closest("input, select, textarea")) return;
  if (document.querySelector(".modal-backdrop:not(.hidden)")) return;
  if (isCompactMode) return;

  const totalRows = visibleRows.length;
  if (!totalRows) return;

  // Ctrl + A : تحديد الكل
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
    e.preventDefault();
    selectedIds.clear();
    for (let i = 0; i < totalRows; i++) {
      const ids = getRowIdsByIdx(i);
      for (let j = 0; j < ids.length; j++) selectedIds.add(ids[j]);
    }
    updateSelectionClasses();
    return;
  }

  // Delete : حذف المحدد من القائمة (متاح أيضاً وقت الإيقاف للتعديل)
  if (e.key === "Delete" && selectedIds.size > 0 && (!isTransferring || isPausedState)) {
    e.preventDefault();
    await removeSelectedItems();
    return;
  }

  // Space : تبديل حالة الـ Checkbox للمحدد
  if (e.code === "Space" && selectedIds.size > 0) {
    e.preventDefault();
    const targetItems = scannedItems.filter(i => selectedIds.has(i.id) && !isItemLocked(i.id));
    if (!targetItems.length) return;
    const shouldCheck = !targetItems.every(i => i.checked);
    await setCheckedForIds(selectedIds, shouldCheck);
    return;
  }

  // الأسهم (فوق / تحت / Home / End) لتحريك التحديد
  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
    e.preventDefault();
    let nextIdx = lastClickedRowIdx;
    if (e.key === "ArrowDown") nextIdx = nextIdx < 0 ? 0 : Math.min(totalRows - 1, nextIdx + 1);
    else if (e.key === "ArrowUp") nextIdx = nextIdx < 0 ? totalRows - 1 : Math.max(0, nextIdx - 1);
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = totalRows - 1;

    if (!e.shiftKey) selectedIds.clear();
    const ids = getRowIdsByIdx(nextIdx);
    for (let j = 0; j < ids.length; j++) selectedIds.add(ids[j]);
    lastClickedRowIdx = nextIdx;
    scrollRowIntoView(nextIdx);
    updateSelectionClasses();
    return;
  }

  // الأسهم (يمين / شمال) لفتح وقفل الفولدر في العرض الشجري
  if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && isTreeView && lastClickedRowIdx >= 0 && visibleRows[lastClickedRowIdx]) {
    const r = visibleRows[lastClickedRowIdx];
    if (r.type === "folder") {
      e.preventDefault();
      const isRtl = document.documentElement.dir === "rtl";
      const expandKey = isRtl ? "ArrowLeft" : "ArrowRight";
      if (e.key === expandKey) collapsedFolders.delete(r.path);
      else collapsedFolders.add(r.path);
      renderView();
    }
  }
});

tbody.addEventListener("contextmenu", (e) => {
  const tr = e.target.closest("tr[data-row-idx]");
  if (!tr) return;
  e.preventDefault();
  const rowIdx = parseInt(tr.dataset.rowIdx, 10);
  const rowIds = getRowIdsByIdx(rowIdx);
  if (!rowIds.some(id => selectedIds.has(id))) {
    selectedIds.clear();
    for (let j = 0; j < rowIds.length; j++) selectedIds.add(rowIds[j]);
    lastClickedRowIdx = rowIdx;
    updateSelectionClasses();
  }
  const td = e.target.closest("td");
  ctxCopyMode = (td && td.cellIndex === 4) ? "dest" : "src";
  ctxClickedRow = visibleRows[rowIdx] || null;

  const dict = i18n[settings.lang] || i18n.ar;
  document.getElementById("ctx-copy-path-label").textContent =
    ctxCopyMode === "dest" ? dict.ctxCopyDestPath : dict.ctxCopySrcPath;

  const treeGroup = document.getElementById("ctx-tree-group");
  if (treeGroup) {
    treeGroup.classList.toggle("hidden", !isTreeView);
    treeGroup.classList.remove("open");
    const isFolderRow = !!(ctxClickedRow && ctxClickedRow.type === "folder");
    document.getElementById("ctx-expand-sub").classList.toggle("hidden", !isFolderRow);
    document.getElementById("ctx-collapse-sub").classList.toggle("hidden", !isFolderRow);
    document.getElementById("ctx-tree-sub-sep").classList.toggle("hidden", !isFolderRow);
  }

  let hasUnlocked = false;
  for (const id of selectedIds) {
    if (!isItemLocked(id)) { hasUnlocked = true; break; }
  }
  const canEditQueue = (!isTransferring || isPausedState) && hasUnlocked;
  document.getElementById("ctx-header").textContent = dict.ctxHeader(selectedIds.size);
  document.getElementById("ctx-set-dest").disabled = !canEditQueue;
  document.getElementById("ctx-reset-dest").disabled = !canEditQueue;
  document.getElementById("ctx-remove").disabled = !canEditQueue;
  contextMenu.classList.remove("hidden");
  contextMenu.style.left = `${Math.max(6, Math.min(e.clientX, window.innerWidth - (contextMenu.offsetWidth || 210) - 8))}px`;
  contextMenu.style.top = `${Math.max(6, Math.min(e.clientY, window.innerHeight - (contextMenu.offsetHeight || 240) - 8))}px`;
});

function positionTreeSubmenu() {
  const wrap = document.getElementById("ctx-tree-group");
  const sub = document.getElementById("ctx-tree-submenu");
  if (!wrap || !sub) return;
  sub.classList.remove("flip-x", "flip-y");
  const rect = wrap.getBoundingClientRect();
  const subW = sub.offsetWidth || 195;
  const subH = sub.offsetHeight || 130;
  const isRtl = document.documentElement.dir === "rtl";
  if (isRtl) {
    if (rect.left - subW < 8) sub.classList.add("flip-x");
  } else {
    if (rect.right + subW > window.innerWidth - 8) sub.classList.add("flip-x");
  }
  if (rect.top + subH > window.innerHeight - 8) {
    sub.classList.add("flip-y");
  }
}

document.getElementById("ctx-tree-group")?.addEventListener("mouseenter", positionTreeSubmenu);
document.getElementById("ctx-tree-trigger")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const wrap = document.getElementById("ctx-tree-group");
  if (wrap) {
    wrap.classList.toggle("open");
    positionTreeSubmenu();
  }
});

function getAllFolderPaths(items) {
  const paths = new Set();
  for (let k = 0; k < items.length; k++) {
    const parts = items[k].rel_path.split("/");
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      paths.add(acc);
    }
  }
  return paths;
}

function collapseFoldersForItems(items) {
  for (const p of getAllFolderPaths(items)) {
    collapsedFolders.add(p);
  }
}

document.getElementById("ctx-expand-all").addEventListener("click", () => {
  hideContextMenu();
  collapsedFolders.clear();
  renderView();
});
document.getElementById("ctx-collapse-all").addEventListener("click", () => {
  hideContextMenu();
  collapsedFolders = getAllFolderPaths(scannedItems);
  tableWrap.scrollTop = 0;
  renderView();
});
document.getElementById("ctx-expand-sub").addEventListener("click", () => {
  hideContextMenu();
  if (!ctxClickedRow || ctxClickedRow.type !== "folder") return;
  const base = ctxClickedRow.path;
  const prefix = `${base}/`;
  collapsedFolders.delete(base);
  for (const p of Array.from(collapsedFolders)) {
    if (p.startsWith(prefix)) collapsedFolders.delete(p);
  }
  renderView();
});
document.getElementById("ctx-collapse-sub").addEventListener("click", () => {
  hideContextMenu();
  if (!ctxClickedRow || ctxClickedRow.type !== "folder") return;
  const base = ctxClickedRow.path;
  const prefix = `${base}/`;
  const allFolders = getAllFolderPaths(scannedItems);
  let hasSub = false;
  for (const p of allFolders) {
    if (p.startsWith(prefix)) {
      collapsedFolders.add(p);
      hasSub = true;
    }
  }
  if (!hasSub) collapsedFolders.add(base);
  renderView();
});

document.getElementById("ctx-copy-path").addEventListener("click", async () => {
  hideContextMenu();
  if (!selectedIds.size) return;
  let paths = [];
  if (
    ctxClickedRow &&
    ctxClickedRow.type === "folder" &&
    selectedIds.size === ctxClickedRow.childIds.length &&
    ctxClickedRow.childIds.every(id => selectedIds.has(id))
  ) {
    if (ctxCopyMode === "dest") {
      if (!ctxClickedRow.isMixedDest && ctxClickedRow.folderDestText && ctxClickedRow.folderDestText !== "—") {
        paths = [ctxClickedRow.folderDestText];
      }
    } else if (ctxClickedRow.folderSrc && ctxClickedRow.folderSrc !== "—") {
      paths = [ctxClickedRow.folderSrc];
    }
  }
  if (!paths.length) {
    const seen = new Set();
    for (const item of scannedItems) {
      if (!selectedIds.has(item.id)) continue;
      const p = ctxCopyMode === "dest" ? computeDest(item.rel_path, item.custom_dest) : item.src_path;
      if (p && p !== "—" && !seen.has(p)) {
        seen.add(p);
        paths.push(p);
      }
    }
  }
  if (!paths.length) return;
  const text = paths.join("\r\n");
  try {
    await invoke("copy_text_to_clipboard", { text });
  } catch (_) {
    try { await navigator.clipboard?.writeText(text); } catch (__) {}
  }
  showToast((i18n[settings.lang] || i18n.ar).pathCopiedToast);
});

document.getElementById("ctx-set-dest").addEventListener("click", async () => {
  hideContextMenu();
  if ((isTransferring && !isPausedState) || !selectedIds.size) return;
  const dir = await open({ directory: true });
  if (dir) {
    const editableIds = [];
    scannedItems.forEach(i => {
      if (selectedIds.has(i.id) && !isItemLocked(i.id)) {
        i.custom_dest = dir;
        editableIds.push(i.id);
      }
    });
    if (isTransferring && editableIds.length) {
      await invoke("update_queue_item_dest", { ids: editableIds, customDest: dir });
    }
    renderView();
    await verifyDestinationSpace(!isTransferring);
  }
});
document.getElementById("ctx-reset-dest").addEventListener("click", async () => {
  hideContextMenu();
  if ((isTransferring && !isPausedState) || !selectedIds.size) return;
  const editableIds = [];
  scannedItems.forEach(i => {
    if (selectedIds.has(i.id) && !isItemLocked(i.id)) {
      i.custom_dest = null;
      editableIds.push(i.id);
    }
  });
  if (isTransferring && editableIds.length) {
    await invoke("update_queue_item_dest", { ids: editableIds, customDest: null });
  }
  renderView();
  await verifyDestinationSpace(false);
});

async function setCheckedForIds(ids, checked) {
  const changed = [];
  for (const item of scannedItems) {
    if (!ids.has(item.id) || isItemLocked(item.id)) continue;
    if (item.checked !== checked) { item.checked = checked; changed.push(item); }
  }
  if (isTransferring && changed.length > 0) {
    if (checked) await invoke("enqueue_items", { items: changed.map(stripUiFields) });
    else await invoke("remove_queue_items", { ids: changed.map(i => i.id) });
  }
  updateSummary(); renderView(); verifyDestinationSpace(false);
}
document.getElementById("ctx-check").addEventListener("click", () => { hideContextMenu(); setCheckedForIds(selectedIds, true); });
document.getElementById("ctx-uncheck").addEventListener("click", () => { hideContextMenu(); setCheckedForIds(selectedIds, false); });
document.getElementById("ctx-remove").addEventListener("click", async () => {
  hideContextMenu();
  await removeSelectedItems();
});

tbody.addEventListener("change", async (e) => {
  if (e.target.classList.contains("file-chk")) {
    const id = e.target.dataset.id;
    if (!isItemLocked(id)) await setCheckedForIds(new Set([id]), e.target.checked);
  } else if (e.target.classList.contains("folder-chk")) {
    const idx = parseInt(e.target.dataset.rowIdx, 10);
    await setCheckedForIds(new Set(getRowIdsByIdx(idx)), e.target.checked);
  }
});
chkSelectAll.addEventListener("change", async () => { await setCheckedForIds(new Set(getFilteredItems().map(i => i.id)), chkSelectAll.checked); });
chkTreeView.addEventListener("change", () => { isTreeView = chkTreeView.checked; localStorage.setItem("velox_tree_view", String(isTreeView)); tableWrap.scrollTop = 0; renderView(); });

function updateSortIndicators() {
  document.querySelectorAll(".sort-indicator").forEach(el => el.textContent = "");
  if (sortState.key) {
    const el = document.getElementById(`sort-${sortState.key}`);
    if (el) el.textContent = sortState.dir === 1 ? "▲" : "▼";
  }
}
document.querySelectorAll("th.sortable").forEach(th => {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    if (sortState.key === key) sortState.dir *= -1; else sortState = { key, dir: 1 };
    updateSortIndicators(); renderView();
  });
});

function buildCurrentPreset(name) {
  const mode = getSelectedMode();
  return {
    id: `p_${Date.now()}`, name, destination: destinationPath,
    is_move: mode === "move",
    structure_only: mode === "structure",
    conflict_policy: conflictSelect.value, error_policy: errorSelect.value,
    items: scannedItems.filter(i => i.checked).map(stripUiFields)
  };
}
function commitPreset(preset, merge, chosenDestMode, newDestPath = null) {
  if (isTransferring) return;
  const nowSuffix = Date.now();
  const incoming = preset.items.map((item, idx) => {
    let cDest = item.custom_dest || null;
    if (chosenDestMode === "new" && newDestPath) cDest = merge ? newDestPath : null;
    else if (chosenDestMode === "same") cDest = null;
    else if (chosenDestMode === "saved" && merge && preset.destination && preset.destination !== destinationPath) cDest = cDest || preset.destination;
    return { ...item, id: `${item.id}_${nowSuffix}_${idx}`, custom_dest: cDest, checked: true };
  });
  if (merge) {
    scannedItems.push(...incoming);
    collapseFoldersForItems(incoming);
  } else {
    scannedItems = incoming;
    completedIds.clear(); skippedIds.clear(); erroredIds.clear(); selectedIds.clear();
    collapsedFolders = getAllFolderPaths(scannedItems);
    if (chosenDestMode === "saved") destinationPath = preset.destination || "";
    else if (chosenDestMode === "new" && newDestPath) destinationPath = newDestPath;
    destInput.value = destinationPath;
    conflictSelect.value = preset.conflict_policy || "ask";
    errorSelect.value = preset.error_policy || "ask";
    const presetMode = preset.structure_only ? "structure" : (preset.is_move ? "move" : "copy");
    setSelectedMode(presetMode, false);
  }
  updateSummary(); renderView(); verifyDestinationSpace(true);
}

document.getElementById("btn-preset-save-as").addEventListener("click", async () => {
  if (!scannedItems.length) return;
  const filePath = await save({ filters: [{ name: "Velox Flow List", extensions: ["velox"] }], defaultPath: "my-list.velox" });
  if (filePath) {
    const finalPath = filePath.toLowerCase().endsWith(".velox") ? filePath : `${filePath}.velox`;
    await invoke("save_velox_file", { path: finalPath, preset: buildCurrentPreset(getBaseName(finalPath)) });
  }
});
document.getElementById("btn-preset-open").addEventListener("click", async () => {
  if (isTransferring) return;
  const filePath = await open({ filters: [{ name: "Velox Flow List", extensions: ["velox", "json"] }] });
  if (!filePath) return;
  const preset = await invoke("load_velox_file", { path: filePath });
  if (!preset.name) preset.name = getBaseName(filePath);
  pendingVeloxPreset = preset;
  document.getElementById("velox-modal-desc").textContent = i18n[settings.lang].veloxModalDesc(preset.name, preset.items.length);
  document.getElementById("velox-saved-dest").textContent = preset.destination || "—";
  document.getElementById("velox-current-dest").textContent = destinationPath || "—";
  document.getElementById("velox-cur-dest-row").classList.toggle("hidden", !destinationPath);
  document.getElementById("velox-merge-row").classList.toggle("hidden", scannedItems.length === 0);
  document.getElementById("btn-velox-saved").classList.toggle("hidden", !preset.destination);
  document.getElementById("btn-velox-same").classList.toggle("hidden", !destinationPath);
  document.querySelector('input[name="velox-mode"][value="replace"]').checked = true;
  veloxOpenModal.classList.remove("hidden");
});
function getVeloxMergeChoice() { return scannedItems.length > 0 && document.querySelector('input[name="velox-mode"]:checked').value === "merge"; }
document.getElementById("btn-velox-saved").addEventListener("click", () => { veloxOpenModal.classList.add("hidden"); if (pendingVeloxPreset) commitPreset(pendingVeloxPreset, getVeloxMergeChoice(), "saved"); pendingVeloxPreset = null; });
document.getElementById("btn-velox-same").addEventListener("click", () => { veloxOpenModal.classList.add("hidden"); if (pendingVeloxPreset) commitPreset(pendingVeloxPreset, getVeloxMergeChoice(), "same"); pendingVeloxPreset = null; });
document.getElementById("btn-velox-new").addEventListener("click", async () => {
  veloxOpenModal.classList.add("hidden");
  const preset = pendingVeloxPreset; pendingVeloxPreset = null;
  if (!preset) return;
  const dir = await open({ directory: true });
  if (dir) commitPreset(preset, getVeloxMergeChoice(), "new", dir);
});
document.getElementById("btn-velox-cancel").addEventListener("click", () => { veloxOpenModal.classList.add("hidden"); pendingVeloxPreset = null; });

async function commitAddedItems(items, customDest = null) {
  const ready = items.map(f => ({ ...f, custom_dest: customDest, checked: true }));
  scannedItems.push(...ready);
  collapseFoldersForItems(ready);
  if (isTransferring && ready.length > 0) await invoke("enqueue_items", { items: ready.map(stripUiFields) });
  updateSummary(); renderView();
  if (!isTransferring) await verifyDestinationSpace(true);
}
function clearRowDropHighlight() {
  tbody.querySelectorAll("tr.row-drop-target").forEach(tr => tr.classList.remove("row-drop-target"));
}

function getRowDestFromPosition(position) {
  if (!position) return null;
  const dpr = window.devicePixelRatio || 1;
  const cx = Math.round((position.x || 0) / dpr);
  const cy = Math.round((position.y || 0) / dpr);
  const el = document.elementFromPoint(cx, cy);
  const tr = el ? el.closest("#files-tbody tr[data-row-idx]") : null;
  clearRowDropHighlight();
  if (!tr) return null;
  const idx = parseInt(tr.dataset.rowIdx, 10);
  const row = visibleRows[idx];
  if (!row) return null;

  let dest = null;
  if (row.type === "file") {
    dest = row.item.custom_dest || destinationPath || null;
  } else if (row.type === "folder") {
    if (!row.isMixedDest) {
      dest = row.singleCustomBase
        ? computeDest(row.path, row.singleCustomBase)
        : (destinationPath ? computeDest(row.path, destinationPath) : null);
    }
  }
  if (dest && dest !== "—") {
    tr.classList.add("row-drop-target");
    return dest;
  }
  return null;
}

async function addAndScanPaths(paths, fromDragDrop = false, rowDest = null) {
  if (!paths || !paths.length) return;
  scanLoader.classList.remove("hidden");
  try {
    const newlyScanned = await invoke("scan_paths", { paths, ...getScanFilterPayload() });
    if (!newlyScanned.length) return;
    const distinctRowDest = rowDest && rowDest.toLowerCase() !== (destinationPath || "").toLowerCase() ? rowDest : null;
    if (fromDragDrop && (destinationPath || distinctRowDest)) {
      pendingDropItems = newlyScanned;
      pendingDropRowDest = distinctRowDest;
      document.getElementById("drop-modal-desc").textContent = i18n[settings.lang].dropModalDesc(newlyScanned.length);
      document.getElementById("drop-row-dest-box").classList.toggle("hidden", !distinctRowDest);
      document.getElementById("drop-row-dest").textContent = distinctRowDest || "";
      document.getElementById("btn-drop-row-dest").classList.toggle("hidden", !distinctRowDest);
      document.getElementById("drop-cur-dest-box").classList.toggle("hidden", !destinationPath);
      document.getElementById("drop-current-dest").textContent = destinationPath || "";
      document.getElementById("btn-drop-same").classList.toggle("hidden", !destinationPath);
      document.getElementById("btn-drop-same").classList.toggle("btn-primary", !distinctRowDest);
      document.getElementById("btn-drop-same").classList.toggle("btn-secondary", !!distinctRowDest);
      dropDestModal.classList.remove("hidden");
      return;
    }
    await commitAddedItems(newlyScanned, null);
  } finally { scanLoader.classList.add("hidden"); }
}
document.getElementById("btn-drop-row-dest").addEventListener("click", async () => {
  dropDestModal.classList.add("hidden");
  const it = pendingDropItems, rd = pendingDropRowDest;
  pendingDropItems = null; pendingDropRowDest = null;
  if (it) await commitAddedItems(it, rd);
});
document.getElementById("btn-drop-same").addEventListener("click", async () => {
  dropDestModal.classList.add("hidden");
  const it = pendingDropItems;
  pendingDropItems = null; pendingDropRowDest = null;
  if (it) await commitAddedItems(it, null);
});
document.getElementById("btn-drop-new").addEventListener("click", async () => {
  dropDestModal.classList.add("hidden");
  const it = pendingDropItems;
  pendingDropItems = null; pendingDropRowDest = null;
  if (!it) return;
  const dir = await open({ directory: true });
  if (dir) await commitAddedItems(it, dir);
});
document.getElementById("btn-drop-cancel").addEventListener("click", () => {
  dropDestModal.classList.add("hidden");
  pendingDropItems = null; pendingDropRowDest = null;
});

listen("tauri://drag-enter", () => dropZone.classList.add("drag-over"));
listen("tauri://drag-over", (event) => {
  dropZone.classList.add("drag-over");
  hoveredDropRowDest = getRowDestFromPosition(event.payload?.position);
});
listen("tauri://drag-leave", () => {
  dropZone.classList.remove("drag-over");
  clearRowDropHighlight();
  hoveredDropRowDest = null;
});
listen("tauri://drag-drop", (event) => {
  dropZone.classList.remove("drag-over");
  const rowDest = getRowDestFromPosition(event.payload?.position) || hoveredDropRowDest;
  clearRowDropHighlight();
  hoveredDropRowDest = null;
  addAndScanPaths(event.payload.paths || [], true, rowDest);
});

document.getElementById("btn-add-files").addEventListener("click", async () => { const f = await open({ multiple: true }); if (f) addAndScanPaths(Array.isArray(f) ? f : [f], false); });
document.getElementById("btn-add-folder").addEventListener("click", async () => { const f = await open({ directory: true, multiple: true }); if (f) addAndScanPaths(Array.isArray(f) ? f : [f], false); });
document.getElementById("btn-clear").addEventListener("click", () => clearWorkspace(false));
document.getElementById("btn-dest").addEventListener("click", async () => {
  const dir = await open({ directory: true });
  if (dir) {
    finishDestEdit(false);
    destinationPath = dir;
    destInput.value = dir;
    renderView();
    await verifyDestinationSpace(true);
  }
});

let isEditingDest = false;

function startDestEdit() {
  if (isTransferring || isEditingDest) return;
  isEditingDest = true;
  destInput.readOnly = false;
  destInputWrap?.classList.add("is-editing");
  destInput.focus();
  destInput.select();
}

async function finishDestEdit(commit) {
  if (!isEditingDest) return;
  isEditingDest = false;
  destInput.readOnly = true;
  destInputWrap?.classList.remove("is-editing");
  if (!commit) {
    destInput.value = destinationPath;
    return;
  }
  const cleaned = destInput.value.trim().replace(/^["']+|["']+$/g, "").trim();
  if (cleaned !== destinationPath) {
    destinationPath = cleaned;
    destInput.value = cleaned;
    renderView();
    await verifyDestinationSpace(false);
    if (cleaned) {
      showToast((i18n[settings.lang] || i18n.ar).destPathUpdatedToast);
    }
  } else {
    destInput.value = destinationPath;
  }
}

destInputWrap?.addEventListener("dblclick", () => startDestEdit());
destInput.addEventListener("keydown", (e) => {
  if (!isEditingDest) return;
  if (e.key === "Enter") {
    e.preventDefault();
    finishDestEdit(true);
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    finishDestEdit(false);
  }
});
destInput.addEventListener("blur", () => finishDestEdit(true));

postActionSelect.addEventListener("change", () => {
  const val = postActionSelect.value;
  postPresetBox.classList.toggle("hidden", val !== "run_preset");
  postFileBox.classList.toggle("hidden", val !== "open_file");
});
document.getElementById("btn-post-preset").addEventListener("click", async () => {
  const file = await open({ filters: [{ name: "Velox Flow List", extensions: ["velox", "json"] }] });
  if (file) { postVeloxPath = file; postPresetInput.value = getBaseName(file) + ".velox"; postPresetInput.title = file; }
});
document.getElementById("btn-post-file").addEventListener("click", async () => {
  const file = await open({ multiple: false });
  if (file) { postFilePath = file; postFileInput.value = file; }
});

function renderConflictMeta(c) {
  const dict = i18n[settings.lang] || i18n.ar;
  const srcNewer = c.src_modified_ms > c.dst_modified_ms;
  const dstNewer = c.dst_modified_ms > c.src_modified_ms;
  const srcDateHtml = `<span class="${srcNewer ? "meta-hl-date" : ""}">${escapeHtml(formatDate(c.src_modified_ms, settings.lang))}</span>`;
  const dstDateHtml = `<span class="${dstNewer ? "meta-hl-date" : ""}">${escapeHtml(formatDate(c.dst_modified_ms, settings.lang))}</span>`;

  if (c.is_dir && c.stats_pending) {
    const calc = `<span class="muted-text">${escapeHtml(dict.calculatingStats)}</span> • `;
    document.getElementById("conf-src-meta").innerHTML = `${calc}${srcDateHtml}`;
    document.getElementById("conf-dst-meta").innerHTML = `${calc}${dstDateHtml}`;
    return;
  }

  const srcLarger = c.src_size > c.dst_size;
  const dstLarger = c.dst_size > c.src_size;
  const srcCountStr = c.is_dir ? ` (${dict.folderFilesCount(c.src_count || 0)})` : "";
  const dstCountStr = c.is_dir ? ` (${dict.folderFilesCount(c.dst_count || 0)})` : "";
  const srcSizeHtml = `<span class="${srcLarger ? "meta-hl-size" : ""}">${escapeHtml(formatBytes(c.src_size))}${escapeHtml(srcCountStr)}</span> • `;
  const dstSizeHtml = `<span class="${dstLarger ? "meta-hl-size" : ""}">${escapeHtml(formatBytes(c.dst_size))}${escapeHtml(dstCountStr)}</span> • `;
  document.getElementById("conf-src-meta").innerHTML = `${srcSizeHtml}${srcDateHtml}`;
  document.getElementById("conf-dst-meta").innerHTML = `${dstSizeHtml}${dstDateHtml}`;
}

listen("transfer-conflict", (event) => {
  const c = event.payload;
  activeConflictPayload = c;
  const dict = i18n[settings.lang] || i18n.ar;
  const isAr = settings.lang === "ar";
  const titleEl = document.getElementById("conflict-title");
  if (titleEl) titleEl.textContent = c.is_dir ? (dict.conflictFolderTitle || dict.conflictTitle) : dict.conflictTitle;
  const typeTag = c.is_dir ? (dict.typeFolder || "Folder") : (dict.typeFile || "File");
  document.getElementById("conflict-desc").innerHTML = `<span class="type-badge ${c.is_dir ? "dir" : ""}">${c.is_dir ? "📁" : "📄"} ${escapeHtml(typeTag)}</span>${escapeHtml(c.file_name)}`;
  document.getElementById("conf-src").textContent = c.src_path;
  document.getElementById("conf-dst").textContent = c.dst_path;
  renderConflictMeta(c);

  const btnOv = document.getElementById("btn-conf-overwrite");
  if (btnOv) {
    btnOv.disabled = !!c.is_same_path;
    btnOv.textContent = c.is_dir ? (dict.btnMergeFolder || (isAr ? "دمج المجلد" : "Merge")) : (dict.btnOverwrite || "Overwrite");
  }

  document.getElementById("conf-apply-all").checked = false;
  conflictModal.classList.remove("hidden");
});

listen("conflict-stats-updated", (event) => {
  const st = event.payload;
  if (!activeConflictPayload || conflictModal.classList.contains("hidden")) return;
  if (activeConflictPayload.src_path === st.src_path && activeConflictPayload.dst_path === st.dst_path) {
    activeConflictPayload.src_size = st.src_size;
    activeConflictPayload.src_count = st.src_count;
    activeConflictPayload.dst_size = st.dst_size;
    activeConflictPayload.dst_count = st.dst_count;
    activeConflictPayload.stats_pending = false;
    renderConflictMeta(activeConflictPayload);
  }
});

listen("transfer-paused-for-edit", (event) => {
  const id = event.payload;
  const dict = i18n[settings.lang] || i18n.ar;
  isPausedState = true;
  updatePauseButtonUI(true);
  if (activeFileId === id) activeFileId = null;

  if (isCompactMode) toggleCompactMode(false);
  selectedIds.clear();
  selectedIds.add(id);
  renderView();

  const idx = rowIndexById.get(id);
  if (idx !== undefined) {
    lastClickedRowIdx = idx;
    scrollRowIntoView(idx, true);
  }
});
document.querySelectorAll("[data-conf-action]").forEach(btn => {
  btn.addEventListener("click", async () => {
    conflictModal.classList.add("hidden");
    await invoke("resolve_conflict", { decision: { action: btn.dataset.confAction, apply_all: document.getElementById("conf-apply-all").checked } });
  });
});

listen("transfer-error", (event) => {
  const err = event.payload;
  document.getElementById("error-file-name").textContent = err.file_name;
  document.getElementById("error-msg-text").textContent = err.error_msg;
  document.getElementById("error-src").textContent = err.src_path;
  document.getElementById("err-apply-all").checked = false;
  errorModal.classList.remove("hidden");
});
document.querySelectorAll("[data-err-action]").forEach(btn => {
  btn.addEventListener("click", async () => {
    errorModal.classList.add("hidden");
    await invoke("resolve_error", { decision: { action: btn.dataset.errAction, apply_all: document.getElementById("err-apply-all").checked } });
  });
});

listen("conflict-logged", (event) => { conflictLogs.push(event.payload); updateReportBadge(); });
listen("error-logged", (event) => { errorLogs.push(event.payload); updateReportBadge(); });

async function handleStartTransfer() {
  if (isEditingDest) await finishDestEdit(true);
  const toTransfer = sortList(scannedItems).filter(i => i.checked);
  if (!toTransfer.length || !toTransfer.every(i => !!(i.custom_dest || destinationPath))) {
    alert(i18n[settings.lang].alertMissing);
    return;
  }
  completedIds.clear(); skippedIds.clear(); erroredIds.clear();
  errorLogs = []; conflictLogs = []; lastRunItems = [];
  document.getElementById("report-auto-saved-note").classList.add("hidden");
  btnOpenReport.classList.add("hidden");
  updateReportBadge();
  resetCharts();
  isTransferring = true;
  startPulseLoop();
  const mode = getSelectedMode();
  const isMove = mode === "move";
  const structureOnly = mode === "structure";
  lastRunMode = mode;
  lastRunVerifyMode = structureOnly ? "none" : (settings.verifyMode || "none");
  lastRunHistoryId = null;

  btnStart.disabled = true; btnPause.disabled = false; btnCancel.disabled = false;
  cmpBtnStart.disabled = true; cmpBtnPause.disabled = false; cmpBtnCancel.disabled = false;
  document.querySelectorAll('input[name="mode"]').forEach(r => r.disabled = true);
  if (verifyModeSelect) verifyModeSelect.disabled = true;
  updateModeSlider(true);
  renderView();

  await invoke("start_transfer", {
    items: toTransfer.map(stripUiFields), destination: destinationPath, isMove, structureOnly,
    conflictPolicy: conflictSelect.value, errorPolicy: errorSelect.value,
    speedLimitBps: (settings.speedLimitMb || 0) * 1024 * 1024,
    verifyMode: lastRunVerifyMode,
    safeFlush: settings.safeFlush
  });
}

async function handleTogglePause() {
  isPausedState = await invoke("toggle_pause");
  updatePauseButtonUI(isPausedState);
  if (!isTreeView) renderView();
}
async function handleCancelTransfer() { await invoke("cancel_transfer"); }

btnStart.addEventListener("click", handleStartTransfer);
cmpBtnStart.addEventListener("click", handleStartTransfer);
btnPause.addEventListener("click", handleTogglePause);
cmpBtnPause.addEventListener("click", handleTogglePause);
btnCancel.addEventListener("click", handleCancelTransfer);
cmpBtnCancel.addEventListener("click", handleCancelTransfer);

listen("file-completed", (e) => {
  completedIds.add(e.payload);
  const row = tbody.querySelector(`tr[data-id="${e.payload}"]`);
  if (row) { row.classList.remove("active"); row.classList.add("done"); const c = row.querySelector(".file-chk"); if (c) c.disabled = true; const ic = row.querySelector(".tree-cell svg"); if (ic) ic.outerHTML = ICONS.done; }
});
listen("files-completed", (e) => {
  const ids = e.payload || [];
  if (!ids.length) return;
  const set = new Set(ids);
  for (const id of ids) completedIds.add(id);
  // تحديث الصفوف في مرور واحد بدل استعلام جدول لكل ملف
  tbody.querySelectorAll("tr[data-id]").forEach((row) => {
    if (!set.has(row.dataset.id)) return;
    row.classList.remove("active");
    row.classList.add("done");
    const c = row.querySelector(".file-chk"); if (c) c.disabled = true;
    const ic = row.querySelector(".tree-cell svg"); if (ic) ic.outerHTML = ICONS.done;
  });
});
listen("file-skipped", (e) => {
  skippedIds.add(e.payload);
  const row = tbody.querySelector(`tr[data-id="${e.payload}"]`);
  if (row) { row.classList.remove("active"); row.classList.add("skipped"); const c = row.querySelector(".file-chk"); if (c) c.disabled = true; const ic = row.querySelector(".tree-cell svg"); if (ic) ic.outerHTML = ICONS.skipped; }
});
listen("file-error", (e) => {
  erroredIds.add(e.payload);
  const row = tbody.querySelector(`tr[data-id="${e.payload}"]`);
  if (row) { row.classList.remove("active"); row.classList.add("errored"); const c = row.querySelector(".file-chk"); if (c) c.disabled = true; const ic = row.querySelector(".tree-cell svg"); if (ic) ic.outerHTML = ICONS.errored; }
});

listen("transfer-progress", async (event) => {
  const p = event.payload;
  const dict = i18n[settings.lang];

  if (p.current_id && p.current_id !== activeFileId) {
    activeFileId = p.current_id;
    if (isAutoFollow && !isCompactMode) {
      const idx = rowIndexById.get(activeFileId);
      if (idx !== undefined) scrollRowIntoView(idx, false);
    }
    const row = tbody.querySelector(`tr[data-id="${activeFileId}"]`);
    if (row && !row.classList.contains("done") && !row.classList.contains("skipped") && !row.classList.contains("errored")) {
      row.classList.add("active");
      const c = row.querySelector(".file-chk"); if (c) c.disabled = true;
      const ic = row.querySelector(".tree-cell svg"); if (ic) ic.outerHTML = ICONS.active;
    }
  }

  pulseState.targetSpeed = p.speed_bps;
  pulseState.targetPercent = p.total_percent;
  pulseState.completed = p.status === "completed";
  if (p.status === "running") {
    recordSpeedHistory(p.total_percent, p.speed_bps);
    startPulseLoop();
  } else if (p.status === "completed") {
    recordSpeedHistory(100, p.avg_speed_bps);
  }

  const statusText = p.status === "completed" ? dict.completedMsg : p.status === "cancelled" ? dict.cancelledMsg : (p.phase === "verify" && p.current_file ? `🔍 ${dict.verifyingLabel(p.current_file, lastRunVerifyMode || "crc32")}` : (p.current_file || "—"));
  const bytesStr = `${formatBytes(p.total_transferred)} / ${formatBytes(p.total_bytes)}`;
  const countsStr = `${p.completed_count} / ${p.total_count}`;
  const speedStr = `${formatBytes(p.speed_bps)}/s`;
  const avgStr = `${formatBytes(p.avg_speed_bps)}/s`;
  const etaStr = p.status === "running" ? formatTime(p.eta_seconds) : "--:--";
  const elapsedStr = formatTime(p.elapsed_seconds);

  document.getElementById("current-file-name").textContent = statusText;
  document.getElementById("file-percent-text").textContent = `${p.file_percent.toFixed(0)}%`;
  document.getElementById("file-bar-fill").style.width = `${p.file_percent}%`;
  document.getElementById("total-percent-text").textContent = `${p.total_percent.toFixed(1)}%`;
  document.getElementById("total-bar-fill").style.width = `${p.total_percent}%`;
  document.getElementById("total-bytes-text").textContent = bytesStr;
  document.getElementById("total-count-text").textContent = `(${countsStr})`;
  document.getElementById("stat-speed").textContent = speedStr;
  document.getElementById("stat-avg-speed").textContent = avgStr;
  document.getElementById("stat-eta").textContent = etaStr;
  document.getElementById("stat-elapsed").textContent = elapsedStr;

  document.getElementById("cmp-file-name").textContent = statusText;
  document.getElementById("cmp-file-percent").textContent = `${p.file_percent.toFixed(0)}%`;
  document.getElementById("cmp-file-bar").style.width = `${p.file_percent}%`;
  document.getElementById("cmp-total-percent").textContent = `${p.total_percent.toFixed(1)}%`;
  document.getElementById("cmp-total-bar").style.width = `${p.total_percent}%`;
  document.getElementById("cmp-counts").textContent = countsStr;
  document.getElementById("cmp-bytes").textContent = bytesStr;
  document.getElementById("cmp-speed").textContent = speedStr;
  document.getElementById("cmp-avg").textContent = avgStr;
  document.getElementById("cmp-eta").textContent = etaStr;
  if (p.current_src) { document.getElementById("cmp-src").textContent = p.current_src; document.getElementById("cmp-src").title = p.current_src; }
  if (p.current_dst) { document.getElementById("cmp-dst").textContent = p.current_dst; document.getElementById("cmp-dst").title = p.current_dst; }

  if (p.status === "completed" || p.status === "cancelled") {
    isTransferring = false; activeFileId = null; isPausedState = false;
    btnStart.disabled = false; btnPause.disabled = true; btnCancel.disabled = true;
    cmpBtnStart.disabled = false; cmpBtnPause.disabled = true; cmpBtnCancel.disabled = true;
    document.querySelectorAll('input[name="mode"]').forEach(r => r.disabled = false);
    if (verifyModeSelect) verifyModeSelect.disabled = false;
    updateModeSlider(true);
    updatePauseButtonUI(false);

    lastRunItems = scannedItems
      .filter(i => i.checked || completedIds.has(i.id) || skippedIds.has(i.id) || erroredIds.has(i.id))
      .map(i => ({
        id: i.id,
        name: i.name,
        src_path: i.src_path,
        rel_path: i.rel_path,
        dest_path: computeDest(i.rel_path, i.custom_dest),
        size: i.size,
        is_dir: !!i.is_dir,
        status: completedIds.has(i.id) ? "done" : (erroredIds.has(i.id) ? "error" : (skippedIds.has(i.id) ? "skipped" : "pending"))
      }));
    repCollapsedFolders.clear();
    lastRunStats = {
      completed: p.completed_count, totalBytes: p.total_transferred,
      avgSpeed: p.avg_speed_bps, elapsed: p.elapsed_seconds, status: p.status
    };
    btnOpenReport.classList.remove("hidden");
    updateReportBadge();
    renderView();
    verifyDestinationSpace(false);

    let autoReportPath = null;
    const hasIssues = errorLogs.length > 0 || conflictLogs.length > 0;
    if (settings.autoReport === "always" || (settings.autoReport === "issues" && hasIssues)) {
      try {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        autoReportPath = await invoke("auto_save_report", {
          folder: settings.reportDir || null,
          filename: `Velox_${stamp}.html`,
          content: generateHtmlReport()
        });
        const noteEl = document.getElementById("report-auto-saved-note");
        noteEl.textContent = dict.autoSavedMsg(autoReportPath);
        noteEl.classList.remove("hidden");
      } catch (_) {}
    }

    lastRunHistoryId = `h_${Date.now()}`;
    try {
      await invoke("append_history_entry", {
        entry: {
          id: lastRunHistoryId,
          timestamp_ms: Date.now(),
          mode: lastRunMode,
          destination: destinationPath || (lastRunItems[0]?.dest_path ? getParentDir(lastRunItems[0].dest_path) : ""),
          completed_count: p.completed_count,
          skipped_count: skippedIds.size,
          error_count: errorLogs.length,
          conflict_count: conflictLogs.length,
          total_bytes: p.total_transferred,
          avg_speed_bps: p.avg_speed_bps,
          elapsed_seconds: p.elapsed_seconds,
          status: p.status,
          verify_mode: lastRunVerifyMode,
          report_path: autoReportPath
        }
      });
    } catch (_) {}

    if (p.status === "completed") {
      if (settings.soundOnDone) playCompletionChime();
      if (settings.showDoneOverlay) {
        document.getElementById("done-files-val").textContent = `${p.completed_count}`;
        document.getElementById("done-size-val").textContent = formatBytes(p.total_transferred);
        document.getElementById("done-avg-val").textContent = avgStr;
        document.getElementById("done-time-val").textContent = elapsedStr;
        const extraEl = document.getElementById("done-extra-note");
        extraEl.textContent = (skippedIds.size || erroredIds.size || conflictLogs.length)
          ? dict.doneExtra(skippedIds.size, erroredIds.size, conflictLogs.length)
          : "";
        doneModal.classList.remove("hidden");
      }

      const action = postActionSelect.value;
      if (action === "run_preset" && postVeloxPath) {
        const nextPath = postVeloxPath;
        postActionSelect.value = "none";
        postPresetBox.classList.add("hidden");
        try {
          const nextPreset = await invoke("load_velox_file", { path: nextPath });
          commitPreset(nextPreset, false, "saved");
          setTimeout(() => handleStartTransfer(), 400);
        } catch (_) {}
      } else if (action !== "none") {
        invoke("execute_post_action", { action, targetPath: action === "open_file" ? postFilePath : null });
      }
    }
  }
});

async function handleStartupArgs() {
  try {
    const args = await invoke("get_startup_args");
    if (!args || !args.length) return;
    await handleExternalPaths(args);
  } catch (_) {}
}

// أزرار شريط العنوان المخصص، السحب، التكبير، وحواف التمديد
function applyMaximizedState(isMax) {
  fullView.classList.toggle("is-maximized", !!isMax);
  const maxBtn = document.getElementById("win-max");
  if (maxBtn) maxBtn.textContent = isMax ? "❐" : "□";
  requestAnimationFrame(() => {
    drawActivePulseCanvas();
    renderVirtualWindow();
    updateModeSlider(true);
  });
}

document.getElementById("win-min")?.addEventListener("click", () => invoke("win_minimize"));
document.getElementById("win-max")?.addEventListener("click", async () => {
  const isMax = await invoke("win_toggle_maximize");
  applyMaximizedState(isMax);
});
document.getElementById("win-close")?.addEventListener("click", () => invoke("win_close"));
document.getElementById("cmp-win-min")?.addEventListener("click", () => invoke("win_minimize"));
document.getElementById("cmp-win-close")?.addEventListener("click", () => invoke("win_close"));

listen("window-maximized-changed", (event) => applyMaximizedState(!!event.payload));

listen("tray-cleared", () => {
  if (isTransferring) return;
  hideContextMenu();
  doneModal.classList.add("hidden");
  reportModal.classList.add("hidden");
  spaceModal.classList.add("hidden");
  dropDestModal.classList.add("hidden");
  veloxOpenModal.classList.add("hidden");
  clearWorkspace(true);
});

function bindWindowDrag(selector, allowDblClickMax) {
  const el = document.querySelector(selector);
  if (!el) return;
  el.addEventListener("mousedown", async (e) => {
    if (e.button !== 0) return;
    if (e.target.closest("button, select, input, label, a")) return;
    if (allowDblClickMax && e.detail === 2) {
      const isMax = await invoke("win_toggle_maximize");
      applyMaximizedState(isMax);
      return;
    }
    invoke("win_start_dragging");
  });
}

// إلغاء قائمة كليك يمين المتصفح الافتراضية في كل الواجهة (مع السماح بها داخل خانة البحث فقط)
document.addEventListener("contextmenu", (e) => {
  if (!e.target.closest("input[type='text']")) {
    e.preventDefault();
  }
});

bindWindowDrag("#custom-titlebar", true);
bindWindowDrag(".compact-top", false);
loadUiPreferences();
initPowerControls();
applySettingsUI();
initColumnResizers();
initPointerReorder();
applyLanguage();
syncBackgroundOptions();
refreshIntegrationStatus();
handleStartupArgs();
