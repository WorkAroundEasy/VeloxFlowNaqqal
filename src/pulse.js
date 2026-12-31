import { i18n } from "./locales.js";
import { escapeHtml, formatBytes } from "./utils.js";

const PULSE_LEN = 110;
export const HISTORY_BUCKETS = 200;

export const pulseState = {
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

export const speedHistory = {
  buckets: new Array(HISTORY_BUCKETS).fill(null),
  lastIdx: -1,
  maxSpeed: 1024 * 1024
};

let getCtxFn = () => ({
  pulseBar: true,
  theme: "dark",
  isCompactMode: false,
  isTransferring: false,
  isPausedState: false
});

export function configurePulseContext(fn) {
  getCtxFn = fn;
}

export function drawActivePulseCanvas() {
  const c = getCtxFn();
  if (!c.pulseBar) return;
  drawPulseOnCanvas(document.getElementById(c.isCompactMode ? "compact-pulse-canvas" : "total-pulse-canvas"));
}

export function startPulseLoop() {
  if (pulseState.rafId === null) {
    pulseState.rafId = requestAnimationFrame(animatePulse);
  }
}

export function stopPulseLoop() {
  if (pulseState.rafId !== null) {
    cancelAnimationFrame(pulseState.rafId);
    pulseState.rafId = null;
  }
}

export function resetCharts() {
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

export function recordSpeedHistory(percent, speedBps) {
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

  const isDark = getCtxFn().theme === "dark";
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
    grad.addColorStop(0, "#306fec");
    grad.addColorStop(0.55, "#0ea9d6");
    grad.addColorStop(1, "#22d3ee");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, fillW, h);
  } else {
    const baseGrad = ctx.createLinearGradient(0, 0, fillW, 0);
    baseGrad.addColorStop(0, isDark ? "rgba(48, 111, 236, 0.30)" : "rgba(37, 99, 235, 0.22)");
    baseGrad.addColorStop(1, isDark ? "rgba(34, 211, 238, 0.34)" : "rgba(14, 169, 214, 0.28)");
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
    waveGrad.addColorStop(0, "rgba(34, 211, 238, 0.88)");
    waveGrad.addColorStop(0.55, "rgba(14, 169, 214, 0.64)");
    waveGrad.addColorStop(1, "rgba(48, 111, 236, 0.38)");
    ctx.fillStyle = waveGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) * 0.5;
      const midY = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    ctx.strokeStyle = isDark ? "#67e8f9" : "#1d4ed8";
    ctx.lineWidth = 1.6 * dpr;
    ctx.stroke();

    ctx.fillStyle = "rgba(103, 232, 249, 0.90)";
    ctx.fillRect(Math.max(0, fillW - 2 * dpr), 0, 2 * dpr, h);
  }
  ctx.restore();
}

function animatePulse(now) {
  pulseState.rafId = null;
  const c = getCtxFn();
  const effectiveTarget = (c.isTransferring && !c.isPausedState) ? pulseState.targetSpeed : 0;
  pulseState.displaySpeed += (effectiveTarget - pulseState.displaySpeed) * 0.14;
  pulseState.displayPercent += (pulseState.targetPercent - pulseState.displayPercent) * 0.18;

  if (now - pulseState.lastTick >= 34) {
    pulseState.lastTick = now;
    pulseState.phase += 0.28;
    const ripple = (c.isTransferring && !c.isPausedState && pulseState.displaySpeed > 0)
      ? Math.sin(pulseState.phase) * pulseState.displaySpeed * 0.035
      : 0;
    pulseState.samples.shift();
    pulseState.samples.push(Math.max(0, pulseState.displaySpeed + ripple));
    const peak = Math.max(...pulseState.samples, 512 * 1024);
    pulseState.maxScale += (peak * 1.2 - pulseState.maxScale) * 0.08;
  }

  drawActivePulseCanvas();

  const settled = !c.isTransferring && Math.abs(pulseState.targetPercent - pulseState.displayPercent) < 0.15;
  if (!settled) {
    pulseState.rafId = requestAnimationFrame(animatePulse);
  } else {
    pulseState.displayPercent = pulseState.targetPercent;
    drawActivePulseCanvas();
  }
}

export function buildSpeedSvgChart(lang = "ar") {
  const dict = i18n[lang] || i18n.ar;
  const w = 800, h = 150, pad = 16;
  const maxS = Math.max(speedHistory.maxSpeed * 1.1, 512 * 1024);
  const validCount = Math.max(speedHistory.lastIdx + 1, 0);
  if (validCount < 2) {
    return `<div style="text-align:center;color:#8496ab;padding:24px;font-size:13px;">${escapeHtml(dict.noChartData)}</div>`;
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
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:150px;display:block;background:#071521;border-radius:8px;border:1px solid #1a3150;">
      <defs>
        <linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#22d3ee" stop-opacity="0.65"/>
          <stop offset="100%" stop-color="#306fec" stop-opacity="0.06"/>
        </linearGradient>
      </defs>
      <line x1="${pad}" y1="${h / 2}" x2="${w - pad}" y2="${h / 2}" stroke="#1a3150" stroke-dasharray="4 4"/>
      <polygon points="${areaPts}" fill="url(#gArea)"/>
      <polyline points="${linePts}" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linejoin="round"/>
      <text x="${pad + 4}" y="14" fill="#84a0c2" font-size="11">Peak: ${escapeHtml(formatBytes(speedHistory.maxSpeed))}/s</text>
      <text x="${w - pad - 4}" y="${h - 4}" text-anchor="end" fill="#84a0c2" font-size="10">0% — 100%</text>
    </svg>`;
}
