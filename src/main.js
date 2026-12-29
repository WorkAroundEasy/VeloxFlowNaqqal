import { i18n } from "./locales.js";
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
  autoReport: localStorage.getItem("velox_auto_report") || "manual",
  reportDir: localStorage.getItem("velox_report_dir") || ""
};

function saveSettings() {
  localStorage.setItem("velox_lang", settings.lang);
  localStorage.setItem("velox_theme", settings.theme);
  localStorage.setItem("velox_pulse", String(settings.pulseBar));
  localStorage.setItem("velox_sound", String(settings.soundOnDone));
  localStorage.setItem("velox_done_popup", String(settings.showDoneOverlay));
  localStorage.setItem("velox_close_tray", String(settings.closeToTray));
  localStorage.setItem("velox_intercept_paste", String(settings.interceptPaste));
  localStorage.setItem("velox_auto_report", settings.autoReport);
  localStorage.setItem("velox_report_dir", settings.reportDir);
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
let isTreeView = true;
let isAutoFollow = true;
let isCompactMode = false;
let isAlwaysOnTop = false;
let sortState = { key: null, dir: 1 };

let pendingDropItems = null;
let pendingVeloxPreset = null;
let integrationInfo = { startup_enabled: false, shell_enabled: false, appdata_exe: "", logs_dir: "" };

let errorLogs = [];
let conflictLogs = [];
let lastRunStats = { completed: 0, totalBytes: 0, avgSpeed: 0, elapsed: 0, status: "" };
let activeReportTab = "errors";

// عناصر DOM
const fullView = document.getElementById("full-view");
const compactView = document.getElementById("compact-view");
const tbody = document.getElementById("files-tbody");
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
const pauseLabel = document.getElementById("pause-label");
const btnCancel = document.getElementById("btn-cancel");
const cmpBtnStart = document.getElementById("cmp-btn-start");
const cmpBtnPause = document.getElementById("cmp-btn-pause");
const cmpBtnCancel = document.getElementById("cmp-btn-cancel");
const chkTreeView = document.getElementById("chk-tree-view");
const chkAutoFollow = document.getElementById("chk-auto-follow");
const chkSelectAll = document.getElementById("chk-select-all");

function playCompletionChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.11 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.5);
    });
  } catch (_) {}
}

// =========================================================================
// 1. شريط Speed Pulse (يشتغل وقت النقل فقط — 0% CPU وقت الخمول)
//    + تسجيل هيستوري السرعة الكامل (200 نقطة) لتقرير الـ HTML
// =========================================================================
const PULSE_LEN = 110;
const pulseState = {
  samples: new Array(PULSE_LEN).fill(0),
  targetSpeed: 0,
  displaySpeed: 0,
  targetPercent: 0,
  displayPercent: 0,
  maxScale: 1024 * 1024,
  completed: false,
  lastTick: 0,
  phase: 0,
  rafId: null
};

const HISTORY_BUCKETS = 200;
const speedHistory = {
  buckets: new Array(HISTORY_BUCKETS).fill(null),
  lastIdx: -1,
  maxSpeed: 1024 * 1024
};

function drawActivePulseCanvas() {
  if (!settings.pulseBar) return;
  drawPulseOnCanvas(document.getElementById(isCompactMode ? "compact-pulse-canvas" : "total-pulse-canvas"));
}

function startPulseLoop() {
  if (pulseState.rafId === null) {
    pulseState.rafId = requestAnimationFrame(animatePulse);
  }
}

function stopPulseLoop() {
  if (pulseState.rafId !== null) {
    cancelAnimationFrame(pulseState.rafId);
    pulseState.rafId = null;
  }
}

function resetCharts() {
  stopPulseLoop();
  pulseState.samples.fill(0);
  pulseState.targetSpeed = 0;
  pulseState.displaySpeed = 0;
  pulseState.targetPercent = 0;
  pulseState.displayPercent = 0;
  pulseState.maxScale = 1024 * 1024;
  pulseState.completed = false;

  speedHistory.buckets.fill(null);
  speedHistory.lastIdx = -1;
  speedHistory.maxSpeed = 1024 * 1024;
  drawActivePulseCanvas();
}

function recordSpeedHistory(percent, speedBps) {
  const clamped = Math.max(0, Math.min(100, percent));
  const idx = Math.min(HISTORY_BUCKETS - 1, Math.floor((clamped / 100) * (HISTORY_BUCKETS - 1)));
  if (speedBps > speedHistory.maxSpeed) speedHistory.maxSpeed = speedBps;

  if (speedHistory.lastIdx === -1) {
    for (let i = 0; i <= idx; i++) speedHistory.buckets[i] = speedBps;
  } else if (idx > speedHistory.lastIdx) {
    const prevVal = speedHistory.buckets[speedHistory.lastIdx] ?? speedBps;
    const span = idx - speedHistory.lastIdx;
    for (let i = 1; i <= span; i++) {
      speedHistory.buckets[speedHistory.lastIdx + i] = prevVal + ((speedBps - prevVal) * i) / span;
    }
  } else {
    speedHistory.buckets[idx] = speedBps;
  }
  speedHistory.lastIdx = Math.max(speedHistory.lastIdx, idx);
}

