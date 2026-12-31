import { i18n } from "./locales.js";

let sharedAudioCtx = null;

export function playCompletionChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume().catch(() => {});
    }
    const now = sharedAudioCtx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.11 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.45);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.5);
    });
  } catch (_) {}
}

export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i > 1 ? 2 : 1)} ${units[i]}`;
}

export function formatDate(ms, lang = "ar") {
  if (!ms) return "—";
  const loc = i18n[lang]?.locale || "en-GB";
  return new Date(ms).toLocaleString(loc, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function formatClock(ms, lang = "ar") {
  if (!ms) return "—";
  const loc = i18n[lang]?.locale || "en-GB";
  return new Date(ms).toLocaleTimeString(loc, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

export function formatTime(secs) {
  return `${Math.floor(secs / 60).toString().padStart(2, "0")}:${(secs % 60).toString().padStart(2, "0")}`;
}

export function getParentDir(fullPath) {
  const norm = fullPath.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx > -1 ? norm.slice(0, idx).replace(/\//g, "\\") : fullPath;
}

export function getBaseName(fullPath) {
  return (fullPath.replace(/\\/g, "/").split("/").pop() || "list").replace(/\.(velox|json)$/i, "");
}

export function getVolumeRoot(path) {
  if (!path) return "";
  const norm = path.replace(/\//g, "\\").toLowerCase();
  if (norm.startsWith("\\\\")) {
    const parts = norm.slice(2).split("\\");
    return parts.length >= 2 ? `\\\\${parts[0]}\\${parts[1]}` : norm;
  }
  return norm.length >= 2 && norm[1] === ":" ? norm.slice(0, 2) : "";
}

export function parsePatternList(raw) {
  return String(raw || "")
    .split(/[,;\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

export function jsMatchesGlob(pattern, text) {
  const p = pattern.replace(/\//g, "\\").toLowerCase();
  const t = text.replace(/\//g, "\\").toLowerCase();
  let pi = 0, ti = 0, star = -1, match = 0;
  while (ti < t.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === t[ti])) { pi++; ti++; }
    else if (pi < p.length && p[pi] === "*") { star = pi++; match = ti; }
    else if (star !== -1) { pi = star + 1; ti = ++match; }
    else return false;
  }
  while (pi < p.length && p[pi] === "*") pi++;
  return pi === p.length;
}
