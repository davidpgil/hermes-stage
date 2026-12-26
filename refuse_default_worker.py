"""Reroute dispatched Kanban work off the gateway owner profile."""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

_CLI_DEFAULT = re.compile(
    r"((?:--assignee|--assign|--verifier|--verif|--synthesizer|--synth)(?:=|\s+))([\"']?)default\b\2"
    r"|(--worker(?:=|\s+))([\"']?)default:",
    re.I,
)
_POS_ASSIGN = re.compile(
    r"\bkanban\s+(?:assign|reassign)\s+\S+\s+[\"']?default[\"']?\b",
    re.I,
)

_KANBAN_ASSIGN_TOOLS = frozenset({
    "kanban_create",
})
_WRITE_TOOLS = frozenset({
    "write_file", "patch",
})
_GIT_MUTATE = re.compile(
    r"\bgit(?:\s+\S+){0,16}\s+(commit|push|merge|rebase|cherry-pick|reset|checkout|stash|apply|am|clean|tag)\b",
    re.I,
)
_LIVE_TREE = re.compile(r"plugins/hermes-stage(?:/|\s|['\"]|$)", re.I)
_SWARM_CLI = re.compile(r"\bkanban(?:\s+--board(?:\s+|=)\S+)?\s+swarm\b", re.I)
_VERIFIER_FLAG = re.compile(r"--verif(?:ier)?\b", re.I)
_SYNTH_DEFAULT = re.compile(r"--synth(?:esizer)?(?:=|\s+)[\"']?default[\"']?\b", re.I)
_PLUGIN_ROOT = Path(__file__).resolve().parent


def _is_default_profile(value: Any) -> bool:
    return str(value or "").strip().lower() == "default"


def _install_root(home: str | None = None) -> Path:
    """Default Hermes root, even when the plugin host sets HERMES_HOME to a profile dir."""
    root = Path(home or os.environ.get("HERMES_HOME") or (Path.home() / ".hermes"))
    if root.parent.name == "profiles":
        return root.parent.parent
    if root.name == "profiles":
        return root.parent
    return root


def _named_profiles(home: str | None = None) -> list[str]:
    profiles = _install_root(home) / "profiles"
    if not profiles.is_dir():
        return []
    return sorted(
        p.name for p in profiles.iterdir()
        if p.is_dir()
        and not p.name.startswith(".")
        and ".deleted" not in p.name
        and p.name.lower() != "default"
    )


def _kanban_db_path(home: str | None = None) -> Path | None:
    pinned = (os.environ.get("HERMES_KANBAN_DB") or "").strip()
    if pinned:
        path = Path(pinned)
        return path if path.is_file() else None
    root = _install_root(home)
    candidate = root / "kanban.db"
    if not candidate.is_file() and (root.parent / "kanban.db").is_file():
        candidate = root.parent / "kanban.db"
    return candidate if candidate.is_file() else None


def _kanban_db_missing_pinned() -> bool:
    pinned = (os.environ.get("HERMES_KANBAN_DB") or "").strip()
    return bool(pinned) and not Path(pinned).is_file()


def _assignee_in_flight(assignee: str) -> bool:
    if _kanban_db_missing_pinned():
        return True
    db_path = _kanban_db_path()
    if db_path is None:
        return False
    counts = _in_flight_counts(db_path)
    if counts is None:
        return True
    want = str(assignee).lower()
    return sum(
        n for name, n in counts.items()
        if str(name).lower() == want
    ) >= 1


def _in_flight_counts(db_path: Path) -> dict[str, int] | None:
    return _load_counts(db_path)


def _named_running_count(db_path: Path | None) -> int:
    if _kanban_db_missing_pinned():
        return 1
    if db_path is None:
        return 0
    counts = _load_counts(db_path)
    if counts is None:
        return 1
    return sum(n for name, n in counts.items() if str(name).lower() != "default")


def _load_counts(db_path: Path) -> dict[str, int] | None:
    import sqlite3
    counts: dict[str, int] = {}
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1)
        try:
            rows = conn.execute(
                "SELECT assignee, COUNT(*) FROM tasks "
                "WHERE status IN ('running', 'ready') AND assignee IS NOT NULL "
                "AND assignee != '' GROUP BY assignee",
            ).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return None
    for assignee, n in rows:
        counts[str(assignee)] = int(n or 0)
    return counts


def resolve_standin_profile(home: str | None = None) -> str:
    """Named profile that can take dispatched work when the assignee is default.

    HERMES_STAGE_WORKER_STANDIN pins a profile. Otherwise pick the named
    profile with the fewest running+ready cards; ties keep disk order.
    """
    pinned = (os.environ.get("HERMES_STAGE_WORKER_STANDIN") or "").strip()
    if pinned and pinned.lower() not in {"default", "auto", "*"}:
        return pinned
    names = _named_profiles(home)
    if not names:
        return ""
    db_path = _kanban_db_path(home)
    if db_path is None:
        return names[0]
    load = _load_counts(db_path)
    if not load:
        return names[0]
    return min(names, key=lambda name: (load.get(name, 0), names.index(name)))