function drawPulseOnCanvas(canvas) {
  if (!canvas || !canvas.offsetParent) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);

  const isDark = settings.theme === "dark";
  const pct = Math.max(0, Math.min(100, pulseState.displayPercent));
  const fillW = (pct / 100) * w;

  ctx.strokeStyle = isDark ? "rgba(255,255,255,0.04)" : "rgba(15,23,42,0.05)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.5);
  ctx.lineTo(w, h * 0.5);
  ctx.stroke();

  if (fillW <= 0.5) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, fillW, h);
  ctx.clip();

  if (pulseState.completed) {
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, "#0d9488");
    grad.addColorStop(0.6, "#14b8a6");
    grad.addColorStop(1, "#2dd4bf");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, fillW, h);
  } else {
    const baseGrad = ctx.createLinearGradient(0, 0, fillW, 0);
    baseGrad.addColorStop(0, isDark ? "rgba(13, 148, 136, 0.28)" : "rgba(13, 148, 136, 0.22)");
    baseGrad.addColorStop(1, isDark ? "rgba(34, 211, 238, 0.36)" : "rgba(20, 184, 166, 0.32)");
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, fillW, h);

    const stepX = fillW / (PULSE_LEN - 1);
    const pts = [];
    for (let i = 0; i < PULSE_LEN; i++) {
      const val = pulseState.samples[i];
      const norm = Math.min(1, val / pulseState.maxScale);
      pts.push({ x: i * stepX, y: h - (h * 0.16 + norm * h * 0.76) });
    }

    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) * 0.5;
      const midY = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
    ctx.lineTo(fillW, h);
    ctx.closePath();

    const waveGrad = ctx.createLinearGradient(0, 0, 0, h);
    waveGrad.addColorStop(0, "rgba(45, 212, 191, 0.88)");
    waveGrad.addColorStop(0.55, "rgba(20, 184, 166, 0.62)");
    waveGrad.addColorStop(1, "rgba(13, 148, 136, 0.35)");
    ctx.fillStyle = waveGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) * 0.5;
      const midY = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    ctx.strokeStyle = isDark ? "#5eead4" : "#0f766e";
    ctx.lineWidth = 1.6 * dpr;
    ctx.stroke();

    ctx.fillStyle = "rgba(103, 232, 249, 0.85)";
    ctx.fillRect(Math.max(0, fillW - 2 * dpr), 0, 2 * dpr, h);
  }
  ctx.restore();
}

function animatePulse(now) {
  pulseState.rafId = null;
  const effectiveTarget = (isTransferring && !isPausedState) ? pulseState.targetSpeed : 0;
  pulseState.displaySpeed += (effectiveTarget - pulseState.displaySpeed) * 0.14;
  pulseState.displayPercent += (pulseState.targetPercent - pulseState.displayPercent) * 0.18;

  if (now - pulseState.lastTick >= 34) {
    pulseState.lastTick = now;
    pulseState.phase += 0.28;
    const ripple = (isTransferring && !isPausedState && pulseState.displaySpeed > 0)
      ? Math.sin(pulseState.phase) * pulseState.displaySpeed * 0.035
      : 0;
    pulseState.samples.shift();
    pulseState.samples.push(Math.max(0, pulseState.displaySpeed + ripple));
    const peak = Math.max(...pulseState.samples, 512 * 1024);
    pulseState.maxScale += (peak * 1.2 - pulseState.maxScale) * 0.08;
  }

  drawActivePulseCanvas();

  const settled = !isTransferring && Math.abs(pulseState.targetPercent - pulseState.displayPercent) < 0.15;
  if (!settled) {
    pulseState.rafId = requestAnimationFrame(animatePulse);
  } else {
    pulseState.displayPercent = pulseState.targetPercent;
    drawActivePulseCanvas();
  }
}

window.addEventListener("resize", drawActivePulseCanvas);

// =========================================================================
// 2. التقارير (HTML + SVG Speed History + CSV + نافذة التقرير)
// =========================================================================
function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function formatClock(ms) {
  if (!ms) return "—";
  const loc = i18n[settings.lang]?.locale || "en-GB";
  return new Date(ms).toLocaleTimeString(loc, {
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  });
}

function buildSpeedSvgChart() {
  const w = 800, h = 150, pad = 16;
  const maxS = Math.max(speedHistory.maxSpeed * 1.1, 512 * 1024);
  const validCount = Math.max(speedHistory.lastIdx + 1, 0);
  if (validCount < 2) {
    return `<div style="text-align:center;color:#8496ab;padding:24px;font-size:13px;">لا توجد بيانات كافية للرسم البياني</div>`;
  }
  const stepX = (w - pad * 2) / (HISTORY_BUCKETS - 1);
  let linePts = "";
  for (let i = 0; i < validCount; i++) {
    const v = speedHistory.buckets[i] ?? 0;
    const x = (pad + i * stepX).toFixed(1);
    const y = (h - pad - (Math.min(1, v / maxS) * (h - pad * 2))).toFixed(1);
    linePts += `${x},${y} `;
  }
  const endX = (pad + (validCount - 1) * stepX).toFixed(1);
  const areaPts = `${pad},${h - pad} ${linePts}${endX},${h - pad}`;
  return `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:150px;display:block;background:#0d131d;border-radius:8px;border:1px solid #223042;">
      <defs>
        <linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.65"/>
          <stop offset="100%" stop-color="#0d9488" stop-opacity="0.05"/>
        </linearGradient>
      </defs>
      <line x1="${pad}" y1="${h / 2}" x2="${w - pad}" y2="${h / 2}" stroke="#223042" stroke-dasharray="4 4"/>
      <polygon points="${areaPts}" fill="url(#gArea)"/>
      <polyline points="${linePts}" fill="none" stroke="#2dd4bf" stroke-width="2.2" stroke-linejoin="round"/>
      <text x="${pad + 4}" y="14" fill="#8496ab" font-size="11">Peak: ${escapeHtml(formatBytes(speedHistory.maxSpeed))}/s</text>
      <text x="${w - pad - 4}" y="${h - 4}" text-anchor="end" fill="#8496ab" font-size="10">0% — 100%</text>
    </svg>`;
}

