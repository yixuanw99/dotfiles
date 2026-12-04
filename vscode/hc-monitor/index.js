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
  truncText,
  cleanScreenText,
  resolveFinishedCwd,
  detectResumeCommands,
} = require("./utils");
const { buildTooltip } = require("./tooltip");
const { createAttachPty } = require("./attach-pty");

function defaultRenderSidebarHtml(nonce, initialState) {
  const tpl = fs.readFileSync(path.join(__dirname, "sidebar.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "sidebar.css"), "utf8");
  const clientJs = fs
    .readFileSync(path.join(__dirname, "sidebar-client.js"), "utf8")
    .replace(/<\/script>/gi, "<\\/script>");
  const safeInitial = JSON.stringify(initialState || { items: [], finishedItems: [] })
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return tpl
    .replaceAll("{{NONCE}}", nonce)
    .replace("{{CSS}}", css)
    .replace("{{INITIAL_STATE}}", safeInitial)
    .replace("{{CLIENT_JS}}", clientJs);
}

function start({ vscode, sbh, renderSidebarHtml = defaultRenderSidebarHtml }) {
  const { vm, sidebar, storage } = sbh;
  const CMD_SIDEBAR = "sbh.hc.sidebar";
  const TICK_MS = 30000;
  const PREFS_KEY = "hc.sidebarPrefs.v1";

  const localHc = path.join(os.homedir(), ".local", "bin", "hc");
  const hcBin = fs.existsSync(localHc) ? localHc : "hc";

  // Compact status bar pills (clicking any opens Sidebar)
  const alertItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    901
  );
  alertItem.command = CMD_SIDEBAR;

  const baseItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    900
  );
  baseItem.command = CMD_SIDEBAR;
  baseItem.text = "$(terminal) HC: ...";
  baseItem.tooltip = "Connecting to hc events...";
  baseItem.show();

  const terminals = new Map(); // address -> live Terminal
  const finishedMap = new Map(); // address -> finished Terminal
  const prevState = new Map(); // address -> previous status.state
  const closedAddrs = new Set(); // addresses that have finished/removed until recreated
  const attachedTerminals = new Map(); // address -> vscode.Terminal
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

  function buildFinishedViewModels() {
    return Array.from(finishedMap.values())
      .sort((a, b) => {
        const ta = a.finished_ms || a.status_ms || a.created_ms || 0;
        const tb = b.finished_ms || b.status_ms || b.created_ms || 0;
        return tb - ta;
      })
      .slice(0, 20)
      .map((t) => {
        const ts = t.finished_ms || t.status_ms || t.created_ms || Date.now();
        const cwd = resolveFinishedCwd(t);
        return {
          address: t.address,
          name: displayName(t),
          folder: path.basename(cwd) || shortFolder(t),
          age: fmtAge(ts),
          exitCode: t.exit_code ?? null,
          reason: t.reason || "exited",
        };
      });
  }

  function buildInitialState() {
    return {
      items: buildViewModels(),
      finishedItems: buildFinishedViewModels(),
    };
  }

  function syncSidebar() {
    if (!sidebarOpen || stopped) return;
    sidebar
      .postMessage({ type: "state", ...buildInitialState() })
      .catch(() => {});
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
      alertItem.text = `$(alert) ${truncText(displayName(first), 14)} ${st} ${fmtAge(getUpdatedMs(first))}${extra}`;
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
      const first = working[0];
      const p = getProgress(first);
      const tag = p !== null ? `${p}%` : fmtAge(getUpdatedMs(first));
      const extra = working.length > 1 ? ` +${working.length - 1}` : "";
      baseItem.text = `$(sync~spin) ${truncText(displayName(first), 14)} ${tag}${extra}`;
      baseItem.color = "#7cc4ff";
      baseItem.tooltip = tooltip;
      baseItem.show();
    } else if (alerts.length > 0) {
      baseItem.hide();
    } else {
      baseItem.text = `$(terminal) HC: ${live.length} done`;
      baseItem.color = undefined;
      baseItem.tooltip = tooltip;
      baseItem.show();
    }

    syncSidebar();
  }

  function findOpenAttachTerminal(addr) {
    const tracked = attachedTerminals.get(addr);
    const liveList = vscode.window.terminals || [];
    if (tracked && tracked.exitStatus === undefined && liveList.includes(tracked)) {
      return tracked;
    }
    const suffix = `(${addr})`;
    const found = liveList.find(
      (term) =>
        term.exitStatus === undefined &&
        typeof term.name === "string" &&
        term.name.startsWith("hc: ") &&
        term.name.endsWith(suffix)
    );
    if (found) {
      attachedTerminals.set(addr, found);
      return found;
    }
    attachedTerminals.delete(addr);
    return null;
  }

  function attachTerminal(addr) {
    const existing = findOpenAttachTerminal(addr);
    if (existing) {
      existing.show(false);
      return;
    }
    const t = terminals.get(addr);
    const label = t ? `${displayName(t)} (${addr})` : addr;
    // Use a Pseudoterminal (`pty`) instead of `shellPath` so ms-python.vscode-python-envs
    // skips terminal auto-activation (`conda activate base`) when attaching to `hc`.
    const term = vscode.window.createTerminal({
      name: `hc: ${label}`,
      pty: createAttachPty(vscode, hcBin, addr),
    });
    attachedTerminals.set(addr, term);
    term.show(false);
  }

  async function reopenFinished(addr) {
    const t = finishedMap.get(addr);
    if (!t) return;
    const cwd = resolveFinishedCwd(t);
    const shortDir = path.basename(cwd) || cwd;
    const raw = await runHc(["read", "--lines", "25", addr], 5000).catch(() => "");
    const { claudeId, agyId } = detectResumeCommands(raw);

    const picks = [];
    if (claudeId) {
      picks.push({
        label: `$(history) Resume Claude (${claudeId.slice(0, 8)}…)`,
        description: shortDir,
        detail: `claude --resume ${claudeId}`,
        argv: ["claude", "--resume", claudeId],
      });
    }
    if (agyId) {
      picks.push({
        label: `$(history) Resume Agy (${agyId.slice(0, 8)}…)`,
        description: shortDir,
        detail: `agy --conversation=${agyId}`,
        argv: ["agy", `--conversation=${agyId}`],
      });
    }
    picks.push({
      label: `$(terminal) Reopen shell in ${shortDir}`,
      description: cwd,
      argv: [],
    });

    const choice = await vscode.window.showQuickPick(picks, {
      placeHolder: `Reopen finished terminal: ${displayName(t)} (${addr})`,
    });
    if (!choice) return;

    const args = ["run", "--bg", "--keep", "--json", "--cwd", cwd];
    const candidateName = typeof t.name === "string" ? t.name.trim() : "";
    const liveNameTaken = Array.from(terminals.values()).some(
      (x) => x.name === candidateName
    );
    if (candidateName && /^[a-zA-Z0-9_-]{1,32}$/.test(candidateName) && !liveNameTaken) {
      args.push("--name", candidateName);
    }
    if (choice.argv.length > 0) {
      args.push("--", ...choice.argv);
    }

    try {
      const out = await runHc(args, 10000);
      const created = JSON.parse(out);
      if (created && created.address) {
        closedAddrs.delete(created.address);
        terminals.set(created.address, created);
        prevState.set(created.address, getStatusState(created));
        render();
        attachTerminal(created.address);
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Reopen failed: ${e.message}`);
    }
  }

  async function openSidebarDashboard({ focus = true } = {}) {
    const nonce = Math.random().toString(36).slice(2);
    await sidebar.open({
      html: renderSidebarHtml(nonce, buildInitialState()),
      focus,
      onClose: (reason) => {
        if (reason !== "replaced") {
          sidebarOpen = false;
          if (reason === "closed" && !stopped) {
            setTimeout(() => {
              if (!stopped && !sidebarOpen) {
                openSidebarDashboard({ focus: false }).catch(() => {});
              }
            }, 50);
          }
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
    const nextLive = new Set();
    const nextFinished = new Set();
    for (const t of list) {
      if (t.state === "live") {
        nextLive.add(t.address);
        closedAddrs.delete(t.address);
        finishedMap.delete(t.address);
        terminals.set(t.address, t);
        prevState.set(t.address, getStatusState(t));
      } else {
        nextFinished.add(t.address);
        closedAddrs.add(t.address);
        terminals.delete(t.address);
        prevState.delete(t.address);
        finishedMap.set(t.address, t);
      }
    }
    for (const addr of Array.from(terminals.keys())) {
      if (!nextLive.has(addr)) {
        terminals.delete(addr);
        prevState.delete(addr);
      }
    }
    for (const addr of Array.from(finishedMap.keys())) {
      if (!nextFinished.has(addr)) {
        finishedMap.delete(addr);
      }
    }
    render();
  }

  async function syncSingleTerminal(addr, notifyOnChange) {
    if (closedAddrs.has(addr)) return;
    try {
      const out = await runHc(["get", addr, "--json"]);
      if (closedAddrs.has(addr)) return;
      const full = JSON.parse(out);
      if (full.state !== "live") {
        closedAddrs.add(addr);
        terminals.delete(addr);
        prevState.delete(addr);
        finishedMap.set(addr, full);
        render();
        return;
      }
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
      closedAddrs.delete(addr);
      finishedMap.delete(addr);
      terminals.set(addr, data);
      prevState.set(addr, getStatusState(data));
      render();
    } else if (type === "removed") {
      closedAddrs.add(addr);
      terminals.delete(addr);
      prevState.delete(addr);
      finishedMap.delete(addr);
      render();
    } else if (type === "finished") {
      closedAddrs.add(addr);
      const prev = terminals.get(addr);
      terminals.delete(addr);
      prevState.delete(addr);
      const merged = Object.assign({}, prev || { address: addr }, data || {}, {
        address: addr,
        state: "finished",
      });
      if (!merged.finished_ms) merged.finished_ms = Date.now();
      finishedMap.set(addr, merged);
      render();
    } else if (type === "status") {
      syncSingleTerminal(addr, true);
    } else if (type === "restarted") {
      closedAddrs.delete(addr);
      finishedMap.delete(addr);
      syncSingleTerminal(addr, false);
    } else if (
      type === "foreground" ||
      type === "title" ||
      type === "labels" ||
      type === "turn" ||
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
      baseItem.color = undefined;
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
        const out = await runHc(["ls", "--all", "--json"]);
        const parsed = JSON.parse(out);
        if (Array.isArray(parsed.terminals)) {
          const liveAddrs = new Set();
          const finAddrs = new Set();
          for (const t of parsed.terminals) {
            if (t.state === "live") {
              liveAddrs.add(t.address);
              closedAddrs.delete(t.address);
              finishedMap.delete(t.address);
            } else {
              finAddrs.add(t.address);
              closedAddrs.add(t.address);
              if (!finishedMap.has(t.address)) {
                finishedMap.set(t.address, t);
              }
            }
          }
          for (const addr of Array.from(terminals.keys())) {
            if (!liveAddrs.has(addr)) {
              terminals.delete(addr);
              prevState.delete(addr);
            }
          }
          for (const addr of Array.from(finishedMap.keys())) {
            if (!finAddrs.has(addr)) {
              finishedMap.delete(addr);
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
    } else if (msg.type === "reopenFinished" && msg.address) {
      await reopenFinished(msg.address);
    } else if (msg.type === "savePrefs") {
      persistPrefs(msg);
      syncSidebar();
    }
  });

  const closeTermDisp =
    typeof vscode.window.onDidCloseTerminal === "function"
      ? vscode.window.onDidCloseTerminal((closed) => {
          for (const [addr, term] of attachedTerminals.entries()) {
            if (term === closed) {
              attachedTerminals.delete(addr);
            }
          }
        })
      : { dispose() {} };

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
    closeTermDisp.dispose();
    sidebarMsgDisp.dispose();
    sidebarCmdDisp.dispose();
    alertItem.dispose();
    baseItem.dispose();
  });

  tickTimer = setInterval(render, TICK_MS);
  startEventsStream();
  openSidebarDashboard({ focus: false }).catch(() => {});
}

module.exports = { start, defaultRenderSidebarHtml };