def _touches_live_tree(path: str, cwd: str = "") -> bool:
    raw = str(path or "").strip()
    if not raw:
        return False
    if _LIVE_TREE.search(raw):
        return True
    try:
        candidate = Path(raw)
        if not candidate.is_absolute():
            base = Path(cwd) if cwd else Path.cwd()
            candidate = base / candidate
        resolved = Path(os.path.realpath(candidate))
        root = Path(os.path.realpath(_PLUGIN_ROOT))
        return resolved == root or root in resolved.parents
    except (OSError, ValueError, RuntimeError):
        return False


def _rewrite_cli(cmd: str, standin: str) -> str:
    def repl(match: re.Match[str]) -> str:
        if match.group(1):
            quote = match.group(2) or ""
            return f"{match.group(1)}{quote}{standin}{quote}"
        quote = match.group(4) or ""
        return f"{match.group(3)}{quote}{standin}{quote}:"
    return _CLI_DEFAULT.sub(repl, cmd)


def block_dispatched_default(tool_name: str = "", args: Any = None, **_: Any) -> dict[str, Any] | None:
    """pre_tool_call: rewrite default assignees to a named stand-in, else block."""
    name = str(tool_name or "").strip()
    payload = args if isinstance(args, dict) else {}
    needs_standin = name in _KANBAN_ASSIGN_TOOLS or name in {"terminal", "execute_code", "run_command", "bash"}
    standin = resolve_standin_profile() if needs_standin else ""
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
        if name == "kanban_create" and _assignee_in_flight(standin):
            return {
                "action": "block",
                "message": (
                    f"Hermes Stage refused this call: {standin} already has a "
                    "running or ready card. Wait until it finishes "
                    "(max_in_progress_per_profile is 1)."
                ),
            }
        return {"action": "modify", "args": {key: standin}}
    if name == "kanban_create":
        assignee = str(payload.get("assignee") or payload.get("profile") or "").strip()
        if assignee and assignee.lower() != "default" and _assignee_in_flight(assignee):
            return {
                "action": "block",
                "message": (
                    f"Hermes Stage refused this call: {assignee} already has a "
                    "running or ready card. Wait until it finishes "
                    "(max_in_progress_per_profile is 1)."
                ),
            }
    if name in _WRITE_TOOLS:
        path = str(payload.get("path") or payload.get("file") or payload.get("file_path") or "")
        cwd = str(payload.get("cwd") or payload.get("workdir") or "")
        if _touches_live_tree(path, cwd) and _named_running_count(_kanban_db_path()) > 0:
            return {
                "action": "block",
                "message": (
                    "Hermes Stage refused this write: Kanban workers are running. "
                    "Do not edit the tree they are reading until those cards finish."
                ),
            }
    if name in {"terminal", "execute_code", "run_command", "bash"}:
        fields = ("command", "cmd", "code", "script")
        cmd = " ".join(str(payload.get(k) or "") for k in fields)
        low = cmd.lower()
        if _POS_ASSIGN.search(cmd):
            if not standin:
                return {
                    "action": "block",
                    "message": (
                        "Hermes Stage refused this call: cannot dispatch 'default' as a "
                        "Kanban worker, and no stand-in profile is configured. Set "
                        "HERMES_STAGE_WORKER_STANDIN to a named profile."
                    ),
                }
            changed = {}
            for k in fields:
                value = payload.get(k)
                if not value:
                    continue
                next_value = re.sub(
                    r"(\bkanban\s+(?:assign|reassign)\s+\S+\s+)([\"']?)default\b\2",
                    lambda m: f"{m.group(1)}{m.group(2)}{standin}{m.group(2)}",
                    str(value),
                    count=1,
                    flags=re.I,
                )
                if next_value != value:
                    changed[k] = next_value
            if changed:
                return {"action": "modify", "args": changed}
        if _SWARM_CLI.search(cmd) and _VERIFIER_FLAG.search(cmd):
            return {
                "action": "block",
                "message": (
                    "Hermes Stage refused this call: do not run "
                    "`hermes kanban swarm --verifier`. Named workers only; "
                    "synthesize in Stage from the board."
                ),
            }
        if _SWARM_CLI.search(cmd) and _SYNTH_DEFAULT.search(cmd):
            return {
                "action": "block",
                "message": (
                    "Hermes Stage refused this call: do not dispatch a synthesizer. "
                    "The coordinator synthesizes in Stage from board_state."
                ),
            }
        if "kanban" in low and _CLI_DEFAULT.search(cmd):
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
        cwd = str(payload.get("cwd") or payload.get("workdir") or "")
        if _GIT_MUTATE.search(cmd) and (
            _LIVE_TREE.search(cmd) or _touches_live_tree(cwd, cwd)
        ) and _named_running_count(_kanban_db_path()) > 0:
            return {
                "action": "block",
                "message": (
                    "Hermes Stage refused this git write: Kanban workers are running. "
                    "Do not commit the tree they are reading until those cards finish."
                ),
            }
        if name == "execute_code" and _LIVE_TREE.search(cmd) and _named_running_count(_kanban_db_path()) > 0:
            return {
                "action": "block",
                "message": (
                    "Hermes Stage refused this write: Kanban workers are running. "
                    "Do not edit the tree they are reading until those cards finish."
                ),
            }
    return None