function generateHtmlReport() {
  const isAr = settings.lang === "ar";
  const nowStr = new Date().toLocaleString(isAr ? "ar-EG" : "en-GB");
  const errRows = errorLogs.length
    ? errorLogs.map(e => `<tr>
        <td>${escapeHtml(formatClock(e.timestamp_ms))}</td>
        <td><strong>${escapeHtml(e.file_name)}</strong></td>
        <td>${escapeHtml(formatBytes(e.size))}</td>
        <td dir="ltr">${escapeHtml(e.src_path)}</td>
        <td dir="ltr">${escapeHtml(e.dst_path)}</td>
        <td style="color:#f87171;">${escapeHtml(e.error_msg)}</td>
      </tr>`).join("")
    : `<tr><td colspan="6" style="text-align:center;color:#8496ab;padding:18px;">${isAr ? "لا توجد أخطاء ✓" : "No Errors ✓"}</td></tr>`;

  const confRows = conflictLogs.length
    ? conflictLogs.map(c => `<tr>
        <td>${escapeHtml(formatClock(c.timestamp_ms))}</td>
        <td><strong>${escapeHtml(c.file_name)}</strong></td>
        <td>${escapeHtml(formatBytes(c.size))}</td>
        <td><span class="pill p-${escapeHtml(c.action)}">${escapeHtml(c.action)}</span></td>
        <td dir="ltr">${escapeHtml(c.src_path)}</td>
        <td dir="ltr">${escapeHtml(c.dst_path)}</td>
      </tr>`).join("")
    : `<tr><td colspan="6" style="text-align:center;color:#8496ab;padding:18px;">${isAr ? "لا توجد تعارضات ✓" : "No Conflicts ✓"}</td></tr>`;

  return `<!DOCTYPE html>
<html lang="${isAr ? "ar" : "en"}" dir="${isAr ? "rtl" : "ltr"}">
<head>
<meta charset="UTF-8" />
<title>Velox Flow Report — ${escapeHtml(nowStr)}</title>
<style>
  body{margin:0;background:#080c12;color:#edf3f8;font-family:'Segoe UI',system-ui,sans-serif;padding:20px;}
  .wrap{max-width:1100px;margin:auto;display:flex;flex-direction:column;gap:16px;}
  .hdr{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #223042;padding-bottom:12px;flex-wrap:wrap;gap:8px;}
  .hdr h1{margin:0;color:#2dd4bf;font-size:20px;}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;}
  .card{background:#101620;border:1px solid #223042;border-radius:10px;padding:12px;text-align:center;}
  .card span{display:block;color:#8496ab;font-size:12px;margin-bottom:4px;}
  .card strong{font-size:18px;}
  .box{background:#101620;border:1px solid #223042;border-radius:10px;padding:14px;}
  .box h2{margin:0 0 10px;font-size:15px;color:#2dd4bf;}
  input.q{width:100%;max-width:320px;padding:6px 10px;border-radius:6px;border:1px solid #223042;background:#161f2c;color:#edf3f8;margin-bottom:10px;outline:none;}
  table{width:100%;border-collapse:collapse;font-size:12.5px;}
  th,td{padding:8px;border-bottom:1px solid #1d2838;text-align:start;word-break:break-word;}
  th{background:#161f2c;color:#8496ab;}
  .pill{padding:2px 8px;border-radius:6px;font-weight:700;font-size:11px;}
  .p-overwrite{background:rgba(20,184,166,.2);color:#2dd4bf;}
  .p-rename{background:rgba(34,211,238,.2);color:#22d3ee;}
  .p-skip{background:rgba(245,158,11,.2);color:#f59e0b;}
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr"><h1>نَقَّال — Velox Flow Report</h1><span style="color:#8496ab;font-size:13px;">${escapeHtml(nowStr)}</span></div>
  <div class="cards">
    <div class="card"><span>${isAr ? "العناصر المنقولة" : "Items"}</span><strong>${lastRunStats.completed}</strong></div>
    <div class="card"><span>${isAr ? "الحجم الإجمالي" : "Total Size"}</span><strong>${escapeHtml(formatBytes(lastRunStats.totalBytes))}</strong></div>
    <div class="card"><span>${isAr ? "متوسط السرعة" : "Avg Speed"}</span><strong style="color:#2dd4bf;">${escapeHtml(formatBytes(lastRunStats.avgSpeed))}/s</strong></div>
    <div class="card"><span>${isAr ? "المدة" : "Elapsed"}</span><strong>${escapeHtml(formatTime(lastRunStats.elapsed))}</strong></div>
    <div class="card"><span>${isAr ? "التعارضات" : "Conflicts"}</span><strong style="color:#f59e0b;">${conflictLogs.length}</strong></div>
    <div class="card"><span>${isAr ? "الأخطاء" : "Errors"}</span><strong style="color:#ef4444;">${errorLogs.length}</strong></div>
  </div>
  <div class="box"><h2>${isAr ? "هيستوري السرعة (0% — 100%)" : "Speed History (0% — 100%)"}</h2>${buildSpeedSvgChart()}</div>
  <div class="box">
    <h2>${isAr ? "سجل الأخطاء (Error Log)" : "Error Log"} (${errorLogs.length})</h2>
    <input class="q" placeholder="${isAr ? "بحث في الجداول..." : "Search tables..."}" oninput="filterTbl(this.value)" />
    <table><thead><tr><th>${isAr ? "التوقيت" : "Time"}</th><th>${isAr ? "الملف" : "File"}</th><th>${isAr ? "الحجم" : "Size"}</th><th>${isAr ? "المصدر" : "Source"}</th><th>${isAr ? "الوجهة" : "Destination"}</th><th>${isAr ? "السبب" : "Reason"}</th></tr></thead><tbody class="flt">${errRows}</tbody></table>
  </div>
  <div class="box">
    <h2>${isAr ? "سجل التعارضات (Conflict Log)" : "Conflict Log"} (${conflictLogs.length})</h2>
    <table><thead><tr><th>${isAr ? "التوقيت" : "Time"}</th><th>${isAr ? "الملف" : "File"}</th><th>${isAr ? "الحجم" : "Size"}</th><th>${isAr ? "القرار" : "Decision"}</th><th>${isAr ? "المصدر" : "Source"}</th><th>${isAr ? "الوجهة" : "Destination"}</th></tr></thead><tbody class="flt">${confRows}</tbody></table>
  </div>
</div>
<script>function filterTbl(q){q=q.toLowerCase();document.querySelectorAll('tbody.flt tr').forEach(r=>{r.style.display=r.textContent.toLowerCase().includes(q)?'':'none';});}</script>
</body></html>`;
}

