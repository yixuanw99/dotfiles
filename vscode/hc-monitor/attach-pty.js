"use strict";

const cp = require("child_process");
const fs = require("fs");
const { StringDecoder } = require("string_decoder");

const PYTHON_BIN = fs.existsSync("/usr/bin/python3") ? "/usr/bin/python3" : "python3";

const PTY_BRIDGE_PY = `
import fcntl
import os
import pty
import select
import shutil
import signal
import struct
import sys
import termios

hc_bin = sys.argv[1]
addr = sys.argv[2]
rows = max(1, int(sys.argv[3]))
cols = max(1, int(sys.argv[4]))

def set_winsize(fd, r, c):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", max(1, r), max(1, c), 0, 0))

def write_all(fd, data):
    view = memoryview(data)
    while view:
        try:
            written = os.write(fd, view)
            if written <= 0:
                break
            view = view[written:]
        except BlockingIOError:
            select.select([], [fd], [], 0.05)

master_fd, slave_fd = pty.openpty()
set_winsize(master_fd, rows, cols)

pid = os.fork()
if pid == 0:
    try:
        os.close(master_fd)
        try:
            os.close(3)
        except OSError:
            pass
        os.setsid()
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        os.dup2(slave_fd, 0)
        os.dup2(slave_fd, 1)
        os.dup2(slave_fd, 2)
        if slave_fd > 2:
            os.close(slave_fd)
        exe = shutil.which(hc_bin) or hc_bin
        os.execv(exe, [exe, "attach", addr])
    except Exception as exc:
        sys.stderr.write(f"hc attach exec failed: {exc}\\n")
        sys.stderr.flush()
    os._exit(127)

os.close(slave_fd)

def handle_term(signum, frame):
    try:
        os.kill(pid, signal.SIGHUP)
    except OSError:
        pass

signal.signal(signal.SIGTERM, handle_term)
signal.signal(signal.SIGHUP, handle_term)

resize_buf = b""
watch_fds = [master_fd, 0, 3]

try:
    while master_fd in watch_fds:
        readable, _, _ = select.select(watch_fds, [], [])
        for fd in readable:
            if fd == master_fd:
                try:
                    chunk = os.read(master_fd, 65536)
                except OSError:
                    chunk = b""
                if not chunk:
                    if master_fd in watch_fds:
                        watch_fds.remove(master_fd)
                    break
                write_all(1, chunk)
            elif fd == 0:
                chunk = os.read(0, 65536)
                if not chunk:
                    watch_fds.remove(0)
                    try:
                        os.kill(pid, signal.SIGHUP)
                    except OSError:
                        pass
                else:
                    try:
                        write_all(master_fd, chunk)
                    except OSError:
                        pass
            elif fd == 3:
                chunk = os.read(3, 4096)
                if not chunk:
                    watch_fds.remove(3)
                else:
                    resize_buf += chunk
                    while b"\\n" in resize_buf:
                        line, resize_buf = resize_buf.split(b"\\n", 1)
                        parts = line.decode("ascii", "ignore").strip().split(",")
                        if len(parts) == 2:
                            try:
                                r = int(parts[0])
                                c = int(parts[1])
                                set_winsize(master_fd, r, c)
                                os.kill(pid, signal.SIGWINCH)
                            except Exception:
                                pass
finally:
    try:
        os.close(master_fd)
    except OSError:
        pass

_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

function createEventEmitter(vscode) {
  if (vscode && typeof vscode.EventEmitter === "function") {
    return new vscode.EventEmitter();
  }
  const listeners = new Set();
  return {
    event(listener, thisArgs) {
      const entry = { listener, thisArgs };
      listeners.add(entry);
      return {
        dispose() {
          listeners.delete(entry);
        },
      };
    },
    fire(data) {
      for (const entry of Array.from(listeners)) {
        entry.listener.call(entry.thisArgs, data);
      }
    },
    dispose() {
      listeners.clear();
    },
  };
}

function clampDim(val, fallback) {
  return Number.isFinite(val) && val > 0 ? Math.floor(val) : fallback;
}

/**
 * Create a VS Code Pseudoterminal bridging `hc attach <addr>` through Python's
 * stdlib PTY. Using `createTerminal({ name, pty })` skips VS Code Python/Conda
 * terminal auto-activation (`conda activate base`).
 */
function createAttachPty(vscode, hcBin, addr) {
  const writeEmitter = createEventEmitter(vscode);
  const closeEmitter = createEventEmitter(vscode);
  const decoder = new StringDecoder("utf8");

  let proc = null;
  let closed = false;
  let closeFired = false;
  let pendingDims = null;

  function sendDimensions(dims) {
    if (!dims || !proc || closed) return;
    const resizePipe = proc.stdio && proc.stdio[3];
    if (!resizePipe || resizePipe.destroyed) return;
    const rows = clampDim(dims.rows, 30);
    const cols = clampDim(dims.columns, 120);
    try {
      resizePipe.write(`${rows},${cols}\n`);
    } catch (_) {}
  }

  function finish(code) {
    if (!closeFired) {
      closeFired = true;
      const tail = decoder.end();
      if (tail) {
        try {
          writeEmitter.fire(tail);
        } catch (_) {}
      }
      try {
        closeEmitter.fire(typeof code === "number" ? code : 0);
      } catch (_) {}
    }
    try {
      writeEmitter.dispose();
    } catch (_) {}
    try {
      closeEmitter.dispose();
    } catch (_) {}
  }

  return {
    onDidWrite: writeEmitter.event,
    onDidClose: closeEmitter.event,

    open(initialDimensions) {
      if (closed || proc) return;
      const dims = initialDimensions || pendingDims || {};
      const rows = clampDim(dims.rows, 30);
      const cols = clampDim(dims.columns, 120);
      pendingDims = null;

      try {
        proc = cp.spawn(
          PYTHON_BIN,
          ["-u", "-c", PTY_BRIDGE_PY, hcBin, addr, String(rows), String(cols)],
          {
            stdio: ["pipe", "pipe", "pipe", "pipe"],
            env: {
              ...process.env,
              TERM: process.env.TERM || "xterm-256color",
              COLORTERM: process.env.COLORTERM || "truecolor",
            },
          }
        );
      } catch (err) {
        closed = true;
        writeEmitter.fire(`Failed to launch attach PTY: ${err && err.message ? err.message : err}\r\n`);
        finish(1);
        return;
      }

      proc.stdout.on("data", (chunk) => {
        if (closed) return;
        const text = decoder.write(chunk);
        if (text) writeEmitter.fire(text);
      });

      proc.stderr.on("data", (chunk) => {
        if (closed) return;
        const text = chunk.toString("utf8").replace(/\r?\n/g, "\r\n");
        if (text) writeEmitter.fire(text);
      });

      proc.on("error", (err) => {
        if (!closed) {
          writeEmitter.fire(`\r\nhc attach PTY error: ${err && err.message ? err.message : err}\r\n`);
        }
        closed = true;
        finish(1);
      });

      proc.on("close", (code) => {
        closed = true;
        finish(code);
      });
    },

    handleInput(data) {
      if (closed || !proc || !proc.stdin || proc.stdin.destroyed) return;
      try {
        proc.stdin.write(Buffer.from(data, "utf8"));
      } catch (_) {}
    },

    setDimensions(dimensions) {
      if (!dimensions) return;
      if (!proc) {
        pendingDims = dimensions;
        return;
      }
      sendDimensions(dimensions);
    },

    close() {
      if (closed) return;
      closed = true;
      closeFired = true; // VS Code initiated close; do not fire redundant onDidClose
      if (proc) {
        try {
          if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end();
        } catch (_) {}
        try {
          const resizePipe = proc.stdio && proc.stdio[3];
          if (resizePipe && !resizePipe.destroyed) resizePipe.end();
        } catch (_) {}
        try {
          if (proc.exitCode === null && !proc.killed) {
            proc.kill("SIGTERM");
          }
        } catch (_) {}
      }
      try {
        writeEmitter.dispose();
      } catch (_) {}
      try {
        closeEmitter.dispose();
      } catch (_) {}
    },
  };
}

module.exports = {
  createAttachPty,
};
