#!/usr/bin/env python3
"""Warm host-ticket broker for Hermes Stage.

The Hermes CLI pays its full plugin loader on every ``hermes gateway tickets``
call (tens of seconds on a loaded install). Stage launches repeatedly through
the day, so one long-lived broker keeps a single ``gateway tickets --serve``
child and answers each launch with a fresh 30 s ticket in milliseconds.

Security posture:

* The Unix socket lives in the profile's ``state/`` directory, created 0700,
  and the socket itself is 0600; only the same OS user can request a ticket.
* Tickets are credentials. They travel only over the socket to the Stage helper
  and are never logged, printed to the broker's stdout, or written to disk.
* The child's stdin/stdout are pipes; stderr is discarded.
* The broker exits after an idle window or when the gateway child dies.

This is a plugin-local process, not a Hermes core change.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import select
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

IDLE_SECONDS = 3600
READ_TIMEOUT = 10.0
HELLO_TIMEOUT = 90.0
SOCKET_NAME = "hs-ticket.sock"
LOCK_NAME = "hs-ticket.lock"

CLI_ENV_KEEP = {
    "PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR",
    "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
    "HERMES_INSTALL_DIR", "HERMES_STAGE_HERMES_BIN",
    "PYTHONPATH", "HERMES_PYTHON_SRC_ROOT", "VIRTUAL_ENV", "NODE_PATH",
}


def cli_env(home: str) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items()
           if k in CLI_ENV_KEEP or k.startswith("HERMES_STAGE_")}
    env["HERMES_HOME"] = home
    return env


class LineReader:
    """Split lines from a raw fd so a buffered extra line cannot stall select."""

    def __init__(self, fd: int):
        self.fd = fd
        self.buf = b""

    def readline(self, timeout: float = READ_TIMEOUT) -> str | None:
        while b"\n" not in self.buf:
            try:
                ready, _, _ = select.select([self.fd], [], [], timeout)
            except (OSError, ValueError):
                return None
            if not ready:
                return None
            try:
                chunk = os.read(self.fd, 4096)
            except OSError:
                return None
            if not chunk:
                if not self.buf:
                    return ""
                line, self.buf = self.buf, b""
                return line.decode("utf-8", "replace")
            self.buf += chunk
        line, self.buf = self.buf.split(b"\n", 1)
        return line.decode("utf-8", "replace") + "\n"


def read_line_bounded(stream, timeout: float = READ_TIMEOUT) -> str | None:
    """Read one line without allowing a wedged gateway child to block forever."""
    reader = getattr(stream, "_stage_line_reader", None)
    if reader is None:
        try:
            fd = stream.fileno()
        except (AttributeError, OSError):
            return None
        reader = LineReader(fd)
        try:
            stream._stage_line_reader = reader
        except Exception:
            pass
    return reader.readline(timeout)


class TicketChild:
    """One long-lived ``hermes gateway tickets --serve`` process."""

    def __init__(self, home: str, binary: str):
        self.home = home
        self.binary = binary
        self.proc: subprocess.Popen[str] | None = None
        self.instance = ""
        self.counter = 0

    def _alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def start(self) -> None:
        self.stop()
        self.proc = subprocess.Popen(
            [self.binary, "gateway", "tickets", "--serve"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
            env=cli_env(self.home),
        )
        self.instance = ""
        assert self.proc.stdout is not None
        while True:
            line = read_line_bounded(self.proc.stdout, HELLO_TIMEOUT)
            if line is None:
                raise RuntimeError("timeout waiting for gateway ticket hello")
            if not line:
                raise RuntimeError("gateway ticket child exited before hello")
            try:
                payload = json.loads(line)
            except json.JSONDecodeError:
                continue
            if payload.get("type") == "hello":
                endpoint = payload.get("endpoint") or {}
                self.instance = str(endpoint.get("instance_id") or "")
                return

    def mint(self, attempts: int = 2) -> dict:
        """Mint one ticket, restarting a refused child once.

        A gateway restart can leave the old ``tickets --serve`` child alive but
        unable to mint. Restarting the child then re-learning the instance keeps
        the broker warm instead of falling back to the full CLI permanently.
        """
        last_error = "gateway refused the ticket"
        for attempt in range(attempts):
            try:
                if not self._alive():
                    self.start()
                self.counter += 1
                assert self.proc is not None and self.proc.stdin is not None and self.proc.stdout is not None
                self.proc.stdin.write((json.dumps({"id": self.counter, "purpose": "interactive"}) + "\n").encode("utf-8"))
                self.proc.stdin.flush()
                while True:
                    line = read_line_bounded(self.proc.stdout)
                    if line is None:
                        raise RuntimeError("timeout waiting for gateway ticket")
                    if not line:
                        raise RuntimeError("gateway ticket child exited")
                    try:
                        payload = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if payload.get("id") != self.counter:
                        continue
                    if payload.get("ok") and payload.get("ticket"):
                        return {
                            "ok": True,
                            "ticket": payload["ticket"],
                            "expires_in": payload.get("expires_in", 0),
                            "instance": self.instance,
                        }
                    error = payload.get("error") or {}
                    last_error = str(error.get("message") or error.get("code") or "refused")
                    break
            except Exception as exc:  # restart after a dead or wedged child
                last_error = str(exc)
            if attempt < attempts - 1:
                self.stop()
        raise RuntimeError(last_error)

    def stop(self) -> None:
        if self.proc is not None:
            try:
                self.proc.stdin and self.proc.stdin.close()
            except OSError:
                pass
            try:
                self.proc.kill()
            except OSError:
                pass
            self.proc = None


def main() -> int:
    parser = argparse.ArgumentParser(description="Warm Hermes Stage ticket broker")
    parser.add_argument("--home", required=True, help="Hermes profile home to mint for")
    parser.add_argument("--binary", default="", help="hermes CLI (default: PATH lookup)")
    args = parser.parse_args()

    binary = args.binary or os.environ.get("HERMES_STAGE_HERMES_BIN") or "hermes"
    home = args.home
    state = Path(home) / "state"
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    sock_path = state / SOCKET_NAME
    lock_path = state / LOCK_NAME

    lock_file = open(lock_path, "w")
    try:
        fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        # A live broker already owns the lock.
        return 0

    try:
        sock_path.unlink()
    except FileNotFoundError:
        pass

    umask = os.umask(0o077)
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(str(sock_path))
    os.chmod(sock_path, 0o600)
    os.umask(umask)
    srv.listen(8)
    srv.settimeout(1.0)

    child = TicketChild(home, binary)
    last_request = time.time()

    def shutdown() -> None:
        child.stop()
        try:
            srv.close()
        except OSError:
            pass
        try:
            sock_path.unlink()
        except OSError:
            pass
        try:
            lock_file.close()
        except OSError:
            pass

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    signal.signal(signal.SIGINT, lambda *_: sys.exit(0))

    # Warm the child before the first client arrives. Binding first lets callers
    # connect immediately; a client that needs a ticket still waits for the child.
    try:
        child.start()
    except Exception:
        shutdown()
        return 1

    try:
        while True:
            try:
                conn, _ = srv.accept()
            except socket.timeout:
                if time.time() - last_request > IDLE_SECONDS:
                    return 0
                continue
            last_request = time.time()
            with conn:
                # A same-user client must not be able to hold the broker open by
                # connecting and never sending a request line.
                conn.settimeout(5.0)
                try:
                    request = conn.makefile("r").readline(65536)
                    if not request.strip():
                        continue
                    reply = child.mint()
                except Exception as exc:
                    reply = {"ok": False, "error": str(exc)}
                try:
                    conn.sendall((json.dumps(reply) + "\n").encode("utf-8"))
                except OSError:
                    pass
    finally:
        shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