function generateCsvReport() {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = ["Type,Time,File,Size,DecisionOrError,Source,Destination"];
  errorLogs.forEach(e => lines.push([esc("ERROR"), esc(formatClock(e.timestamp_ms)), esc(e.file_name), esc(formatBytes(e.size)), esc(e.error_msg), esc(e.src_path), esc(e.dst_path)].join(",")));
  conflictLogs.forEach(c => lines.push([esc("CONFLICT"), esc(formatClock(c.timestamp_ms)), esc(c.file_name), esc(formatBytes(c.size)), esc(c.action), esc(c.src_path), esc(c.dst_path)].join(",")));
  return "\uFEFF" + lines.join("\r\n");
}

function updateReportBadge() {
  const issues = errorLogs.length + conflictLogs.length;
  reportIssuesDot.textContent = String(issues);
  reportIssuesDot.classList.toggle("hidden", issues === 0);
  document.getElementById("badge-err-count").textContent = String(errorLogs.length);
  document.getElementById("badge-conf-count").textContent = String(conflictLogs.length);
  document.getElementById("btn-retry-failed").classList.toggle("hidden", errorLogs.length === 0 || isTransferring);
}

function renderReportModal() {
  const dict = i18n[settings.lang];
  updateReportBadge();
  document.getElementById("err-log-tbody").innerHTML = errorLogs.length
    ? errorLogs.map(e => `<tr><td>${escapeHtml(formatClock(e.timestamp_ms))}</td><td><strong>${escapeHtml(e.file_name)}</strong></td><td>${escapeHtml(formatBytes(e.size))}</td><td class="path-cell">${escapeHtml(e.src_path)}</td><td class="path-cell">${escapeHtml(e.dst_path)}</td><td class="danger-text-inline">${escapeHtml(e.error_msg)}</td></tr>`).join("")
    : `<tr><td colspan="6" class="report-empty">${dict.noErrors}</td></tr>`;
  document.getElementById("conf-log-tbody").innerHTML = conflictLogs.length
    ? conflictLogs.map(c => `<tr><td>${escapeHtml(formatClock(c.timestamp_ms))}</td><td><strong>${escapeHtml(c.file_name)}</strong></td><td>${escapeHtml(formatBytes(c.size))}</td><td><span class="decision-pill dec-${escapeHtml(c.action)}">${escapeHtml(c.action)}</span></td><td class="path-cell">${escapeHtml(c.src_path)}</td><td class="path-cell">${escapeHtml(c.dst_path)}</td></tr>`).join("")
    : `<tr><td colspan="6" class="report-empty">${dict.noConflicts}</td></tr>`;

  document.getElementById("tab-errors").classList.toggle("active", activeReportTab === "errors");
  document.getElementById("tab-conflicts").classList.toggle("active", activeReportTab === "conflicts");
  document.getElementById("pane-errors").classList.toggle("hidden", activeReportTab !== "errors");
  document.getElementById("pane-conflicts").classList.toggle("hidden", activeReportTab !== "conflicts");
}

function openReportModal(defaultTab = null) {
  activeReportTab = defaultTab || (errorLogs.length > 0 ? "errors" : (conflictLogs.length > 0 ? "conflicts" : "errors"));
  renderReportModal();
  reportModal.classList.remove("hidden");
}

document.getElementById("tab-errors").addEventListener("click", () => { activeReportTab = "errors"; renderReportModal(); });
document.getElementById("tab-conflicts").addEventListener("click", () => { activeReportTab = "conflicts"; renderReportModal(); });
document.getElementById("btn-open-report").addEventListener("click", () => openReportModal());
document.getElementById("btn-done-report").addEventListener("click", () => { doneModal.classList.add("hidden"); openReportModal(); });
document.getElementById("btn-report-close").addEventListener("click", () => reportModal.classList.add("hidden"));
document.getElementById("btn-report-open-folder").addEventListener("click", () => invoke("open_logs_folder", { customFolder: settings.reportDir || null }));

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
document.getElementById("set-report-auto-select").addEventListener("change", (e) => { settings.autoReport = e.target.value; saveSettings(); });
document.getElementById("btn-open-logs-dir").addEventListener("click", () => invoke("open_logs_folder", { customFolder: settings.reportDir || null }));
document.getElementById("btn-report-dir-browse").addEventListener("click", async () => {
  const dir = await open({ directory: true });
  if (dir) { settings.reportDir = dir; saveSettings(); applySettingsUI(); }
});
document.getElementById("btn-report-dir-clear").addEventListener("click", () => { settings.reportDir = ""; saveSettings(); applySettingsUI(); });
document.getElementById("btn-test-sound").addEventListener("click", playCompletionChime);
document.getElementById("btn-done-ok").addEventListener("click", () => doneModal.classList.add("hidden"));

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
    const newlyScanned = await invoke("scan_paths", { paths });
    if (!newlyScanned.length) return;

    if (isTransferring) {
      await commitAddedItems(newlyScanned, destination || null);
      return;
    }

    scannedItems = newlyScanned.map(f => ({ ...f, custom_dest: null, checked: true }));
    completedIds.clear(); skippedIds.clear(); erroredIds.clear(); selectedIds.clear();
    if (destination) {
      destinationPath = destination;
      destInput.value = destination;
    }
    const radio = document.querySelector(`input[name="mode"][value="${is_move ? "move" : "copy"}"]`);
    if (radio) radio.checked = true;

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

