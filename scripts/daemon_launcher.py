"""Windowless background watchdog launcher for AntiLink Host Server.

Intended to be executed by pythonw.exe via
Windows Scheduled Task ("AntiLinkHost") at user logon.
"""

from __future__ import annotations

import atexit
import datetime as dt
import json
import msvcrt
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SERVER_DIR = ROOT_DIR / "server"
LOG_DIR = SERVER_DIR / "logs"
LOG_FILE = LOG_DIR / "host.log"
ROTATED_LOG_FILE = LOG_DIR / "host.log.1"
PID_FILE = LOG_DIR / "host.pid"
STOP_FLAG = LOG_DIR / "stop.flag"
LOCK_FILE = LOG_DIR / "daemon.lock"
ENTRY_JS = SERVER_DIR / "dist" / "index.js"

PORT = 18789
MAX_LOG_BYTES = 2 * 1024 * 1024  # 2 MB
CREATE_NO_WINDOW = 0x08000000

_current_child: subprocess.Popen[bytes] | None = None
_lock_fh = None


def log_line(message: str) -> None:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    ts = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] [Daemon] {message}\n"
    try:
        with LOG_FILE.open("ab") as fh:
            fh.write(line.encode("utf-8", errors="replace"))
    except OSError:
        pass


def rotate_log_if_needed() -> None:
    try:
        if LOG_FILE.exists() and LOG_FILE.stat().st_size >= MAX_LOG_BYTES:
            if ROTATED_LOG_FILE.exists():
                ROTATED_LOG_FILE.unlink(missing_ok=True)
            LOG_FILE.replace(ROTATED_LOG_FILE)
    except OSError:
        pass


def is_port_listening(port: int) -> bool:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(0.4)
    try:
        return sock.connect_ex(("127.0.0.1", port)) == 0
    except OSError:
        return False
    finally:
        sock.close()


def acquire_single_instance_lock() -> bool:
    global _lock_fh
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    try:
        _lock_fh = LOCK_FILE.open("a+b")
        _lock_fh.seek(0)
        if _lock_fh.tell() == 0:
            _lock_fh.write(b"0")
            _lock_fh.flush()
        _lock_fh.seek(0)
        msvcrt.locking(_lock_fh.fileno(), msvcrt.LK_NBLCK, 1)
        return True
    except OSError:
        if _lock_fh is not None:
            try:
                _lock_fh.close()
            except OSError:
                pass
            _lock_fh = None
        return False


def find_node_exe() -> str | None:
    candidates: list[Path] = []
    which_node = shutil.which("node")
    if which_node:
        candidates.append(Path(which_node))
    candidates.extend([
        Path(r"C:\Program Files\nodejs\node.exe"),
        Path(r"C:\Program Files (x86)\nodejs\node.exe"),
    ])
    for path in candidates:
        if path.exists():
            return str(path)
    return None


def build_child_env(node_exe: str) -> dict[str, str]:
    env = os.environ.copy()
    path_parts = env.get("PATH", "").split(os.pathsep) if env.get("PATH") else []
    extra_dirs = []

    local_app_data = env.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    agy_bin = Path(local_app_data) / "agy" / "bin"
    if agy_bin.exists():
        extra_dirs.append(str(agy_bin))

    node_dir = str(Path(node_exe).resolve().parent)
    extra_dirs.append(node_dir)

    lower_existing = {p.lower() for p in path_parts if p}
    prepend = [d for d in extra_dirs if d.lower() not in lower_existing]
    env["PATH"] = os.pathsep.join(prepend + path_parts)
    return env


def write_pid_file(node_pid: int) -> None:
    payload = {
        "daemonPid": os.getpid(),
        "nodePid": node_pid,
        "startedAt": dt.datetime.now().isoformat(timespec="seconds"),
    }
    try:
        PID_FILE.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    except OSError:
        pass


def remove_pid_file() -> None:
    try:
        PID_FILE.unlink(missing_ok=True)
    except OSError:
        pass


def cleanup_child() -> None:
    global _current_child
    proc = _current_child
    _current_child = None
    if proc is not None and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    remove_pid_file()


def handle_signal(signum: int, _frame: object) -> None:
    log_line(f"Received signal {signum}, stopping child host server...")
    cleanup_child()
    sys.exit(0)


def sleep_interruptible(seconds: int) -> bool:
    """Sleep in 1s slices; return False if stop flag appeared."""
    for _ in range(max(1, seconds)):
        if STOP_FLAG.exists():
            return False
        time.sleep(1)
    return not STOP_FLAG.exists()


def main() -> int:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    rotate_log_if_needed()

    if not acquire_single_instance_lock():
        log_line("Another AntiLink daemon launcher is already running; exiting.")
        return 0

    # Clear any stale stop flag from a previous manual stop before starting fresh.
    try:
        STOP_FLAG.unlink(missing_ok=True)
    except OSError:
        pass

    if is_port_listening(PORT):
        log_line(f"Port {PORT} is already listening; exiting without spawning duplicate server.")
        return 0

    node_exe = find_node_exe()
    if not node_exe:
        log_line("ERROR: node.exe not found; cannot start AntiLink host server.")
        return 1

    if not ENTRY_JS.exists():
        log_line(f"ERROR: {ENTRY_JS} not found. Run 'npm run build' in server/ first.")
        return 1

    atexit.register(cleanup_child)
    for sig_name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, handle_signal)
            except Exception:
                pass

    env = build_child_env(node_exe)
    backoff = 3
    log_line(f"AntiLink windowless daemon started (daemonPid={os.getpid()}, node={node_exe}).")

    while True:
        if STOP_FLAG.exists():
            log_line("Stop flag detected before spawn; exiting cleanly.")
            STOP_FLAG.unlink(missing_ok=True)
            remove_pid_file()
            return 0

        rotate_log_if_needed()
        started_monotonic = time.monotonic()

        with LOG_FILE.open("ab") as log_fh:
            log_fh.write(
                f"[{dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] [Daemon] Launching node dist/index.js...\n".encode(
                    "utf-8"
                )
            )
            log_fh.flush()
            global _current_child
            _current_child = subprocess.Popen(
                [node_exe, str(ENTRY_JS)],
                cwd=str(SERVER_DIR),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log_fh,
                stderr=subprocess.STDOUT,
                creationflags=CREATE_NO_WINDOW,
            )
            write_pid_file(_current_child.pid)
            exit_code = _current_child.wait()
            _current_child = None

        uptime = time.monotonic() - started_monotonic
        if STOP_FLAG.exists():
            log_line(f"Child exited (code={exit_code}) due to stop request; exiting cleanly.")
            STOP_FLAG.unlink(missing_ok=True)
            remove_pid_file()
            return 0

        if uptime >= 60:
            backoff = 3
        else:
            backoff = min(30, backoff * 2)

        log_line(
            f"Host server exited unexpectedly (code={exit_code}, uptime={uptime:.1f}s); restarting in {backoff}s..."
        )
        if not sleep_interruptible(backoff):
            log_line("Stop flag detected during restart wait; exiting cleanly.")
            STOP_FLAG.unlink(missing_ok=True)
            remove_pid_file()
            return 0


if __name__ == "__main__":
    raise SystemExit(main())
