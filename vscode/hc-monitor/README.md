# hc-monitor (VS Code Status Bar Helper)

Live `hc` (`herdr-core`) terminal monitor for VS Code Remote-SSH using [Status Bar Helper](https://github.com/JiaHongL/status-bar-helper).

## Files

- `index.js`: Main controller (`hc events --json` stream, status bar pills, transition notifications, `storage.global` focus/order persistence).
- `utils.js`: Formatting, sorting, and TUI screen text cleanup helpers.
- `tooltip.js`: 2-column HTML hover tooltip builder (`MarkdownString` with `supportHtml` + `supportThemeIcons`).
- `sidebar.html`, `sidebar.css`, `sidebar-client.js`: Sidebar dashboard UI with color-coded sections, `★ FOCUS` pinning, drag-and-drop ordering, inline `hc read` auto-scrolled to bottom, and `Attach`.
- `build.js`: Generates `loader.sbh.json` (thin hot-reloading loader) and `hc-monitor.sbh.json` (self-contained standalone export).

## Usage

### Option A: Hot-Reload Loader (recommended when `~/repos/dotfiles` exists)

Import `loader.sbh.json` into Status Bar Helper. On each Stop → Run, it clears `Module._cache` under `~/repos/dotfiles/vscode/hc-monitor` and loads the latest local files directly.

### Option B: Standalone Export (for machines without this repo)

```sh
node ~/repos/dotfiles/vscode/hc-monitor/build.js
```

Then import `hc-monitor.sbh.json` into Status Bar Helper.