// الوضع المصغر
async function toggleCompactMode(enable) {
  isCompactMode = enable;
  fullView.classList.toggle("hidden", enable);
  compactView.classList.toggle("hidden", !enable);
  if (!enable) { isAlwaysOnTop = false; document.getElementById("btn-pin-top").classList.remove("pin-active"); }
  try { await invoke("set_compact_window", { compact: enable }); } catch (_) {}
  requestAnimationFrame(drawActivePulseCanvas);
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
    if (!handle || isTreeView || isTransferring) return;
    const tr = handle.closest("tr[data-row-type='file']");
    if (!tr) return;
    e.preventDefault(); e.stopPropagation();
    dragId = tr.dataset.id; dragRow = tr;
    tr.classList.add("dragging-row");
    document.body.style.cursor = "grabbing";
    function onMove(ev) {
      if (targetRow) { targetRow.classList.remove("drag-target-top", "drag-target-bottom"); targetRow = null; }
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const overTr = el ? el.closest("tr[data-row-type='file']") : null;
      if (overTr && overTr !== dragRow) {
        const rect = overTr.getBoundingClientRect();
        insertAfter = ev.clientY > rect.top + rect.height / 2;
        targetRow = overTr;
        targetRow.classList.add(insertAfter ? "drag-target-bottom" : "drag-target-top");
      }
    }
    function onUp() {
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
  searchQuery = searchInput.value.trim().toLowerCase();
  btnSearchClear.classList.toggle("hidden", !searchQuery);
  renderView();
});
btnSearchClear.addEventListener("click", () => { searchInput.value = ""; searchQuery = ""; btnSearchClear.classList.add("hidden"); renderView(); });
chkAutoFollow.addEventListener("change", () => { isAutoFollow = chkAutoFollow.checked; });

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i > 1 ? 2 : 1)} ${units[i]}`;
}
function formatDate(ms) {
  if (!ms) return "—";
  const loc = i18n[settings.lang]?.locale || "en-GB";
  return new Date(ms).toLocaleString(loc, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  });
}
function formatTime(secs) {
  return `${Math.floor(secs / 60).toString().padStart(2, "0")}:${(secs % 60).toString().padStart(2, "0")}`;
}
function getParentDir(fullPath) {
  const norm = fullPath.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx > -1 ? norm.slice(0, idx).replace(/\//g, "\\") : fullPath;
}
function getBaseName(fullPath) {
  return (fullPath.replace(/\\/g, "/").split("/").pop() || "list").replace(/\.(velox|json)$/i, "");
}
function getVolumeRoot(path) {
  if (!path) return "";
  const norm = path.replace(/\//g, "\\").toLowerCase();
  if (norm.startsWith("\\\\")) {
    const parts = norm.slice(2).split("\\");
    return parts.length >= 2 ? `\\\\${parts[0]}\\${parts[1]}` : norm;
  }
  return norm.length >= 2 && norm[1] === ":" ? norm.slice(0, 2) : "";
}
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

async function verifyDestinationSpace(showModalOnShortfall = true) {
  const isMove = document.querySelector('input[name="mode"]:checked').value === "move";
  if (destinationPath) {
    try {
      const info = await invoke("check_disk_space", { path: destinationPath });
      lastDestFreeBytes = info.free_bytes;
      const defVol = getVolumeRoot(destinationPath);
      const reqOnDefVol = scannedItems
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

  if (!showModalOnShortfall || isTransferring) return;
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
document.querySelectorAll('input[name="mode"]').forEach(r => r.addEventListener("change", () => verifyDestinationSpace(false)));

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
  if (isPausedState) { pauseLabel.textContent = dict.resume; cmpBtnPause.textContent = dict.resume; }
  if (lastDestFreeBytes !== null) destFreeBadge.textContent = dict.freeLabel(formatBytes(lastDestFreeBytes));
  updateSummary(); renderView();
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

function renderFileRow(item, depthPadding, draggable) {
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
    <tr class="${`${stateCls} ${isSelected ? "row-selected" : ""}`.trim()}" data-id="${item.id}" data-row-type="file">
      <td style="text-align:center;"><input type="checkbox" class="file-chk" data-id="${item.id}" ${item.checked ? "checked" : ""} ${locked ? "disabled" : ""}/></td>
      <td>${draggable ? `<span class="drag-handle">${ICONS.drag}</span>` : ""}</td>
      <td title="${escapeHtml(item.name)}"><div class="tree-cell" style="padding-inline-start:${depthPadding}px;">${statusIcon}<span>${escapeHtml(item.name)}</span>${emptyTag}</div></td>
      <td class="path-cell" title="${escapeHtml(item.src_path)}">${escapeHtml(srcDir)}</td>
      <td class="path-cell ${hasCustom ? "custom-dest-cell" : ""}" title="${escapeHtml(dstFull)}">${hasCustom ? '<span class="custom-pin"></span>' : ""}${escapeHtml(dstFull)}</td>
      <td>${item.is_dir ? "—" : formatBytes(item.size)}</td>
      <td>${formatDate(item.modified_ms)}</td>
    </tr>`;
}

