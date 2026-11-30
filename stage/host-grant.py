#!/usr/bin/env python3
"""Mint a host-scoped gateway ticket for Hermes Stage.

Two documented CLI surfaces, no Hermes internals:

1. ``hermes gateway attach --json --start`` ensures (or starts) the owner and
   prints the owner's WebSocket ``url``, ``protocol`` and its dial ``protocols``.
   That ticket is bound to one profile, so it is used only for the dial URL.
2. ``hermes gateway tickets --serve`` answers one request line with an
   ``interactive`` ticket, which is the host-scoped grant: one socket may select
   every profile the gateway serves.

On stdout the helper prints the dial target the room driver needs:

    {"url": "...", "protocols": ["hermes-gateway-v1", "hermes-gateway-ticket.<ticket>"]}

The ticket is a credential for the one process that dials: it is never printed
on its own and never logged. The ticket subprotocol prefix is read from the
attach reply, so no private constant is copied into this file.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys

USAGE = "usage: host-grant.py <home>"
START_TIMEOUT = "30"

# The CLI needs paths and its runtime, not the launch profile's provider secrets.
CLI_ENV_KEEP = {
    "PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR",
    "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
    "HERMES_INSTALL_DIR", "HERMES_STAGE_HERMES_BIN",
    "PYTHONPATH", "HERMES_PYTHON_SRC_ROOT", "VIRTUAL_ENV", "NODE_PATH",
}


def cli_env(home: str) -> dict[str, str]:
    """Environment for the documented Hermes CLI, scoped to one profile home."""
    env = {k: v for k, v in os.environ.items()
           if k in CLI_ENV_KEEP or k.startswith("HERMES_STAGE_")}
    env["HERMES_HOME"] = home
    return env


def hermes_binary() -> str:
    """The Hermes CLI to invoke: explicit override first, then ``hermes`` on PATH."""
    return os.environ.get("HERMES_STAGE_HERMES_BIN") or shutil.which("hermes") or ""


def run_cli(binary: str, args: list[str], env: dict[str, str],
            stdin_text: str | None = None) -> tuple[int, str, str]:
    proc = subprocess.run(
        [binary, *args],
        env=env,
        input=stdin_text,
        stdin=None if stdin_text is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=90,
    )
    return proc.returncode, proc.stdout, proc.stderr


def last_json(stdout: str) -> dict | None:
    for line in reversed([line for line in stdout.splitlines() if line.strip()]):
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict):
            return payload
    return None


def fail(message: str) -> int:
    print(f"gateway unavailable: {message}", file=sys.stderr)
    return 1


def main() -> int:
    if len(sys.argv) != 2:
        print(USAGE, file=sys.stderr)
        return 2
    home = sys.argv[1]

    binary = hermes_binary()
    if not binary:
        return fail("hermes CLI not found (set HERMES_STAGE_HERMES_BIN)")

    env = cli_env(home)

    # 1. Ensure/start the owner and read the dial URL from the documented attach reply.
    try:
        code, out, err = run_cli(binary, ["gateway", "attach", "--json", "--start",
                                          "--timeout", START_TIMEOUT], env)
    except (OSError, subprocess.SubprocessError) as exc:
        return fail(f"attach failed ({type(exc).__name__})")
    attached = last_json(out) if code == 0 else None
    if not attached or not attached.get("url") or not attached.get("protocols") \
            or not attached.get("ticket"):
        first = err.strip().splitlines()[0] if err.strip() else "no attach verdict"
        return fail(first)
    url = attached["url"]
    protocol = attached.get("protocol") or attached["protocols"][0]
    ticket = attached["ticket"]
    dial_protocols = attached["protocols"]
    prefix = dial_protocols[1][:-len(ticket)] if len(dial_protocols) > 1 \
        and dial_protocols[1].endswith(ticket) else ""

    # 2. Mint the host-scoped interactive ticket for the profile's owner.
    try:
        code, out, err = run_cli(binary, ["gateway", "tickets", "--serve"], env,
                                 stdin_text=json.dumps({"id": 1, "purpose": "interactive"}) + "\n")
    except (OSError, subprocess.SubprocessError) as exc:
        return fail(f"tickets failed ({type(exc).__name__})")
    reply = last_json(out)
    if code != 0 or not reply or not reply.get("ok") or not reply.get("ticket"):
        detail = "no ticket"
        if isinstance(reply, dict) and reply.get("error"):
            detail = str(reply["error"].get("message") or reply["error"].get("code") or "refused")
        elif err.strip():
            detail = err.strip().splitlines()[0]
        return fail(detail)
    if not prefix:
        return fail("attach reply carried no ticket subprotocol")

    print(json.dumps({"url": url, "protocols": [protocol, prefix + reply["ticket"]]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
