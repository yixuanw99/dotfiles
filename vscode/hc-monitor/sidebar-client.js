(function () {
  const vscode = acquireVsCodeApi();
  const initialState = window.__HC_INITIAL_STATE__ || {};
  let items = initialState.items || [];
  let finishedItems = initialState.finishedItems || [];
  const screens = {};
  const expandedScreen = {};
  let scrollBottomAddr = null;
  let dragAddr = null;
  let isDragging = false;
  let pendingState = null;
  const collapsed = {
    focus: false,
    attention: false,
    working: false,
    recent: false,
    older: true,
    finished: true,
  };

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function iconHtmlFor(t) {
    if (t.state === "error") return '<span class="ico error">✕</span>';
    if (t.state === "blocked") return '<span class="ico blocked">⚠</span>';
    if (t.state === "working") return '<span class="ico working" aria-hidden="true"></span>';
    return '<span class="ico done">✓</span>';
  }

  function renderCard(t, secKey) {
    const stateCls =
      t.state === "error"
        ? "error"
        : t.state === "blocked"
        ? "blocked"
        : t.state === "working"
        ? "working"
        : "done";
    const cls = secKey === "focus" ? stateCls + " focus-card" : stateCls;
    const isOpen = !!expandedScreen[t.address];
    const progText = t.progress !== null ? " · " + t.progress + "%" : "";
    const progHtml =
      t.progress !== null
        ? '<div class="prog-track"><div class="prog-fill" style="width:' +
          Math.max(0, Math.min(100, t.progress)) +
          '%"></div></div>'
        : "";
    const metaParts = [t.agent];
    if (t.folder) metaParts.push(t.folder);
    metaParts.push(t.age + " ago");
    if (t.turn !== null) metaParts.push("t" + t.turn);
    const msgHtml = t.msg
      ? '<div class="msg' + (isOpen ? " full" : "") + '">' + esc(t.msg) + "</div>"
      : "";
    const screenHtml = isOpen
      ? '<pre class="screen" data-addr="' +
        esc(t.address) +
        '">' +
        esc(screens[t.address] || "Loading...") +
        "</pre>"
      : "";
    const pinBtn =
      '<button class="pin-btn' +
      (t.focused ? " pinned" : "") +
      '" data-action="togglePin" data-addr="' +
      esc(t.address) +
      '" title="' +
      (t.focused ? "Unpin from FOCUS" : "Pin to FOCUS") +
      '">' +
      (t.focused ? "★" : "☆") +
      "</button>";

    const readBtn =
      '<button class="read-btn' +
      (isOpen ? " open" : "") +
      '" data-action="readInline" data-addr="' +
      esc(t.address) +
      '" title="Preview screen">' +
      (isOpen ? "Hide" : "Read") +
      "</button>";

    return (
      '<div class="card ' +
      cls +
      '" data-card-addr="' +
      esc(t.address) +
      '" data-sec="' +
      secKey +
      '">' +
      '<div class="card-drag" draggable="true" data-attach-addr="' +
      esc(t.address) +
      '" data-drag-addr="' +
      esc(t.address) +
      '" data-sec="' +
      secKey +
      '" title="Click to attach">' +
      '<div class="card-top">' +
      '<span class="card-name"><span class="grip">⋮⋮</span>' +
      iconHtmlFor(t) +
      " " +
      esc(t.name) +
      ' <span class="card-addr">· ' +
      esc(t.address) +
      "</span></span>" +
      '<span class="card-btns">' +
      pinBtn +
      readBtn +
      "</span>" +
      "</div>" +
      '<div class="meta">' +
      esc(metaParts.join(" · ") + progText) +
      "</div>" +
      progHtml +
      msgHtml +
      "</div>" +
      screenHtml +
      "</div>"
    );
  }

  function renderStandbyRow(t) {
    const isOpen = !!expandedScreen[t.address];
    const screenHtml = isOpen
      ? '<pre class="screen" data-addr="' +
        esc(t.address) +
        '">' +
        esc(screens[t.address] || "Loading...") +
        "</pre>"
      : "";
    const pinBtn =
      '<button class="pin-btn' +
      (t.focused ? " pinned" : "") +
      '" data-action="togglePin" data-addr="' +
      esc(t.address) +
      '" title="' +
      (t.focused ? "Unpin from FOCUS" : "Pin to FOCUS") +
      '">' +
      (t.focused ? "★" : "☆") +
      "</button>";

    const readBtn =
      '<button class="read-btn' +
      (isOpen ? " open" : "") +
      '" data-action="readInline" data-addr="' +
      esc(t.address) +
      '" title="Preview screen">' +
      (isOpen ? "Hide" : "Read") +
      "</button>";

    return (
      '<div class="standby-row" draggable="true" data-attach-addr="' +
      esc(t.address) +
      '" data-drag-addr="' +
      esc(t.address) +
      '" data-sec="older" title="Click to attach">' +
      '<span class="standby-left" title="' +
      esc(t.msg || t.folder) +
      '"><span class="grip">⋮⋮</span>' +
      iconHtmlFor(t) +
      " " +
      esc(t.name) +
      ' <span class="card-addr">(' +
      esc(t.agent) +
      ")</span></span>" +
      '<span class="standby-right">' +
      "<span>" +
      esc(t.age) +
      "</span>" +
      pinBtn +
      readBtn +
      "</span>" +
      "</div>" +
      screenHtml
    );
  }

  function renderFinishedRow(t) {
    const isOpen = !!expandedScreen[t.address];
    const screenHtml = isOpen
      ? '<pre class="screen" data-addr="' +
        esc(t.address) +
        '">' +
        esc(screens[t.address] || "Loading...") +
        "</pre>"
      : "";
    const readBtn =
      '<button class="read-btn' +
      (isOpen ? " open" : "") +
      '" data-action="readInline" data-addr="' +
      esc(t.address) +
      '" title="Preview last screen">' +
      (isOpen ? "Hide" : "Read") +
      "</button>";
    const exitCls = t.exitCode !== null && t.exitCode !== 0 ? "exit-tag err" : "exit-tag";
    const exitLabel =
      t.exitCode !== null
        ? "exit " + t.exitCode
        : t.reason || "exited";

    return (
      '<div class="finished-row" data-reopen-addr="' +
      esc(t.address) +
      '" title="Click to reopen or resume">' +
      '<span class="standby-left" title="' +
      esc(t.folder || t.address) +
      '">' +
      esc(t.name) +
      ' <span class="card-addr">(' +
      esc(t.folder || t.address) +
      ")</span></span>" +
      '<span class="standby-right">' +
      '<span class="' +
      exitCls +
      '">' +
      esc(exitLabel) +
      " · " +
      esc(t.age) +
      "</span>" +
      readBtn +
      "</span>" +
      "</div>" +
      screenHtml
    );
  }

  function renderSection(key, title, list, rowRenderer, emptyHtml, titlePrefixHtml) {
    const isClosed = !!collapsed[key];
    const arrow = isClosed ? "▸ " : "▾ ";
    let body = "";
    if (!isClosed) {
      body = list.length
        ? list
            .map(function (t) {
              return rowRenderer(t, key);
            })
            .join("")
        : emptyHtml || '<div class="empty">None</div>';
    }
    return (
      '<div class="sec-hdr sec-' +
      key +
      '" data-sec="' +
      key +
      '" data-sec-drop="' +
      key +
      '">' +
      "<span>" +
      arrow +
      (titlePrefixHtml || "") +
      esc(title) +
      "</span>" +
      '<span class="sec-cnt">' +
      list.length +
      "</span>" +
      "</div>" +
      body
    );
  }

  function scrollPreToBottom(addr) {
    if (!addr) return;
    const list = document.querySelectorAll("pre.screen[data-addr]");
    for (let i = 0; i < list.length; i++) {
      if (list[i].getAttribute("data-addr") === addr) {
        list[i].scrollTop = list[i].scrollHeight;
      }
    }
  }

  function renderAll() {
    const summary = document.getElementById("summary");
    const standbyBtn = document.getElementById("toggleStandbyBtn");
    const root = document.getElementById("root");

    const focus = [];
    const attention = [];
    const working = [];
    const recent = [];
    const older = [];

    for (let i = 0; i < items.length; i++) {
      const t = items[i];
      if (t.focused) {
        focus.push(t);
      } else if (t.state === "error" || t.state === "blocked") {
        attention.push(t);
      } else if (t.state === "working") {
        working.push(t);
      } else if (t.recent) {
        recent.push(t);
      } else {
        older.push(t);
      }
    }

    focus.sort(function (a, b) {
      return (a.focusRank ?? 999999) - (b.focusRank ?? 999999);
    });

    summary.textContent = "HC WORKBENCH (" + items.length + ")";
    standbyBtn.textContent = collapsed.older ? "Show Older" : "Hide Older";

    let html = "";
    if (!items.length) {
      html += '<div class="empty">No live terminals.</div>';
    } else {
      html += renderSection(
        "focus",
        "★ FOCUS",
        focus,
        renderCard,
        '<div class="focus-drop" data-sec-drop="focus">拖曳任一 session 到這裡釘選（或按 ☆）</div>'
      );
      if (attention.length > 0) {
        html += renderSection("attention", "⚠ NEEDS ATTENTION", attention, renderCard);
      }
      if (working.length > 0) {
        html += renderSection(
          "working",
          "WORKING",
          working,
          renderCard,
          null,
          '<span class="ico working sec-ico" aria-hidden="true"></span>'
        );
      }
      html += renderSection("recent", "✓ RECENT DONE (24h)", recent, renderCard);
      if (older.length > 0) {
        html += renderSection("older", "OLDER STANDBY (>24h)", older, renderStandbyRow);
      }
    }
    if (finishedItems.length > 0) {
      html += renderSection("finished", "FINISHED", finishedItems, renderFinishedRow);
    }
    root.innerHTML = html;

    if (scrollBottomAddr) {
      const targetAddr = scrollBottomAddr;
      scrollBottomAddr = null;
      scrollPreToBottom(targetAddr);
      requestAnimationFrame(function () {
        scrollPreToBottom(targetAddr);
      });
    }
  }

  function currentOrder() {
    return items.map(function (t) {
      return t.address;
    });
  }

  function currentFocus() {
    return items
      .filter(function (t) {
        return t.focused;
      })
      .sort(function (a, b) {
        return (a.focusRank ?? 999999) - (b.focusRank ?? 999999);
      })
      .map(function (t) {
        return t.address;
      });
  }

  function commitPrefs(nextFocus, nextOrder) {
    const fMap = {};
    for (let i = 0; i < nextFocus.length; i++) fMap[nextFocus[i]] = i;
    const oMap = {};
    for (let i = 0; i < nextOrder.length; i++) oMap[nextOrder[i]] = i;

    for (let i = 0; i < items.length; i++) {
      const a = items[i].address;
      items[i].focused = a in fMap;
      items[i].focusRank = a in fMap ? fMap[a] : 999999;
    }
    items.sort(function (a, b) {
      const ia = a.address in oMap ? oMap[a.address] : 999999;
      const ib = b.address in oMap ? oMap[b.address] : 999999;
      return ia - ib;
    });
    renderAll();
    vscode.postMessage({ type: "savePrefs", focus: nextFocus, order: nextOrder });
  }

  function moveInArray(arr, addr, targetAddr, placeAfter) {
    const next = arr.filter(function (x) {
      return x !== addr;
    });
    if (!targetAddr) {
      next.push(addr);
      return next;
    }
    let idx = next.indexOf(targetAddr);
    if (idx === -1) {
      next.push(addr);
      return next;
    }
    if (placeAfter) idx += 1;
    next.splice(idx, 0, addr);
    return next;
  }

  function clearDropMarkers() {
    const els = document.querySelectorAll(".drop-before, .drop-after, .drag-over");
    for (let i = 0; i < els.length; i++) {
      els[i].classList.remove("drop-before", "drop-after", "drag-over");
    }
  }

  const refreshBtn = document.getElementById("refreshBtn");
  refreshBtn.addEventListener("click", function () {
    refreshBtn.textContent = "…";
    refreshBtn.disabled = true;
    vscode.postMessage({ type: "refresh" });
  });

  document.getElementById("toggleStandbyBtn").addEventListener("click", function () {
    collapsed.older = !collapsed.older;
    renderAll();
  });

  const rootEl = document.getElementById("root");

  rootEl.addEventListener("dragstart", function (ev) {
    const target = ev.target.closest("[data-drag-addr]");
    if (!target) return;
    if (ev.target.closest("button")) {
      ev.preventDefault();
      return;
    }
    dragAddr = target.getAttribute("data-drag-addr");
    isDragging = true;
    target.classList.add("dragging");
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = "move";
      ev.dataTransfer.setData("text/plain", dragAddr);
    }
  });

  rootEl.addEventListener("dragover", function (ev) {
    if (!dragAddr) return;
    const itemEl = ev.target.closest("[data-drag-addr]");
    const dropZone = ev.target.closest("[data-sec-drop='focus']");
    if (!itemEl && !dropZone) return;

    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
    clearDropMarkers();

    if (itemEl && itemEl.getAttribute("data-drag-addr") !== dragAddr) {
      const rect = itemEl.getBoundingClientRect();
      const after = ev.clientY - rect.top > rect.height / 2;
      itemEl.classList.add(after ? "drop-after" : "drop-before");
    } else if (dropZone) {
      dropZone.classList.add("drag-over");
    }
  });

  rootEl.addEventListener("drop", function (ev) {
    if (!dragAddr) return;
    ev.preventDefault();
    const dragged = dragAddr;
    const itemEl = ev.target.closest("[data-drag-addr]");
    const dropZone = ev.target.closest("[data-sec-drop]");
    clearDropMarkers();

    let nextFocus = currentFocus();
    let nextOrder = currentOrder();

    if (itemEl) {
      const targetAddr = itemEl.getAttribute("data-drag-addr");
      const targetSec = itemEl.getAttribute("data-sec");
      if (targetAddr && targetAddr !== dragged) {
        const rect = itemEl.getBoundingClientRect();
        const after = ev.clientY - rect.top > rect.height / 2;
        if (targetSec === "focus") {
          nextFocus = moveInArray(nextFocus, dragged, targetAddr, after);
        } else {
          nextFocus = nextFocus.filter(function (x) {
            return x !== dragged;
          });
          nextOrder = moveInArray(nextOrder, dragged, targetAddr, after);
        }
        commitPrefs(nextFocus, nextOrder);
      }
    } else if (dropZone) {
      const sec = dropZone.getAttribute("data-sec-drop");
      if (sec === "focus") {
        nextFocus = moveInArray(nextFocus, dragged, null, true);
        collapsed.focus = false;
        commitPrefs(nextFocus, nextOrder);
      } else {
        nextFocus = nextFocus.filter(function (x) {
          return x !== dragged;
        });
        commitPrefs(nextFocus, nextOrder);
      }
    }
  });

  rootEl.addEventListener("dragend", function () {
    dragAddr = null;
    isDragging = false;
    clearDropMarkers();
    const draggingEls = document.querySelectorAll(".dragging");
    for (let i = 0; i < draggingEls.length; i++) {
      draggingEls[i].classList.remove("dragging");
    }
    if (pendingState) {
      items = pendingState.items || [];
      finishedItems = pendingState.finishedItems || [];
      pendingState = null;
      renderAll();
    }
  });

  rootEl.addEventListener("click", function (ev) {
    const hdr = ev.target.closest(".sec-hdr[data-sec]");
    if (hdr) {
      const sec = hdr.getAttribute("data-sec");
      collapsed[sec] = !collapsed[sec];
      renderAll();
      return;
    }
    const btn = ev.target.closest("button[data-action]");
    if (btn) {
      const action = btn.getAttribute("data-action");
      const addr = btn.getAttribute("data-addr");
      if (action === "readInline") {
        if (expandedScreen[addr]) {
          expandedScreen[addr] = false;
          renderAll();
        } else {
          expandedScreen[addr] = true;
          screens[addr] = "Loading...";
          renderAll();
          vscode.postMessage({ type: "readInline", address: addr });
        }
      } else if (action === "togglePin") {
        let nextFocus = currentFocus();
        if (nextFocus.indexOf(addr) !== -1) {
          nextFocus = nextFocus.filter(function (x) {
            return x !== addr;
          });
        } else {
          nextFocus = moveInArray(nextFocus, addr, null, true);
          collapsed.focus = false;
        }
        commitPrefs(nextFocus, currentOrder());
      }
      return;
    }
    if (ev.target.closest("pre.screen")) {
      return;
    }
    const reopenRow = ev.target.closest("[data-reopen-addr]");
    if (reopenRow) {
      const fAddr = reopenRow.getAttribute("data-reopen-addr");
      if (fAddr) {
        vscode.postMessage({ type: "reopenFinished", address: fAddr });
      }
      return;
    }
    const row = ev.target.closest("[data-attach-addr]");
    if (!row) return;
    const addr = row.getAttribute("data-attach-addr");
    if (addr) {
      vscode.postMessage({ type: "attach", address: addr });
    }
  });

  window.addEventListener("message", function (ev) {
    const m = ev.data;
    if (!m) return;
    if (m.type === "state") {
      refreshBtn.textContent = "↻";
      refreshBtn.disabled = false;
      if (isDragging) {
        pendingState = {
          items: m.items || [],
          finishedItems: m.finishedItems || [],
        };
      } else {
        items = m.items || [];
        finishedItems = m.finishedItems || [];
        renderAll();
      }
    } else if (m.type === "screen") {
      screens[m.address] = m.text || "";
      expandedScreen[m.address] = true;
      scrollBottomAddr = m.address;
      renderAll();
    }
  });

  renderAll();
  vscode.postMessage({ type: "ready" });
})();
