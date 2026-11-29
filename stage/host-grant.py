#!/usr/bin/env python3
"""Mint a host-scoped gateway ticket for Hermes Stage.

This is a plugin-owned client helper. It uses Hermes' public attach API; it does
not modify or import-write Hermes core. A host-scoped ticket lets one Stage
connection serve every profile the gateway serves, which is what the plugin-owned
room needs to create member sessions without one connection per profile.
"""
from __future__ import annotations

import contextlib
import json
import os
from pathlib import Path
import sys

ROOT = Path(os.environ.get("HERMES_PYTHON_SRC_ROOT") or Path(__file__).resolve().parents[2])
sys.path.insert(0, str(ROOT))


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: host-grant.py <home>", file=sys.stderr)
        return 2
    home = sys.argv[1]

    try:
        from pm.environments import activate_dependencies
        activate_dependencies(ROOT)
    except Exception as exc:  # dependency environment is terminal
        print(f"gateway unavailable: bootstrap_dependencies\n{exc}", file=sys.stderr)
        return 1

    try:
        from hermes_cli.gateway_runtime_attach import attach_gateway, mint_ticket
        from hermes_cli.gateway_client import gateway_ws_target
    except Exception as exc:
        print(f"gateway unavailable: import failed\n{exc}", file=sys.stderr)
        return 1

    try:
        attached = attach_gateway(home, start=True, timeout=30)
        if attached.ticket is None:
            print(f"gateway starting: deadline", file=sys.stderr)
            return 1
        ticket = mint_ticket(home, attached.receipt.endpoint, scope="host")
        url, protocols = gateway_ws_target(attached.receipt.endpoint, ticket)
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        return 1

    print(json.dumps({"url": url, "protocols": protocols}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
