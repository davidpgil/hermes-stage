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
import socket
import subprocess
import sys

USAGE = ("usage: host-grant.py <home> [--url URL --protocol PROTOCOL "
         "--prefix PREFIX --instance INSTANCE]")
START_TIMEOUT = "30"
# A cached dial target that no longer answers its gateway: the caller retries the
# full attach path instead of treating this as a room failure.
CACHE_STALE_RC = 3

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


def first_hello(stdout: str) -> dict | None:
    """The gateway's first frame in a ``tickets --serve`` reply names its instance."""
    for line in stdout.splitlines():
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict) and payload.get("type") == "hello":
            return payload
    return None


def endpoint_instance(hello: dict | None) -> str:
    endpoint = (hello or {}).get("endpoint")
    return str(endpoint.get("instance_id") or "") if isinstance(endpoint, dict) else ""


def mint_ticket(binary: str, env: dict[str, str]) -> tuple[int, dict | None, dict | None, str]:
    """Mint one host-scoped ``interactive`` ticket from the documented CLI."""
    code, out, err = run_cli(binary, ["gateway", "tickets", "--serve"], env,
                             stdin_text=json.dumps({"id": 1, "purpose": "interactive"}) + "\n")
    return code, last_json(out), first_hello(out), err


def broker_socket(home: str) -> str:
    return os.path.join(home, "state", "hs-ticket.sock")


def mint_for_host(home: str, binary: str, env: dict[str, str]) -> tuple[int, dict | None, dict | None, str, bool]:
    """Prefer the warm broker; fall back to the documented CLI ticket call."""
    reply = broker_request(home)
    if not reply:
        # The broker is detached. Give it one short chance before the CLI
        # ticket call, which loads the Hermes command stack.
        spawn_broker(home, binary)
        reply = broker_request(home, timeout=1.0)
    if reply:
        return 0, reply, {"type": "hello", "endpoint": {"instance_id": reply.get("instance", "")}}, "", True
    code, reply, hello, err = mint_ticket(binary, env)
    return code, reply, hello, err, False


def broker_request(home: str, timeout: float = 2.0) -> dict | None:
    """Ask the warm broker for a host-scoped ticket; None when it is absent."""
    client = None
    try:
        client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        client.settimeout(timeout)
        client.connect(broker_socket(home))
        client.sendall(b'{"purpose":"interactive"}\n')
        with client.makefile("r") as stream:
            line = stream.readline(65536)
        reply = json.loads(line)
        if reply.get("ok") and reply.get("ticket"):
            return reply
    except (OSError, ValueError):
        return None
    finally:
        if client is not None:
            try:
                client.close()
            except OSError:
                pass
    return None


def spawn_broker(home: str, binary: str) -> None:
    """Start the broker detached so the next launch skips the CLI loader."""
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ticket-broker.py")
    try:
        subprocess.Popen(
            [sys.executable, script, "--home", home, "--binary", binary],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            close_fds=True,
        )
    except OSError:
        pass


CACHE_FLAGS = {"--url": "url", "--protocol": "protocol",
               "--prefix": "prefix", "--instance": "instance"}


def parse_cache(args: list[str]) -> dict[str, str]:
    """Optional cached dial target learned from an earlier documented attach reply."""
    cached = {"url": "", "protocol": "", "prefix": "", "instance": ""}
    args = list(args)
    while args:
        flag = args.pop(0)
        key = CACHE_FLAGS.get(flag)
        if key is None or not args:
            raise SystemExit(USAGE)
        cached[key] = args.pop(0)
    return cached


def main() -> int:
    if len(sys.argv) < 2:
        print(USAGE, file=sys.stderr)
        return 2
    home = sys.argv[1]
    cached = parse_cache(sys.argv[2:])

    binary = hermes_binary()
    if not binary:
        return fail("hermes CLI not found (set HERMES_STAGE_HERMES_BIN)")

    env = cli_env(home)

    # Fast path: the dial target (url/protocol/prefix) was already learned from a
    # documented attach reply, so only the host-scoped ticket is minted. A changed
    # gateway instance (restart, new port) refuses the cache and falls back.
    if cached["url"] and cached["protocol"] and cached["prefix"]:
        try:
            code, reply, hello, _err, used_broker = mint_for_host(home, binary, env)
        except (OSError, subprocess.SubprocessError):
            return CACHE_STALE_RC
        if code != 0 or not reply or not reply.get("ok") or not reply.get("ticket"):
            return CACHE_STALE_RC
        instance = endpoint_instance(hello)
        # A gateway restart mints a new instance id without moving the dial
        # URL. Keep the cached URL and record the new id. A URL that no longer
        # answers fails the socket, and the caller drops the cache once.
        print(json.dumps({
            "url": cached["url"],
            "protocol": cached["protocol"],
            "prefix": cached["prefix"],
            "instance": instance,
            "protocols": [cached["protocol"], cached["prefix"] + reply["ticket"]],
        }))
        if not used_broker:
            spawn_broker(home, binary)
        return 0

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
        code, reply, hello, err, used_broker = mint_for_host(home, binary, env)
    except (OSError, subprocess.SubprocessError) as exc:
        return fail(f"tickets failed ({type(exc).__name__})")
    if code != 0 or not reply or not reply.get("ok") or not reply.get("ticket"):
        detail = "no ticket"
        if isinstance(reply, dict) and reply.get("error"):
            detail = str(reply["error"].get("message") or reply["error"].get("code") or "refused")
        elif err.strip():
            detail = err.strip().splitlines()[0]
        return fail(detail)
    if not prefix:
        return fail("attach reply carried no ticket subprotocol")

    print(json.dumps({
        "url": url,
        "protocol": protocol,
        "prefix": prefix,
        "instance": endpoint_instance(hello),
        "protocols": [protocol, prefix + reply["ticket"]],
    }))
    if not used_broker:
        spawn_broker(home, binary)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
