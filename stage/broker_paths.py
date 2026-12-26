"""Shared broker socket and lock paths for the Stage ticket broker."""
from __future__ import annotations

import os

SOCKET_NAME = "hs-ticket.sock"
LOCK_NAME = "hs-ticket.lock"


def broker_socket(home: str) -> str:
    return os.path.join(home, "state", SOCKET_NAME)
