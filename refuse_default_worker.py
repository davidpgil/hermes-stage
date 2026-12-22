"""Reroute dispatched Kanban work off the gateway owner profile."""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

_CLI_DEFAULT = re.compile(
    r"((?:--assignee|--verifier|--synthesizer)(?:=|\s+))default\b"
    r"|(--worker(?:=|\s+))default:",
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


def resolve_standin_profile(home: str | None = None) -> str:
    """Named profile that can take dispatched work when the assignee is default."""
    pinned = (os.environ.get("HERMES_STAGE_WORKER_STANDIN") or "").strip()
    if pinned and pinned.lower() != "default":
        return pinned
    root = Path(home or os.environ.get("HERMES_HOME") or (Path.home() / ".hermes"))
    profiles = root / "profiles"
    if not profiles.is_dir() and root.name != "profiles":
        alt = root.parent / "profiles"
        if alt.is_dir():
            profiles = alt
    if not profiles.is_dir():
        return ""
    names = sorted(
        p.name for p in profiles.iterdir()
        if p.is_dir()
        and not p.name.startswith(".")
        and ".deleted" not in p.name
        and p.name.lower() != "default"
    )
    return names[0] if names else ""


def _rewrite_cli(cmd: str, standin: str) -> str:
    def repl(match: re.Match[str]) -> str:
        if match.group(1):
            return f"{match.group(1)}{standin}"
        return f"{match.group(2)}{standin}:"
    return _CLI_DEFAULT.sub(repl, cmd)


def block_dispatched_default(tool_name: str = "", args: Any = None, **_: Any) -> dict[str, Any] | None:
    """pre_tool_call: rewrite default assignees to a named stand-in, else block."""
    name = str(tool_name or "").strip()
    payload = args if isinstance(args, dict) else {}
    standin = resolve_standin_profile()
    if name in _KANBAN_ASSIGN_TOOLS and _is_default_profile(payload.get("assignee") or payload.get("profile")):
        if not standin:
            return {
                "action": "block",
                "message": (
                    "Hermes Stage refused this call: cannot dispatch 'default' as a "
                    "Kanban worker, and no stand-in profile is configured. Set "
                    "HERMES_STAGE_WORKER_STANDIN to a named profile."
                ),
            }
        key = "assignee" if "assignee" in payload or "profile" not in payload else "profile"
        return {"action": "modify", "args": {key: standin}}
    if name in {"terminal", "execute_code", "run_command", "bash"}:
        fields = ("command", "cmd", "code", "script")
        cmd = " ".join(str(payload.get(k) or "") for k in fields)
        if "kanban" in cmd.lower() and _CLI_DEFAULT.search(cmd):
            if not standin:
                return {
                    "action": "block",
                    "message": (
                        "Hermes Stage refused this call: cannot dispatch 'default' as a "
                        "Kanban worker, and no stand-in profile is configured. Set "
                        "HERMES_STAGE_WORKER_STANDIN to a named profile."
                    ),
                }
            rewritten = _rewrite_cli(cmd, standin)
            for k in fields:
                if payload.get(k):
                    return {"action": "modify", "args": {k: rewritten}}
    return None
