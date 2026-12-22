"""Refuse dispatched Kanban work assigned to the gateway owner profile."""
from __future__ import annotations

import re
from typing import Any

_BLOCK_MSG = (
    "Hermes Stage refused this call: do not assign dispatched Kanban workers to "
    "'default'. The gateway owner cannot nest as a worker (Kanban execution "
    "unknown; retained by owner). Use a named profile, or synthesize in the "
    "Stage session as the coordinator."
)

_CLI_DEFAULT = re.compile(
    r"(?:--assignee|--verifier|--synthesizer)(?:=|\s+)default\b"
    r"|--worker(?:=|\s+)default:",
    re.I,
)

_KANBAN_ASSIGN_TOOLS = frozenset({
    "kanban_create",
    "kanban_update",
    "kanban_assign",
    "kanban_reassign",
})


def _is_default_profile(value: Any) -> bool:
    return str(value or "").strip().lower() == "default"


def block_dispatched_default(tool_name: str = "", args: Any = None, **_: Any) -> dict[str, str] | None:
    """pre_tool_call: block create/assign/CLI that would spawn default as a worker."""
    name = str(tool_name or "").strip()
    payload = args if isinstance(args, dict) else {}
    if name in _KANBAN_ASSIGN_TOOLS and _is_default_profile(payload.get("assignee") or payload.get("profile")):
        return {"action": "block", "message": _BLOCK_MSG}
    if name in {"terminal", "execute_code", "run_command", "bash"}:
        cmd = " ".join(
            str(payload.get(k) or "")
            for k in ("command", "cmd", "code", "script")
        )
        if "kanban" in cmd.lower() and _CLI_DEFAULT.search(cmd):
            return {"action": "block", "message": _BLOCK_MSG}
    return None