function renderView() {
  const visibleItems = getFilteredItems();
  if (!visibleItems.length) { tbody.innerHTML = ""; return; }

  if (!isTreeView) {
    tbody.innerHTML = sortList(visibleItems).map(item => renderFileRow(item, 0, true)).join("");
  } else {
    const tree = buildTree(sortList(visibleItems));
    const rows = [];
    function walk(node, depth) {
      const folders = Array.from(node.children.values());
      if (sortState.key === "name") folders.sort((a, b) => a.name.localeCompare(b.name) * sortState.dir);
      else if (sortState.key === "dest") {
        folders.sort((a, b) => computeDest(a.path, a.allFiles[0]?.custom_dest || null).localeCompare(computeDest(b.path, b.allFiles[0]?.custom_dest || null)) * sortState.dir);
      }
      for (const folder of folders) {
        const isCollapsed = !searchQuery && collapsedFolders.has(folder.path);
        const checkedCount = folder.allFiles.filter(f => f.checked).length;
        const allChecked = checkedCount === folder.allFiles.length;
        const someChecked = checkedCount > 0 && !allChecked;
        const allLocked = folder.allFiles.every(f => isItemLocked(f.id));
        const allSelected = folder.allFiles.length > 0 && folder.allFiles.every(f => selectedIds.has(f.id));
        const folderSize = folder.allFiles.reduce((s, f) => s + f.size, 0);
        const folderSrc = getFolderSourcePath(folder);

        const uniqueBases = new Set(folder.allFiles.map(f => f.custom_dest || ""));
        let folderDestText = computeDest(folder.path), isCustomFolder = false;
        if (uniqueBases.size > 1) { folderDestText = i18n[settings.lang].mixedDest; isCustomFolder = true; }
        else if ([...uniqueBases][0]) { folderDestText = computeDest(folder.path, [...uniqueBases][0]); isCustomFolder = true; }
        const idsAttr = folder.allFiles.map(f => f.id).join(",");

        rows.push(`
          <tr class="folder-row ${allSelected ? "row-selected" : ""}" data-folder="${escapeHtml(folder.path)}" data-row-type="folder" data-child-ids="${idsAttr}">
            <td style="text-align:center;"><input type="checkbox" class="folder-chk" data-folder="${escapeHtml(folder.path)}" data-child-ids="${idsAttr}" ${allChecked ? "checked" : ""} data-indeterminate="${someChecked}" ${allLocked ? "disabled" : ""}/></td>
            <td></td>
            <td title="${escapeHtml(folder.name)}"><div class="tree-cell" style="padding-inline-start:${depth * 14}px;">
              <button class="chevron-btn" data-toggle-folder="${escapeHtml(folder.path)}">${isCollapsed ? ICONS.chevSide : ICONS.chevDown}</button>
              ${ICONS.folder}<span>${escapeHtml(folder.name)}</span>
              <span class="muted-text" style="font-size:0.68rem;">(${folder.allFiles.length})</span>
            </div></td>
            <td class="path-cell" title="${escapeHtml(folderSrc)}">${escapeHtml(folderSrc)}</td>
            <td class="path-cell ${isCustomFolder ? "custom-dest-cell" : ""}" title="${escapeHtml(folderDestText)}">${isCustomFolder ? '<span class="custom-pin"></span>' : ""}${escapeHtml(folderDestText)}</td>
            <td>${formatBytes(folderSize)}</td>
            <td>—</td>
          </tr>`);
        if (!isCollapsed) walk(folder, depth + 1);
      }
      for (const item of node.files) rows.push(renderFileRow(item, depth * 14 + 16, false));
    }
    walk(tree, 0);
    tbody.innerHTML = rows.join("");
    tbody.querySelectorAll('input.folder-chk[data-indeterminate="true"]').forEach(el => el.indeterminate = true);
  }
}

function getRowIds(tr) {
  if (!tr) return [];
  if (tr.dataset.rowType === "file") return [tr.dataset.id];
  if (tr.dataset.rowType === "folder" && tr.dataset.childIds) return tr.dataset.childIds.split(",").filter(Boolean);
  return [];
}

function updateSelectionClasses() {
  const rows = tbody.children;
  for (let i = 0; i < rows.length; i++) {
    const tr = rows[i];
    const ids = getRowIds(tr);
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
  const tr = e.target.closest("tr");
  if (!tr) return;
  const allRows = Array.from(tbody.children);
  const currIdx = allRows.indexOf(tr);
  const rowIds = getRowIds(tr);

  if (e.shiftKey && lastClickedRowIdx > -1) {
    const [start, end] = [Math.min(lastClickedRowIdx, currIdx), Math.max(lastClickedRowIdx, currIdx)];
    if (!e.ctrlKey && !e.metaKey) selectedIds.clear();
    for (let i = start; i <= end; i++) getRowIds(allRows[i]).forEach(id => selectedIds.add(id));
  } else if (e.ctrlKey || e.metaKey) {
    const allIn = rowIds.every(id => selectedIds.has(id));
    rowIds.forEach(id => allIn ? selectedIds.delete(id) : selectedIds.add(id));
    lastClickedRowIdx = currIdx;
  } else {
    selectedIds.clear(); rowIds.forEach(id => selectedIds.add(id)); lastClickedRowIdx = currIdx;
  }
  updateSelectionClasses();
});

function hideContextMenu() { contextMenu.classList.add("hidden"); }
document.addEventListener("click", (e) => { if (!e.target.closest("#context-menu")) hideContextMenu(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    hideContextMenu();
    aboutModal.classList.add("hidden");
    settingsModal.classList.add("hidden");
    reportModal.classList.add("hidden");
    startupModal.classList.add("hidden");
  }
});

