const { spawn, execFile } = require("child_process");
const readline = require("readline");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
} = require("timers");

const {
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
  cleanScreenText,
} = require("./utils");
const { buildTooltip } = require("./tooltip");

function defaultRenderSidebarHtml(nonce, initialItems) {
  const tpl = fs.readFileSync(path.join(__dirname, "sidebar.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "sidebar.css"), "utf8");
  const clientJs = fs
    .readFileSync(path.join(__dirname, "sidebar-client.js"), "utf8")
    .replace(/<\/script>/gi, "<\\/script>");
  const safeInitial = JSON.stringify(initialItems || [])
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return tpl
    .replaceAll("{{NONCE}}", nonce)
    .replace("{{CSS}}", css)
    .replace("{{INITIAL_ITEMS}}", safeInitial)
    .replace("{{CLIENT_JS}}", clientJs);
}

function start({ vscode, sbh, renderSidebarHtml = defaultRenderSidebarHtml }) {
  const { vm, sidebar, storage } = sbh;
  const CMD_SIDEBAR = "sbh.hc.sidebar";
  const TICK_MS = 30000;
  const PREFS_KEY = "hc.sidebarPrefs.v1";

  const localHc = path.join(os.homedir(), ".local", "bin", "hc");
  const hcBin = fs.existsSync(localHc) ? localHc : "hc";

  // Focused status bar pills side-by-side (clicking any opens Sidebar)
  const alertItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    903
  );
  alertItem.command = CMD_SIDEBAR;

  const activeItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    902
  );
  activeItem.command = CMD_SIDEBAR;
  activeItem.color = "#7cc4ff";

  const baseItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    900
  );
  baseItem.command = CMD_SIDEBAR;
  baseItem.text = "$(terminal) HC: ...";
  baseItem.tooltip = "Connecting to hc events...";
  baseItem.show();

  const terminals = new Map(); // address -> Terminal
  const prevState = new Map(); // address -> previous status.state
  let prefs = { focus: [], order: [] };

  let evProc = null;
  let rl = null;
  let reconnectTimer = null;
  let tickTimer = null;
  let sidebarOpen = false;
  let stopped = false;

  (async function loadPrefs() {
    try {
      const saved = await storage.global.get(PREFS_KEY);
      if (saved && typeof saved === "object") {
        prefs = {
          focus: Array.isArray(saved.focus) ? saved.focus : [],
          order: Array.isArray(saved.order) ? saved.order : [],
        };
        render();
      }
    } catch {}
  })();

  function persistPrefs(nextPrefs) {
    prefs = {
      focus: Array.isArray(nextPrefs?.focus) ? nextPrefs.focus : [],
      order: Array.isArray(nextPrefs?.order) ? nextPrefs.order : [],
    };
    storage.global.set(PREFS_KEY, prefs).catch(() => {});
  }

  function runHc(args, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
      execFile(
        hcBin,
        args,
        { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            reject(new Error((stderr || err.message || "").trim()));
            return;
          }
          resolve(stdout);
        }
      );
    });
  }

  function sortedLive() {
    const orderIdx = new Map();
    prefs.order.forEach((addr, idx) => orderIdx.set(addr, idx));

    return Array.from(terminals.values())
      .filter((t) => t.state === "live")
      .sort((a, b) => {
        const ia = orderIdx.get(a.address);
        const ib = orderIdx.get(b.address);
        if (ia !== undefined && ib !== undefined) return ia - ib;
        const rDiff = urgencyRank(a) - urgencyRank(b);
        if (rDiff !== 0) return rDiff;
        return getUpdatedMs(b) - getUpdatedMs(a);
      });
  }

  function buildViewModels() {
    const now = Date.now();
    const focusIdx = new Map();
    prefs.focus.forEach((addr, idx) => focusIdx.set(addr, idx));

    return sortedLive().map((t) => {
      const updatedMs = getUpdatedMs(t);
      const fi = focusIdx.get(t.address);
      return {
        address: t.address,
        name: displayName(t),
        agent: getAgent(t),
        state: getStatusState(t) || "live",
        focused: fi !== undefined,
        focusRank: fi !== undefined ? fi : 999999,
        progress: getProgress(t),
        turn: t.turn ?? null,
        age: fmtAge(updatedMs),
        recent: now - updatedMs <= DAY_MS,
        msg: getStatusMsg(t),
        folder: shortFolder(t),
      };
    });
  }

  function syncSidebar() {
    if (!sidebarOpen || stopped) return;
    sidebar.postMessage({ type: "state", items: buildViewModels() }).catch(() => {});
  }

  function render() {
    const live = sortedLive();
    const errored = live.filter((t) => getStatusState(t) === "error");
    const blocked = live.filter((t) => getStatusState(t) === "blocked");
    const alerts = [...errored, ...blocked];
    const working = live.filter((t) => getStatusState(t) === "working");
    const tooltip = buildTooltip(vscode, live);

    if (alerts.length > 0) {
      const first = alerts[0];
      const st = getStatusState(first).toUpperCase();
      const extra = alerts.length > 1 ? ` +${alerts.length - 1}` : "";
      alertItem.text = `$(alert) ${displayName(first)} ${st} ${fmtAge(getUpdatedMs(first))}${extra}`;
      alertItem.backgroundColor = new vscode.ThemeColor(
        errored.length > 0
          ? "statusBarItem.errorBackground"
          : "statusBarItem.warningBackground"
      );
      alertItem.tooltip = tooltip;
      alertItem.show();
    } else {
      alertItem.hide();
    }

    if (working.length > 0) {
      const shown = working.slice(0, 2).map((t) => {
        const p = getProgress(t);
        const tag = p !== null ? `${p}%` : fmtAge(getUpdatedMs(t));
        const fld = shortFolder(t);
        const label =
          fld && fld !== displayName(t) ? `${displayName(t)}(${fld})` : displayName(t);
        return `${label} ${tag}`;
      });
      const extra = working.length > 2 ? ` +${working.length - 2}` : "";
      activeItem.text = `$(sync~spin) ${shown.join(", ")}${extra}`;
      activeItem.tooltip = tooltip;
      activeItem.show();
    } else {
      activeItem.hide();
    }

    const rest = live.length - alerts.length - working.length;
    if (alerts.length === 0 && working.length === 0) {
      baseItem.text = `$(terminal) HC: ${live.length} done`;
    } else if (rest > 0) {
      baseItem.text = `${rest}D`;
    } else {
      baseItem.text = `$(terminal) ${live.length}`;
    }
    baseItem.tooltip = tooltip;
    baseItem.show();

    syncSidebar();
  }

  function attachTerminal(addr) {
    const t = terminals.get(addr);
    const label = t ? `${displayName(t)} (${addr})` : addr;
    const term = vscode.window.createTerminal({ name: `hc: ${label}` });
    term.show();
    term.sendText(`${hcBin} attach ${addr}`);
  }

  async function openSidebarDashboard() {
    const nonce = Math.random().toString(36).slice(2);
    await sidebar.open({
      html: renderSidebarHtml(nonce, buildViewModels()),
      focus: true,
      onClose: (reason) => {
        if (reason !== "replaced") {
          sidebarOpen = false;
        }
      },
    });
    sidebarOpen = true;
    syncSidebar();
    setTimeout(syncSidebar, 300);
  }

  async function notifyTransition(t, oldSt, newSt) {
    if (stopped || t.state !== "live") return;
    if (!newSt || newSt === oldSt) return;

    const label = `${t.address} (${displayName(t)})`;
    const msg = getStatusMsg(t);
    const detail = msg ? `: ${msg.slice(0, 120)}` : "";

    let choice;
    if (newSt === "blocked") {
      choice = await vscode.window.showWarningMessage(
        `HC BLOCKED — ${label}${detail}`,
        "Open Sidebar",
        "Attach"
      );
    } else if (newSt === "error") {
      choice = await vscode.window.showErrorMessage(
        `HC ERROR — ${label}${detail}`,
        "Open Sidebar",
        "Attach"
      );
    } else if (newSt === "done" && (oldSt === "working" || oldSt === "blocked")) {
      choice = await vscode.window.showInformationMessage(
        `HC DONE — ${label}${detail}`,
        "Open Sidebar",
        "Attach"
      );
    } else {
      return;
    }

    if (choice === "Open Sidebar") await openSidebarDashboard();
    else if (choice === "Attach") attachTerminal(t.address);
  }

  function applySnapshot(list) {
    const nextAddrs = new Set();
    for (const t of list) {
      nextAddrs.add(t.address);
      terminals.set(t.address, t);
      prevState.set(t.address, getStatusState(t));
    }
    for (const addr of Array.from(terminals.keys())) {
      if (!nextAddrs.has(addr)) {
        terminals.delete(addr);
        prevState.delete(addr);
      }
    }
    render();
  }

  async function syncSingleTerminal(addr, notifyOnChange) {
    try {
      const out = await runHc(["get", addr, "--json"]);
      const full = JSON.parse(out);
      const oldSt = prevState.get(addr) ?? null;
      const newSt = getStatusState(full);
      terminals.set(addr, full);
      prevState.set(addr, newSt);
      render();
      if (notifyOnChange) notifyTransition(full, oldSt, newSt);
    } catch {
      // Terminal may already be removed
    }
  }

  function handleStreamLine(line) {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    if (Array.isArray(msg.terminals)) {
      applySnapshot(msg.terminals);
      return;
    }
    if (msg.method === "missed" && Array.isArray(msg.params?.terminals)) {
      applySnapshot(msg.params.terminals);
      return;
    }
    if (msg.method === "heartbeat") return;
    if (msg.method !== "event" || !msg.params) return;

    const { terminal: addr, type, data } = msg.params;
    if (!addr) return;

    if (type === "created" && data) {
      terminals.set(addr, data);
      prevState.set(addr, getStatusState(data));
      render();
    } else if (type === "removed") {
      terminals.delete(addr);
      prevState.delete(addr);
      render();
    } else if (type === "finished") {
      const existing = terminals.get(addr);
      if (existing) {
        existing.state = "finished";
        if (data) Object.assign(existing, data);
      }
      render();
    } else if (type === "status") {
      syncSingleTerminal(addr, true);
    } else if (
      type === "foreground" ||
      type === "title" ||
      type === "labels" ||
      type === "turn" ||
      type === "restarted" ||
      type === "lost"
    ) {
      syncSingleTerminal(addr, false);
    }
  }

  function startEventsStream() {
    if (stopped) return;
    evProc = spawn(hcBin, ["events", "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    rl = readline.createInterface({ input: evProc.stdout, crlfDelay: Infinity });
    rl.on("line", handleStreamLine);

    evProc.on("close", () => {
      if (rl) {
        rl.close();
        rl = null;
      }
      evProc = null;
      if (stopped) return;
      alertItem.hide();
      activeItem.hide();
      baseItem.text = "$(warning) HC: reconnecting...";
      baseItem.show();
      reconnectTimer = setTimeout(startEventsStream, 2000);
    });

    evProc.on("error", (err) => {
      baseItem.text = "$(warning) HC: err";
      baseItem.tooltip = `hc events failed: ${err.message}`;
      baseItem.show();
    });
  }

  const sidebarMsgDisp = sidebar.onMessage(async (msg) => {
    if (!msg || stopped) return;
    sidebarOpen = true;
    if (msg.type === "ready") {
      syncSidebar();
    } else if (msg.type === "refresh") {
      try {
        const out = await runHc(["ls", "--json"]);
        const parsed = JSON.parse(out);
        if (Array.isArray(parsed.terminals)) {
          const liveAddrs = new Set(
            parsed.terminals
              .filter((t) => t.state === "live")
              .map((t) => t.address)
          );
          for (const addr of Array.from(terminals.keys())) {
            if (!liveAddrs.has(addr)) {
              terminals.delete(addr);
              prevState.delete(addr);
            }
          }
          await Promise.all(
            Array.from(liveAddrs).map((addr) => syncSingleTerminal(addr, false))
          );
        }
      } catch {}
      if (!evProc) startEventsStream();
      render();
      syncSidebar();
    } else if (msg.type === "readInline" && msg.address) {
      try {
        const raw = await runHc(["read", "--lines", "40", msg.address], 8000);
        await sidebar.postMessage({
          type: "screen",
          address: msg.address,
          text: cleanScreenText(raw),
        });
      } catch (e) {
        await sidebar.postMessage({
          type: "screen",
          address: msg.address,
          text: `Error: ${e.message}`,
        });
      }
    } else if (msg.type === "attach" && msg.address) {
      attachTerminal(msg.address);
    } else if (msg.type === "savePrefs") {
      persistPrefs(msg);
      syncSidebar();
    }
  });

  const sidebarCmdDisp = vscode.commands.registerCommand(CMD_SIDEBAR, async () => {
    await openSidebarDashboard();
  });

  vm.onStop(() => {
    stopped = true;
    if (tickTimer) clearInterval(tickTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (rl) rl.close();
    if (evProc) {
      try {
        evProc.kill();
      } catch {}
    }
    if (sidebarOpen) {
      sidebar.close().catch(() => {});
    }
    sidebarMsgDisp.dispose();
    sidebarCmdDisp.dispose();
    alertItem.dispose();
    activeItem.dispose();
    baseItem.dispose();
  });

  tickTimer = setInterval(render, TICK_MS);
  startEventsStream();
}

module.exports = { start, defaultRenderSidebarHtml };
