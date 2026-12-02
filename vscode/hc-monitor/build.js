#!/usr/bin/env node
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const outArgIdx = process.argv.indexOf("--out");
const standaloneOut =
  outArgIdx !== -1 && process.argv[outArgIdx + 1]
    ? path.resolve(process.argv[outArgIdx + 1])
    : path.join(ROOT, "hc-monitor.sbh.json");

const loaderScript = `const path = require("path");
const os = require("os");
const Module = require("module");
const vscode = require("vscode");

const dir = path.join(os.homedir(), "repos", "dotfiles", "vscode", "hc-monitor");
for (const key of Object.keys(Module._cache || {})) {
  if (key.startsWith(dir + path.sep)) {
    delete Module._cache[key];
  }
}
require(path.join(dir, "index.js")).start({
  vscode,
  sbh: statusBarHelper.v1,
});
`;

const loaderPayload = [
  {
    text: "$(symbol-structure) hc status",
    tooltip: "",
    command: "cmd.u18r0cwu8g",
    script: loaderScript,
    enableOnInit: true,
    hidden: true,
    tags: [],
  },
];

fs.writeFileSync(
  path.join(ROOT, "loader.sbh.json"),
  JSON.stringify(loaderPayload, null, 2) + "\n",
  "utf8"
);

// Build standalone single-script bundle (no external dotfiles repo needed)
const utilsSrc = fs.readFileSync(path.join(ROOT, "utils.js"), "utf8");
const tooltipSrc = fs.readFileSync(path.join(ROOT, "tooltip.js"), "utf8");
const attachPtySrc = fs.readFileSync(path.join(ROOT, "attach-pty.js"), "utf8");
const indexSrc = fs.readFileSync(path.join(ROOT, "index.js"), "utf8");
const htmlTpl = fs.readFileSync(path.join(ROOT, "sidebar.html"), "utf8");
const cssSrc = fs.readFileSync(path.join(ROOT, "sidebar.css"), "utf8");
const clientJsSrc = fs
  .readFileSync(path.join(ROOT, "sidebar-client.js"), "utf8")
  .replace(/<\/script>/gi, "<\\/script>");

const bundledScript = `const vscode = require("vscode");
(function () {
  const __mods = {
    "./utils": function (module, exports, require) {
${utilsSrc}
    },
    "./tooltip": function (module, exports, require) {
${tooltipSrc}
    },
    "./attach-pty": function (module, exports, require) {
${attachPtySrc}
    },
    "./index": function (module, exports, require) {
${indexSrc}
    },
  };
  const __cache = {};
  function __req(id) {
    if (__cache[id]) return __cache[id].exports;
    if (__mods[id]) {
      const m = { exports: {} };
      __cache[id] = m;
      __mods[id](m, m.exports, __req);
      return m.exports;
    }
    return require(id);
  }

  const HTML_TPL = ${JSON.stringify(htmlTpl)};
  const CSS_SRC = ${JSON.stringify(cssSrc)};
  const CLIENT_JS_SRC = ${JSON.stringify(clientJsSrc)};

  function renderSidebarHtml(nonce, initialState) {
    const safeInitial = JSON.stringify(initialState || { items: [], finishedItems: [] })
      .replace(/</g, "\\\\u003c")
      .replace(/>/g, "\\\\u003e")
      .replace(/&/g, "\\\\u0026")
      .replace(/\\u2028/g, "\\\\u2028")
      .replace(/\\u2029/g, "\\\\u2029");
    return HTML_TPL
      .replaceAll("{{NONCE}}", nonce)
      .replace("{{CSS}}", CSS_SRC)
      .replace("{{INITIAL_STATE}}", safeInitial)
      .replace("{{CLIENT_JS}}", CLIENT_JS_SRC);
  }

  __req("./index").start({
    vscode,
    sbh: statusBarHelper.v1,
    renderSidebarHtml,
  });
})();
`;

const standalonePayload = [
  {
    text: "$(symbol-structure) hc status",
    tooltip: "",
    command: "cmd.u18r0cwu8g",
    script: bundledScript,
    enableOnInit: true,
    hidden: true,
    tags: [],
  },
];

fs.writeFileSync(
  standaloneOut,
  JSON.stringify(standalonePayload, null, 2) + "\n",
  "utf8"
);

console.log(
  "Built:",
  path.join(ROOT, "loader.sbh.json"),
  `(${loaderScript.length} chars script)`
);
console.log(
  "Built:",
  standaloneOut,
  `(${bundledScript.length} chars script)`
);