tbody.addEventListener("contextmenu", (e) => {
  const tr = e.target.closest("tr");
  if (!tr) return;
  e.preventDefault();
  const rowIds = getRowIds(tr);
  if (!rowIds.some(id => selectedIds.has(id))) {
    selectedIds.clear(); rowIds.forEach(id => selectedIds.add(id)); updateSelectionClasses();
  }
  document.getElementById("ctx-header").textContent = i18n[settings.lang].ctxHeader(selectedIds.size);
  document.getElementById("ctx-set-dest").disabled = isTransferring;
  document.getElementById("ctx-reset-dest").disabled = isTransferring;
  document.getElementById("ctx-remove").disabled = isTransferring;
  contextMenu.classList.remove("hidden");
  contextMenu.style.left = `${Math.max(6, Math.min(e.clientX, window.innerWidth - (contextMenu.offsetWidth || 200) - 8))}px`;
  contextMenu.style.top = `${Math.max(6, Math.min(e.clientY, window.innerHeight - (contextMenu.offsetHeight || 170) - 8))}px`;
});

document.getElementById("ctx-set-dest").addEventListener("click", async () => {
  hideContextMenu();
  if (isTransferring || !selectedIds.size) return;
  const dir = await open({ directory: true });
  if (dir) { scannedItems.forEach(i => { if (selectedIds.has(i.id)) i.custom_dest = dir; }); renderView(); await verifyDestinationSpace(true); }
});
document.getElementById("ctx-reset-dest").addEventListener("click", async () => {
  hideContextMenu();
  if (isTransferring || !selectedIds.size) return;
  scannedItems.forEach(i => { if (selectedIds.has(i.id)) i.custom_dest = null; });
  renderView(); await verifyDestinationSpace(false);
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
document.getElementById("ctx-remove").addEventListener("click", () => {
  hideContextMenu();
  if (isTransferring || !selectedIds.size) return;
  scannedItems = scannedItems.filter(i => !selectedIds.has(i.id));
  selectedIds.clear(); updateSummary(); renderView(); verifyDestinationSpace(false);
});

tbody.addEventListener("change", async (e) => {
  if (e.target.classList.contains("file-chk")) {
    const id = e.target.dataset.id;
    if (!isItemLocked(id)) await setCheckedForIds(new Set([id]), e.target.checked);
  } else if (e.target.classList.contains("folder-chk")) {
    await setCheckedForIds(new Set((e.target.dataset.childIds || "").split(",").filter(Boolean)), e.target.checked);
  }
});
chkSelectAll.addEventListener("change", async () => { await setCheckedForIds(new Set(getFilteredItems().map(i => i.id)), chkSelectAll.checked); });
chkTreeView.addEventListener("change", () => { isTreeView = chkTreeView.checked; renderView(); });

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
  return {
    id: `p_${Date.now()}`, name, destination: destinationPath,
    is_move: document.querySelector('input[name="mode"]:checked').value === "move",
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
  if (merge) scannedItems.push(...incoming);
  else {
    scannedItems = incoming;
    completedIds.clear(); skippedIds.clear(); erroredIds.clear(); selectedIds.clear();
    if (chosenDestMode === "saved") destinationPath = preset.destination || "";
    else if (chosenDestMode === "new" && newDestPath) destinationPath = newDestPath;
    destInput.value = destinationPath;
    conflictSelect.value = preset.conflict_policy || "ask";
    errorSelect.value = preset.error_policy || "ask";
    const radio = document.querySelector(`input[name="mode"][value="${preset.is_move ? "move" : "copy"}"]`);
    if (radio) radio.checked = true;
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
  if (isTransferring && ready.length > 0) await invoke("enqueue_items", { items: ready.map(stripUiFields) });
  updateSummary(); renderView();
  if (!isTransferring) await verifyDestinationSpace(true);
}
async function addAndScanPaths(paths, fromDragDrop = false) {
  if (!paths || !paths.length) return;
  scanLoader.classList.remove("hidden");
  try {
    const newlyScanned = await invoke("scan_paths", { paths });
    if (!newlyScanned.length) return;
    if (fromDragDrop && destinationPath) {
      pendingDropItems = newlyScanned;
      document.getElementById("drop-modal-desc").textContent = i18n[settings.lang].dropModalDesc(newlyScanned.length);
      document.getElementById("drop-current-dest").textContent = destinationPath;
      dropDestModal.classList.remove("hidden");
      return;
    }
    await commitAddedItems(newlyScanned, null);
  } finally { scanLoader.classList.add("hidden"); }
}
document.getElementById("btn-drop-same").addEventListener("click", async () => { dropDestModal.classList.add("hidden"); const it = pendingDropItems; pendingDropItems = null; if (it) await commitAddedItems(it, null); });
document.getElementById("btn-drop-new").addEventListener("click", async () => {
  dropDestModal.classList.add("hidden");
  const it = pendingDropItems; pendingDropItems = null;
  if (!it) return;
  const dir = await open({ directory: true });
  if (dir) await commitAddedItems(it, dir);
});
document.getElementById("btn-drop-cancel").addEventListener("click", () => { dropDestModal.classList.add("hidden"); pendingDropItems = null; });

listen("tauri://drag-enter", () => dropZone.classList.add("drag-over"));
listen("tauri://drag-leave", () => dropZone.classList.remove("drag-over"));
listen("tauri://drag-drop", (event) => { dropZone.classList.remove("drag-over"); addAndScanPaths(event.payload.paths || [], true); });

document.getElementById("btn-add-files").addEventListener("click", async () => { const f = await open({ multiple: true }); if (f) addAndScanPaths(Array.isArray(f) ? f : [f], false); });
document.getElementById("btn-add-folder").addEventListener("click", async () => { const f = await open({ directory: true, multiple: true }); if (f) addAndScanPaths(Array.isArray(f) ? f : [f], false); });
document.getElementById("btn-clear").addEventListener("click", () => {
  if (isTransferring) return;
  scannedItems = []; selectedIds.clear(); completedIds.clear(); skippedIds.clear(); erroredIds.clear(); collapsedFolders.clear();
  activeFileId = null; resetCharts(); updateSummary(); renderView(); verifyDestinationSpace(false);
});
document.getElementById("btn-dest").addEventListener("click", async () => {
  const dir = await open({ directory: true });
  if (dir) { destinationPath = dir; destInput.value = dir; renderView(); await verifyDestinationSpace(true); }
});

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

listen("transfer-conflict", (event) => {
  const c = event.payload;
  document.getElementById("conflict-desc").textContent = c.file_name;
  document.getElementById("conf-src").textContent = c.src_path;
  document.getElementById("conf-dst").textContent = c.dst_path;
  document.getElementById("conf-apply-all").checked = false;
  conflictModal.classList.remove("hidden");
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
  const toTransfer = sortList(scannedItems).filter(i => i.checked);
  if (!toTransfer.length || !toTransfer.every(i => !!(i.custom_dest || destinationPath))) {
    alert(i18n[settings.lang].alertMissing);
    return;
  }
  completedIds.clear(); skippedIds.clear(); erroredIds.clear();
  errorLogs = []; conflictLogs = [];
  document.getElementById("report-auto-saved-note").classList.add("hidden");
  btnOpenReport.classList.add("hidden");
  updateReportBadge();
  resetCharts();
  isTransferring = true;
  startPulseLoop();
  const isMove = document.querySelector('input[name="mode"]:checked').value === "move";

  btnStart.disabled = true; btnPause.disabled = false; btnCancel.disabled = false;
  cmpBtnStart.disabled = true; cmpBtnPause.disabled = false; cmpBtnCancel.disabled = false;
  renderView();

  await invoke("start_transfer", {
    items: toTransfer.map(stripUiFields), destination: destinationPath, isMove,
    conflictPolicy: conflictSelect.value, errorPolicy: errorSelect.value
  });
}

async function handleTogglePause() {
  isPausedState = await invoke("toggle_pause");
  const txt = isPausedState ? i18n[settings.lang].resume : i18n[settings.lang].pause;
  pauseLabel.textContent = txt; cmpBtnPause.textContent = txt;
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
    const row = tbody.querySelector(`tr[data-id="${activeFileId}"]`);
    if (row) {
      if (!row.classList.contains("done") && !row.classList.contains("skipped") && !row.classList.contains("errored")) {
        row.classList.add("active");
        const c = row.querySelector(".file-chk"); if (c) c.disabled = true;
        const ic = row.querySelector(".tree-cell svg"); if (ic) ic.outerHTML = ICONS.active;
      }
      if (isAutoFollow && !isCompactMode) row.scrollIntoView({ behavior: "smooth", block: "nearest" });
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

  const statusText = p.status === "completed" ? dict.completedMsg : p.status === "cancelled" ? dict.cancelledMsg : p.current_file || "—";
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
    pauseLabel.textContent = dict.pause; cmpBtnPause.textContent = dict.pause;

    lastRunStats = {
      completed: p.completed_count, totalBytes: p.total_transferred,
      avgSpeed: p.avg_speed_bps, elapsed: p.elapsed_seconds, status: p.status
    };
    btnOpenReport.classList.remove("hidden");
    updateReportBadge();
    renderView();
    verifyDestinationSpace(false);

    const hasIssues = errorLogs.length > 0 || conflictLogs.length > 0;
    if (settings.autoReport === "always" || (settings.autoReport === "issues" && hasIssues)) {
      try {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        const savedPath = await invoke("auto_save_report", {
          folder: settings.reportDir || null,
          filename: `Velox_${stamp}.html`,
          content: generateHtmlReport()
        });
        const noteEl = document.getElementById("report-auto-saved-note");
        noteEl.textContent = dict.autoSavedMsg(savedPath);
        noteEl.classList.remove("hidden");
      } catch (_) {}
    }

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
    const veloxFile = args.find(a => a.toLowerCase().endsWith(".velox"));
    if (veloxFile) {
      const preset = await invoke("load_velox_file", { path: veloxFile });
      if (!preset.name) preset.name = getBaseName(veloxFile);
      commitPreset(preset, false, "saved");
    } else {
      await addAndScanPaths(args, false);
    }
  } catch (_) {}
}
// أزرار شريط العنوان المخصص وسحب النافذة
document.getElementById("win-min")?.addEventListener("click", () => invoke("win_minimize"));
document.getElementById("win-max")?.addEventListener("click", () => invoke("win_toggle_maximize"));
document.getElementById("win-close")?.addEventListener("click", () => invoke("win_close"));
document.getElementById("cmp-win-min")?.addEventListener("click", () => invoke("win_minimize"));
document.getElementById("cmp-win-close")?.addEventListener("click", () => invoke("win_close"));

function bindWindowDrag(selector, allowDblClickMax) {
  const el = document.querySelector(selector);
  if (!el) return;
  el.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest("button, select, input, label, a")) return;
    invoke("win_start_dragging");
  });
  if (allowDblClickMax) {
    el.addEventListener("dblclick", (e) => {
      if (e.target.closest("button, select, input, label, a")) return;
      invoke("win_toggle_maximize");
    });
  }
}
// إلغاء قائمة كليك يمين المتصفح الافتراضية في كل الواجهة (مع السماح بها داخل خانة البحث فقط)
document.addEventListener("contextmenu", (e) => {
  if (!e.target.closest("input[type='text']")) {
    e.preventDefault();
  }
});
bindWindowDrag("#custom-titlebar", false);
bindWindowDrag(".compact-top", false);
applySettingsUI();
initColumnResizers();
initPointerReorder();
applyLanguage();
syncBackgroundOptions();
refreshIntegrationStatus();
handleStartupArgs();