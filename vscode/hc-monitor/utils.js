const fs = require("fs");
const os = require("os");
const path = require("path");

const DAY_MS = 24 * 60 * 60 * 1000;

function getStatusState(t) {
  if (!t || !t.status) return null;
  return typeof t.status === "string" ? t.status : t.status.state || null;
}

function getStatusMsg(t) {
  if (!t || !t.status || typeof t.status === "string") return "";
  return (t.status.msg || "").replace(/\s+/g, " ").trim();
}

function getProgress(t) {
  if (!t || !t.status || typeof t.status === "string") return null;
  return typeof t.status.progress === "number" ? t.status.progress : null;
}

function getAgent(t) {
  const raw = t.status?.app || t.foreground?.name || t.agent || "shell";
  if (raw === "claude-code") return "claude";
  if (raw === "antigravity") return "agy";
  return raw;
}

function displayName(t) {
  return (
    t.name ||
    t.labels?.where ||
    t.where ||
    path.basename(t.foreground?.cwd || t.cwd || "") ||
    t.address
  );
}

function shortFolder(t) {
  const cwd = t.foreground?.cwd || t.cwd || "";
  return cwd ? path.basename(cwd) : "";
}

function getUpdatedMs(t) {
  return t.status_ms || t.created_ms || Date.now();
}

function fmtAge(ms) {
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 60) return "<1m";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function urgencyRank(t) {
  const st = getStatusState(t);
  if (st === "error") return 0;
  if (st === "blocked") return 1;
  if (st === "working") return 2;
  if (st === "done") return 3;
  return 4;
}

function escHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncText(s, maxLen) {
  const str = String(s || "");
  return str.length > maxLen ? `${str.slice(0, maxLen - 1)}…` : str;
}

function cleanScreenText(raw) {
  const noAnsi = String(raw || "")
    .replace(/\r\n/g, "\n")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  const lines = noAnsi.split("\n").map((line) => {
    let s = line.replace(/[ \t]+$/, "");
    // Collapse ultra-wide TUI divider bars so they stay on a single line in narrow sidebars
    s = s.replace(/([─━═\-])\1{23,}/g, (_, ch) => ch.repeat(26));
    // Collapse huge right-align spaces used by TUI status bars
    s = s.replace(/^ {24,}/, "  ");
    return s;
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function resolveFinishedCwd(t) {
  const candidates = [];
  if (t && typeof t.title === "string") {
    const m = t.title.match(/:\s*(~(?:\/[^\r\n]*)?|\/[^\r\n]+)$/);
    if (m) {
      let dir = m[1].trim();
      if (dir === "~") dir = os.homedir();
      else if (dir.startsWith("~/")) dir = path.join(os.homedir(), dir.slice(2));
      candidates.push(dir);
    }
  }
  if (t && typeof t.cwd === "string" && t.cwd) {
    candidates.push(t.cwd);
  }
  candidates.push(os.homedir());

  for (const dir of candidates) {
    try {
      if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {}
  }
  return os.homedir();
}

function detectResumeCommands(screenText) {
  const text = String(screenText || "");
  let claudeId = null;
  let agyId = null;
  const claudeRe = /claude\s+--resume\s+([A-Za-z0-9_-]+)/g;
  let m;
  while ((m = claudeRe.exec(text)) !== null) {
    claudeId = m[1];
  }
  const agyRe = /agy\s+--conversation=([A-Za-z0-9_-]+)/g;
  while ((m = agyRe.exec(text)) !== null) {
    agyId = m[1];
  }
  return { claudeId, agyId };
}

module.exports = {
  DAY_MS,
  getStatusState,
  getStatusMsg,
  getProgress,
  getAgent,
  displayName,
  shortFolder,
  getUpdatedMs,
  fmtAge,
  urgencyRank,
  escHtml,
  truncText,
  cleanScreenText,
  resolveFinishedCwd,
  detectResumeCommands,
};
