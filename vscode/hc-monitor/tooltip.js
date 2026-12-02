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
  escHtml,
  truncText,
} = require("./utils");

function buildTooltip(vscode, live) {
  const md = new vscode.MarkdownString();
  md.supportHtml = true;
  md.supportThemeIcons = true;

  const alerts = live.filter((t) => {
    const st = getStatusState(t);
    return st === "error" || st === "blocked";
  });
  const working = live.filter((t) => getStatusState(t) === "working");

  const summaryParts = [];
  if (alerts.length > 0) summaryParts.push(`${alerts.length} blocked`);
  if (working.length > 0) summaryParts.push(`${working.length} working`);
  const doneCount = live.length - alerts.length - working.length;
  if (doneCount > 0 || summaryParts.length === 0) {
    summaryParts.push(`${doneCount} done`);
  }

  md.appendMarkdown(
    `<b>HC Monitor</b> <span style="color:#8c8c8c;">· ${escHtml(summaryParts.join(" · "))}</span>\n\n<hr/>\n\n`
  );

  const now = Date.now();
  const recent = live.filter(
    (t) =>
      now - getUpdatedMs(t) <= DAY_MS ||
      getStatusState(t) === "working" ||
      getStatusState(t) === "blocked" ||
      getStatusState(t) === "error"
  );
  const shown = (recent.length > 0 ? recent : live).slice(0, 7);
  const hiddenCount = live.length - shown.length;

  if (shown.length > 0) {
    let rows = "";
    for (let i = 0; i < shown.length; i++) {
      const t = shown[i];
      const st = getStatusState(t) || "live";
      let iconHtml = '<span style="color:#7ee2b8;">$(check)</span>';
      if (st === "error") {
        iconHtml = '<span style="color:#f48771;">$(error)</span>';
      } else if (st === "blocked") {
        iconHtml = '<span style="color:#cca700;">$(alert)</span>';
      } else if (st === "working") {
        iconHtml = '<span style="color:#7cc4ff;">$(sync~spin)</span>';
      }

      const p = getProgress(t);
      const prog = p !== null ? ` · ${p}%` : "";
      const rawNote = getStatusMsg(t) || shortFolder(t) || "-";
      const note = escHtml(truncText(rawNote, 40));
      const name = escHtml(truncText(displayName(t), 15));
      const subMeta = escHtml(`${getAgent(t)} · ${fmtAge(getUpdatedMs(t))}${prog}`);

      rows +=
        `<tr>` +
        `<td width="150">${iconHtml} <b>${name}</b><br/><span style="color:#8c8c8c;">${subMeta}</span></td>` +
        `<td width="310"><span style="color:#d4d4d4;">${note}</span></td>` +
        `</tr>`;
      if (i < shown.length - 1) {
        rows +=
          '<tr><td colspan="2"><span style="color:#4e4e4e;">──────────────────────────────────</span></td></tr>';
      }
    }
    md.appendMarkdown(`<table>${rows}</table>\n\n<hr/>\n\n`);
  }

  if (hiddenCount > 0) {
    md.appendMarkdown(
      `<span style="color:#8c8c8c;"><i>+${hiddenCount} older · Click to open Sidebar</i></span>`
    );
  } else {
    md.appendMarkdown(
      `<span style="color:#8c8c8c;"><i>Click to open Sidebar</i></span>`
    );
  }
  return md;
}

module.exports = { buildTooltip };
