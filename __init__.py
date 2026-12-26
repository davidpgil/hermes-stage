"""Hermes Stage — `hermes stage` CLI entrypoint.

Public plugin APIs only: the plugin registers a CLI subcommand and launches its
own Ink host. The plugin uses the public `hermes_constants.get_hermes_home` and
`agent.secret_scope` APIs; no private Hermes internals, no core patches, and no
`hermes --tui` renderer changes.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
import importlib.util

from hermes_constants import get_hermes_home, get_default_hermes_root

PLUGIN_ROOT = Path(__file__).resolve().parent
STAGE_ENTRY = PLUGIN_ROOT / "stage" / "entry.mjs"

_refuse_spec = importlib.util.spec_from_file_location(
    "refuse_default_worker", PLUGIN_ROOT / "refuse_default_worker.py",
)
_refuse_mod = importlib.util.module_from_spec(_refuse_spec)
assert _refuse_spec.loader is not None
_refuse_spec.loader.exec_module(_refuse_mod)
block_dispatched_default = _refuse_mod.block_dispatched_default

# Stage needs paths and process basics, not the launch profile's credentials.
STAGE_ENV_KEEP = {
    "PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR",
    "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
    "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS",
    "HERMES_INSTALL_DIR", "NODE_PATH", "NODE_OPTIONS", "NODE_ENV", "PYTHONPATH",
    "HERMES_STAGE_HERMES_BIN",
}


def _stage_env() -> dict[str, str]:
    """Environment for the Stage host: allowlisted basics, no provider secrets."""
    return {k: v for k, v in os.environ.items()
            if k in STAGE_ENV_KEEP or k.startswith("HERMES_STAGE_")}


def _profile_home() -> Path:
    """Active profile home, resolved through the public Hermes helper."""
    return Path(get_hermes_home())


def _install_root() -> Path | None:
    """Locate the Hermes install that ships ui-tui/dist/scripts/gateway_bootstrap.py.

    Resolves the `hermes` launcher first (its real path is inside the install tree),
    then falls back to the interpreter path and the usual home layout. No Hermes
    core imports.
    """
    candidates: list[Path] = []

    launcher = shutil.which("hermes")
    if launcher:
        candidates.extend(Path(launcher).resolve().parents)

    candidates.extend(Path(sys.executable).resolve().parents)

    for base in (os.environ.get("HERMES_INSTALL_DIR"), str(get_hermes_home())):
        if base:
            candidates.append(Path(base))
            candidates.append(Path(base) / "hermes-agent")

    seen: set[Path] = set()
    for parent in candidates:
        if parent in seen:
            continue
        seen.add(parent)
        if (parent / "ui-tui" / "dist" / "scripts" / "gateway_bootstrap.py").exists():
            return parent
    return None


def _setup(parser) -> None:
    parser.add_argument(
        "--stage-dir",
        default=str(STAGE_ENTRY.parent),
        help="Directory containing the Stage host (default: bundled stage/)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print the resolved Stage entrypoint and environment instead of launching it",
    )


def _handler(args) -> int:
    stage_dir = Path(getattr(args, "stage_dir", "") or STAGE_ENTRY.parent)
    entry = stage_dir / "entry.mjs"

    root = _install_root()
    default_home = _profile_home()

    if getattr(args, "dry_run", False):
        print(f"stage_dir: {stage_dir}")
        print(f"entry:     {entry} (exists={entry.exists()})")
        print(f"install:   {root}")
        print(f"python:    {sys.executable}")
        print(f"node:      {shutil.which('node')}")
        print(f"profile:  {default_home}")
        return 0

    if not entry.exists():
        print(
            "Hermes Stage: the Ink host is missing.\n"
            f"Expected entrypoint: {entry}",
            file=sys.stderr,
        )
        return 3

    if root is None:
        print(
            "Hermes Stage: could not locate the Hermes install (ui-tui gateway bootstrap).",
            file=sys.stderr,
        )
        return 4

    node = shutil.which("node")
    if not node:
        print("Hermes Stage: `node` not found on PATH (Node 22+ required).", file=sys.stderr)
        return 2
    try:
        probe = subprocess.run(
            [node, "--version"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        version = probe.stdout.strip()
        parts = version.lstrip("v").split(".")
        major = int(parts[0])
        minor = int(parts[1]) if len(parts) > 1 else 0
    except Exception:
        print("Hermes Stage: could not determine the Node version.", file=sys.stderr)
        return 2
    if major < 22 or (major == 22 and minor < 5):
        print(
            f"Hermes Stage: Node 22.5+ required (found {version or 'unknown'}).",
            file=sys.stderr,
        )
        return 2

    if not (stage_dir / "node_modules" / "ink").exists():
        print(
            "Hermes Stage: stage dependencies are not installed.\n"
            f"Run: cd {stage_dir} && npm install --no-audit --no-fund",
            file=sys.stderr,
        )
        return 5

    env = _stage_env()
    env["HERMES_STAGE_ROOT"] = str(root)
    env["HERMES_STAGE_PYTHONPATH"] = os.pathsep.join(
        str(p) for p in sys.path if p and ("site-packages" in str(p) or str(p) == str(root))
    )
    env["HERMES_STAGE_PY"] = sys.executable
    env["HERMES_STAGE_HOME"] = str(default_home)
    os.execve(node, [node, str(entry)], env)
    return 0  # unreachable


# --- Stage protocol tools -------------------------------------------------
#
# The room driver is Node; the persisted room state (state/hermes-stage-room.json
# under the active profile home) is the documented file the Python plugin host
# reads. History is a tool call, never part of a member prompt. Results are
# bounded and carry an explicit truncation marker.

MAX_TOOL_ENTRIES = 50


def _safe_int(value, default):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default
MAX_TOOL_TEXT_CHARS = 2000


def _active_profile() -> str:
    parts = Path(get_hermes_home()).parts
    if len(parts) >= 2 and parts[-2] == "profiles":
        return parts[-1]
    return "default"


def _thread_id_for_profile(profile: str) -> str:
    """The active group thread that holds this profile, else its own solo thread."""
    try:
        conn = _room_db()
        try:
            row = conn.execute(
                "SELECT r.id FROM rooms r JOIN room_members m ON m.room_id = r.id "
                "WHERE r.kind = 'group' AND r.status = 'active' AND m.profile = ? "
                "ORDER BY r.updated_at DESC LIMIT 1",
                (profile,),
            ).fetchone()
            if row and row[0]:
                return str(row[0])
        finally:
            conn.close()
    except Exception:
        pass
    return f"solo-{profile}"


def _short_id_hash(value: str) -> str:
    h = 5381
    for ch in str(value):
        code = ord(ch)
        units = (code,) if code <= 0xFFFF else (
            0xD800 + ((code - 0x10000) >> 10),
            0xDC00 + ((code - 0x10000) & 0x3FF),
        )
        for unit in units:
            h = ((h << 5) + h + unit) & 0xFFFFFFFF
    return f"{h:08x}"


def _safe_room_id(value: str) -> str:
    original = str(value or "").strip()
    if not original:
        return "stage"
    raw = re.sub(r"[^a-z0-9_-]+", "-", original.lower()).strip("-")
    base = raw or "stage"
    if base == original:
        return base
    return f"{base}-{_short_id_hash(original)}"


def _room_state_path(thread: str = "") -> Path:
    """The caller's thread state file (solo-<profile> or its active group thread)."""
    profile = _active_profile()
    thread_id = thread or _thread_id_for_profile(profile)
    safe = _safe_room_id(thread_id)
    home = Path(get_hermes_home())
    if safe == "stage":
        return home / "state" / "hermes-stage-room.json"
    return home / "state" / f"hermes-stage-room-{safe}.json"


def _resolve_room_thread(room: str) -> str:
    """Resolve a room name or id to its thread id; fall back to the raw value."""
    name = str(room or "").strip()
    if not name:
        return ""
    try:
        conn = _room_db()
        try:
            row = conn.execute(
                "SELECT id FROM rooms WHERE id = ? OR name = ? ORDER BY updated_at DESC LIMIT 1",
                (name, name),
            ).fetchone()
            if row and row[0]:
                return str(row[0])
        finally:
            conn.close()
    except Exception:
        pass
    return name


def _load_room_state(room: str = "") -> dict:
    try:
        data = json.loads(_room_state_path(_resolve_room_thread(room)).read_text(encoding="utf-8"))
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def _dialogue_entries(state: dict) -> list[dict]:
    entries = state.get("dialogue")
    return [e for e in entries if isinstance(e, dict)] if isinstance(entries, list) else []


def _truncate(text: str, limit: int = MAX_TOOL_TEXT_CHARS) -> str:
    text = str(text or "")
    if len(text) <= limit:
        return text
    return text[:limit] + " … [truncated]"


def _entry_row(entry: dict) -> dict:
    return {
        "seq": _safe_int(entry.get("seq"), 0),
        "round": _safe_int(entry.get("round"), 0),
        "kind": entry.get("kind"),
        "speaker": entry.get("speaker"),
        "text": _truncate(entry.get("text")),
    }


def _handle_read_room(args: dict, **kwargs) -> str:
    room_arg = str(args.get("room") or "").strip()
    state = _load_room_state(room_arg)
    entries = _dialogue_entries(state)
    profile = _active_profile()
    since_seq = args.get("since_seq")
    since_round = args.get("since_round")
    limit = max(1, min(_safe_int(args.get("limit"), 20), MAX_TOOL_ENTRIES))
    flt = str(args.get("filter") or "").strip().lower()
    topic = str(args.get("topic") or "").strip().lower()
    out = []
    for entry in entries:
        seq = _safe_int(entry.get("seq"), 0)
        if since_seq is not None and seq <= _safe_int(since_seq, -1):
            continue
        if since_round is not None and _safe_int(entry.get("round"), 0) < _safe_int(since_round, 0):
            continue
        if flt == "mentions":
            addrs = entry.get("addresses")
            if isinstance(addrs, list) and profile not in addrs:
                continue
        elif flt == "mine":
            if entry.get("profile") != profile:
                continue
        elif flt == "topic":
            if topic and topic not in str(entry.get("text") or "").lower():
                continue
        out.append(_entry_row(entry))
    truncated = len(out) > limit
    if since_seq is not None or since_round is not None:
        # Forward page: the oldest entries after the cursor, with a next cursor.
        out = out[:limit]
        next_seq = out[-1]["seq"] if out else None
    else:
        # No cursor: the most recent entries.
        out = out[-limit:]
        next_seq = None
    return json.dumps({
        "room": room_arg or "Hermes Stage Room",
        "entries": out,
        "truncated": truncated,
        "next_seq": next_seq,
    }, ensure_ascii=False)


def _handle_search_room(args: dict, **kwargs) -> str:
    query = str(args.get("query") or "").strip().lower()
    limit = max(1, min(_safe_int(args.get("limit"), 20), MAX_TOOL_ENTRIES))
    since_seq = args.get("since_seq")
    if not query:
        return json.dumps({"query": "", "entries": [], "truncated": False, "next_seq": None})
    hits = []
    for entry in _dialogue_entries(_load_room_state(str(args.get("room") or ""))):
        seq = _safe_int(entry.get("seq"), 0)
        if since_seq is not None and seq <= _safe_int(since_seq, -1):
            continue
        if query in str(entry.get("text") or "").lower():
            hits.append(_entry_row(entry))
    truncated = len(hits) > limit
    hits = hits[:limit]
    next_seq = hits[-1]["seq"] if hits else None
    return json.dumps({
        "query": query, "entries": hits, "truncated": truncated, "next_seq": next_seq,
    }, ensure_ascii=False)


def _handle_room_state(args: dict, **kwargs) -> str:
    state = _load_room_state()
    entries = _dialogue_entries(state)
    cursors = state.get("memberCursors") if isinstance(state.get("memberCursors"), dict) else {}
    unread = state.get("unread") if isinstance(state.get("unread"), dict) else {}
    last_seq = max((_safe_int(e.get("seq"), 0) for e in entries), default=0)
    profiles = sorted({str(e.get("profile")) for e in entries if e.get("profile")} | set(cursors))
    return json.dumps({
        "room": str(args.get("room") or "Hermes Stage Room"),
        "dialogue_entries": len(entries),
        "last_seq": last_seq,
        "profiles": profiles,
        "member_cursors": cursors,
        "unread": unread,
    }, ensure_ascii=False)


def _handle_list_members(args: dict, **kwargs) -> str:
    """List the install roster on demand (paged); tombstones never resolve."""
    query = str(args.get("query") or "").strip().lower()
    limit = max(1, min(_safe_int(args.get("limit"), 20), MAX_TOOL_ENTRIES))
    root = Path(get_default_hermes_root())
    names = []
    if (root / "config.yaml").exists():
        names.append("default")
    profiles_dir = root / "profiles"
    try:
        for entry in sorted(profiles_dir.iterdir()):
            if not entry.is_dir():
                continue
            name = entry.name
            if name.startswith(".") or ".deleted" in name:
                continue
            names.append(name)
    except Exception:
        pass
    if query:
        names = [name for name in names if query in name.lower()]
    truncated = len(names) > limit
    return json.dumps({"members": names[:limit], "truncated": truncated}, ensure_ascii=False)


# --- Kanban board state (read-only) --------------------------------------
#
# The shared board DB lives at the default Hermes root (HERMES_KANBAN_DB pins
# it). The plugin reads it read-only; card creation and progress go through the
# native kanban_* tools or the `hermes kanban` CLI. A room-tagged card carries
# tenant = <room id>.

_BOARD_STATUS_ORDER = (
    "running", "ready", "todo", "blocked", "review", "triage", "scheduled",
    "done", "archived",
)


def _kanban_db_path() -> Path:
    pinned = os.environ.get("HERMES_KANBAN_DB", "").strip()
    if pinned:
        return Path(pinned)
    return Path(get_default_hermes_root()) / "kanban.db"


def _handle_board_state(args: dict, **kwargs) -> str:
    room = str(args.get("room") or "").strip() or "stage"
    status = str(args.get("status") or "").strip().lower()
    limit = max(1, min(_safe_int(args.get("limit"), 20), MAX_TOOL_ENTRIES))
    path = _kanban_db_path()
    if not path.exists():
        return json.dumps({
            "room": room, "counts": {}, "cards": [], "truncated": False, "note": "no board",
        }, ensure_ascii=False)
    try:
        import sqlite3
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
    except Exception as exc:
        return json.dumps({"room": room, "error": f"board unavailable: {exc}"}, ensure_ascii=False)
    try:
        counts = {}
        for row in conn.execute(
            "SELECT status, COUNT(*) AS n FROM tasks WHERE tenant = ? GROUP BY status", (room,),
        ):
            counts[str(row["status"])] = int(row["n"] or 0)
        order = " ".join(
            f"WHEN '{name}' THEN {idx}" for idx, name in enumerate(_BOARD_STATUS_ORDER)
        )
        sql = (
            "SELECT id, title, assignee, status, created_at, started_at, completed_at "
            "FROM tasks WHERE tenant = ?"
        )
        params: list = [room]
        if status:
            sql += " AND status = ?"
            params.append(status)
        sql += f" ORDER BY CASE status {order} ELSE 99 END, created_at DESC LIMIT ?"
        params.append(limit + 1)
        rows = conn.execute(sql, tuple(params)).fetchall()
        truncated = len(rows) > limit
        page = rows[:limit]
        ids = [str(row["id"]) for row in page]
        parents_by: dict[str, list[str]] = {}
        comments_by: dict[str, sqlite3.Row] = {}
        if ids:
            placeholders = ",".join("?" for _ in ids)
            for r in conn.execute(
                f"SELECT child_id, parent_id FROM task_links WHERE child_id IN ({placeholders}) ORDER BY parent_id",
                tuple(ids),
            ):
                parents_by.setdefault(str(r["child_id"]), []).append(str(r["parent_id"]))
            for r in conn.execute(
                f"SELECT task_id, author, body FROM task_comments WHERE task_id IN ({placeholders}) ORDER BY id DESC",
                tuple(ids),
            ):
                key = str(r["task_id"])
                if key not in comments_by:
                    comments_by[key] = r
        cards = []
        for row in page:
            task_id = str(row["id"])
            comment = comments_by.get(task_id)
            cards.append({
                "id": task_id,
                "title": _truncate(row["title"], 200),
                "assignee": row["assignee"] or "",
                "status": row["status"],
                "parents": parents_by.get(task_id, []),
                "created_at": _safe_int(row["created_at"], 0),
                "started_at": _safe_int(row["started_at"], 0),
                "completed_at": _safe_int(row["completed_at"], 0),
                "last_comment": (
                    {"author": comment["author"], "body": _truncate(comment["body"], 200)}
                    if comment else None
                ),
            })
        return json.dumps({
            "room": room, "counts": counts, "cards": cards, "truncated": truncated,
        }, ensure_ascii=False)
    except Exception as exc:
        return json.dumps({"room": room, "error": f"board read failed: {exc}"}, ensure_ascii=False)
    finally:
        try:
            conn.close()
        except Exception:
            pass


_READ_ROOM_SCHEMA = {
    "name": "read_room",
    "description": (
        "Read bounded dialogue from the Hermes Stage room since a sequence or round. "
        "History is a tool call, not part of the member prompt."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "room": {"type": "string", "description": "Room name (default: Hermes Stage Room)."},
            "since_seq": {"type": "integer", "description": "Return entries with seq greater than this."},
            "since_round": {"type": "integer", "description": "Return entries from this round onward."},
            "filter": {
                "type": "string",
                "enum": ["mentions", "mine", "topic"],
                "description": "mentions: entries addressed to you; mine: your own entries; topic: entries matching the topic keyword.",
            },
            "topic": {"type": "string", "description": "Keyword for filter=topic."},
            "limit": {"type": "integer", "description": "Maximum entries to return (default 20, max 50)."},
        },
    },
}

_SEARCH_ROOM_SCHEMA = {
    "name": "search_room",
    "description": "Keyword search over the Hermes Stage room dialogue. No embeddings; results are bounded and truncated.",
    "parameters": {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Case-insensitive keyword to match in dialogue text."},
            "room": {"type": "string", "description": "Room name or id (default: the caller's active room)."},
            "since_seq": {"type": "integer", "description": "Return hits with seq greater than this (forward cursor)."},
            "limit": {"type": "integer", "description": "Maximum entries to return (default 20, max 50)."},
        },
        "required": ["query"],
    },
}

_ROOM_STATE_SCHEMA = {
    "name": "room_state",
    "description": "Summarize the Hermes Stage room state: dialogue size, last sequence, profiles, member cursors, and unread counts.",
    "parameters": {
        "type": "object",
        "properties": {
            "room": {"type": "string", "description": "Room name (default: Hermes Stage Room)."},
        },
    },
}

_LIST_MEMBERS_SCHEMA = {
    "name": "list_members",
    "description": "List the install roster on demand (paged). The room header carries only the room's members; tombstones never resolve.",
    "parameters": {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Case-insensitive substring filter on the profile name."},
            "limit": {"type": "integer", "description": "Maximum members to return (default 20, max 50)."},
        },
    },
}

_BOARD_STATE_SCHEMA = {
    "name": "board_state",
    "description": (
        "Read the room-tagged Kanban cards (tenant = room id) read-only: counts by "
        "status, card rows with assignee, status, parents, and the last comment. "
        "Bounded and truncated; the plugin never writes the board."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "room": {"type": "string", "description": "Room id (tenant) to read (default: solo-default)."},
            "status": {"type": "string", "description": "Optional status filter (running, ready, todo, blocked, review, done, ...)."},
            "limit": {"type": "integer", "description": "Maximum cards to return (default 20, max 50)."},
        },
    },
}


# --- Room summary chain ---------------------------------------------------
#
# The Node room driver owns the head and the fold trigger; this plugin-host
# command performs the model call through ctx.llm.complete_structured. A helper
# subprocess cannot call ctx.llm, so the plugin-host command is the bridge.

_CTX = None

_FOLD_SCHEMA = {
    "type": "object",
    "properties": {
        "decisions": {"type": "array", "items": {"type": "string"}},
        "owners": {"type": "array", "items": {"type": "string"}},
        "open_questions": {"type": "array", "items": {"type": "string"}},
        "file_paths": {"type": "array", "items": {"type": "string"}},
        "unresolved_failures": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["decisions", "owners", "open_questions", "file_paths", "unresolved_failures"],
}

_FOLD_INSTRUCTIONS = (
    "You fold a Hermes Stage room dialogue into a compact room-state head. "
    "Read the current head and the new entries. Return ONLY the new items the "
    "entries add: decisions, owners, open questions, file paths, and unresolved "
    "failures. Do not repeat items already in the head. Keep each item one short "
    "line. If nothing new, return empty arrays."
)


def _result_field(result, name, default=None):
    if isinstance(result, dict):
        return result.get(name, default)
    return getattr(result, name, default)


def _handle_stage_fold(raw_args: str, **kwargs) -> str:
    path = str(raw_args or "").strip()
    if len(path) >= 2 and path[0] == path[-1] and path[0] in "\"'":
        path = path[1:-1].strip()
    if not path:
        return json.dumps({"error": "missing request path"})
    try:
        resolved = Path(path).resolve()
    except Exception as exc:
        return json.dumps({"error": f"cannot read request: {exc}"})
    if ".." in Path(path).parts:
        return json.dumps({"error": "invalid request path"})
    state_dir = (Path(get_hermes_home()) / "state").resolve()
    try:
        resolved.relative_to(state_dir)
    except ValueError:
        return json.dumps({"error": "fold path must be in state/"})
    if not resolved.name.startswith("hermes-stage-fold-request"):
        return json.dumps({"error": "fold path must be a fold request"})
    try:
        raw = resolved.read_text(encoding="utf-8")
    except Exception as exc:
        return json.dumps({"error": f"cannot read request: {exc}"})
    if len(raw) > 200_000:
        return json.dumps({"error": "fold request too large"})
    try:
        request = json.loads(raw)
    except Exception as exc:
        return json.dumps({"error": f"cannot read request: {exc}"})
    head = request.get("head") if isinstance(request, dict) else None
    entries = request.get("entries") if isinstance(request, dict) else None
    lines = []
    for entry in entries if isinstance(entries, list) else []:
        if not isinstance(entry, dict):
            continue
        lines.append(f"[round {entry.get('round')}] {entry.get('speaker')}: {entry.get('text')}")
    input_text = (
        "Current head:\n" + json.dumps(head or {}, ensure_ascii=False)
        + "\n\nNew entries:\n" + "\n".join(lines)
    )
    ctx = _CTX
    if ctx is None:
        return json.dumps({"error": "plugin context unavailable"})
    try:
        result = ctx.llm.complete_structured(
            instructions=_FOLD_INSTRUCTIONS,
            input=[{"type": "text", "text": input_text}],
            json_schema=_FOLD_SCHEMA,
            schema_name="stage_room_fold",
            max_tokens=1200,
            purpose="stage-room-fold",
        )
    except Exception as exc:
        return json.dumps({"error": f"fold call failed: {exc}"})
    parsed = _result_field(result, "parsed")
    if not isinstance(parsed, dict):
        text = str(_result_field(result, "text", "") or "")
        return json.dumps({"error": "fold returned no JSON", "text": text[:500]})
    return json.dumps(parsed, ensure_ascii=False)


# --- Room registry --------------------------------------------------------
#
# Rooms are small fixed-membership teams stored in plugin_db("hermes-stage").
# The Node room driver reads the same store read-only (stage/room-registry.mjs).
# A profile may propose a room; membership stays explicit.

_ROOM_KIND_CAP = {"coordinator": 8, "work": 6, "bulletin": 8}
_PROPOSE_KINDS = frozenset(_ROOM_KIND_CAP)


_ROOM_SCHEMA_READY = False


def _room_db():
    global _ROOM_SCHEMA_READY
    from plugins.plugin_storage import plugin_db
    conn = plugin_db("hermes-stage")
    if _ROOM_SCHEMA_READY:
        return conn
    conn.execute(
        "CREATE TABLE IF NOT EXISTS rooms ("
        "id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, "
        "coordinator TEXT NOT NULL DEFAULT 'default', board TEXT NOT NULL DEFAULT '', "
        "status TEXT NOT NULL DEFAULT 'active', updated_at INTEGER NOT NULL DEFAULT 0)"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS room_members ("
        "room_id TEXT NOT NULL, profile TEXT NOT NULL, PRIMARY KEY (room_id, profile))"
    )
    cols = {str(row[1]) for row in conn.execute("PRAGMA table_info(rooms)")}
    if "status" not in cols:
        conn.execute("ALTER TABLE rooms ADD COLUMN status TEXT NOT NULL DEFAULT 'active'")
    if "updated_at" not in cols:
        conn.execute("ALTER TABLE rooms ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0")
    _ROOM_SCHEMA_READY = True
    return conn


def _handle_stage_rooms(args: dict, **kwargs) -> str:
    action = str(args.get("action") or "list").strip().lower()
    try:
        conn = _room_db()
    except Exception as exc:
        return json.dumps({"error": f"room store unavailable: {exc}"})
    try:
        if action == "list":
            rooms = []
            for row in conn.execute("SELECT id, name, kind, coordinator, board, status, updated_at FROM rooms ORDER BY id"):
                members = [r[0] for r in conn.execute(
                    "SELECT profile FROM room_members WHERE room_id = ? ORDER BY profile", (row[0],))]
                rooms.append({
                    "id": row[0], "name": row[1], "kind": row[2],
                    "coordinator": row[3], "board": row[4],
                    "status": row[5], "updated_at": row[6], "members": members,
                })
            return json.dumps({"rooms": rooms}, ensure_ascii=False)
        if action == "propose":
            room_id = str(args.get("id") or "").strip()
            kind = str(args.get("kind") or "work").strip().lower()
            if not room_id or kind not in _PROPOSE_KINDS:
                return json.dumps({"error": "propose needs id and kind coordinator|work|bulletin"})
            if room_id.startswith("solo-"):
                return json.dumps({"error": "room id must not use the solo- thread prefix"})
            name = str(args.get("name") or room_id).strip()
            coordinator = str(args.get("coordinator") or "default").strip() or "default"
            members = args.get("members") or []
            if isinstance(members, str):
                members = [members]
            members = [str(m).strip() for m in members if str(m).strip()]
            members = [m for m in dict.fromkeys(members) if not m.startswith(".") and ".deleted" not in m]
            members = members[:_ROOM_KIND_CAP[kind]]
            existing = conn.execute("SELECT status FROM rooms WHERE id = ?", (room_id,)).fetchone()
            if existing and str(existing[0]) == "archived":
                return json.dumps({"error": f"room {room_id} is archived; unarchive it first"})
            conn.execute(
                "INSERT INTO rooms (id, name, kind, coordinator, board, status, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 0) "
                "ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind, "
                "coordinator=excluded.coordinator, board=excluded.board, status='active'",
                (room_id, name, kind, coordinator, str(args.get("board") or "")),
            )
            conn.execute("DELETE FROM room_members WHERE room_id = ?", (room_id,))
            for member in members:
                conn.execute("INSERT OR IGNORE INTO room_members (room_id, profile) VALUES (?, ?)", (room_id, member))
            conn.commit()
            return json.dumps({
                "room": {"id": room_id, "name": name, "kind": kind,
                         "coordinator": coordinator, "members": members},
            }, ensure_ascii=False)
        return json.dumps({"error": f"unknown action: {action}"})
    finally:
        conn.close()


_STAGE_ROOMS_SCHEMA = {
    "name": "stage_rooms",
    "description": "List or propose a Hermes Stage room (a small fixed-membership team). Membership stays explicit; tombstones never enter a room.",
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["list", "propose"], "description": "list rooms, or propose one."},
            "id": {"type": "string", "description": "Room id (propose)."},
            "name": {"type": "string", "description": "Room name (propose)."},
            "kind": {"type": "string", "enum": ["coordinator", "work", "bulletin"], "description": "Room kind (propose)."},
            "coordinator": {"type": "string", "description": "Coordinator profile (default: default)."},
            "members": {"type": "array", "items": {"type": "string"}, "description": "Explicit member profiles (capped by kind)."},
            "board": {"type": "string", "description": "Optional Kanban board slug bound to the room."},
        },
    },
}


_STAGE_COMMENT_SCHEMA = {
    "name": "stage_comment",
    "description": (
        "Append a comment to a Kanban card through the plugin host's "
        "kanban_comment dispatch. The plugin never writes the board directly; "
        "the board tool owns the write."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "task_id": {"type": "string", "description": "Kanban card id to comment on."},
            "body": {"type": "string", "description": "Comment body (markdown supported)."},
        },
        "required": ["task_id", "body"],
    },
}


def _handle_stage_comment(args: dict, **kwargs) -> str:
    task_id = str(args.get("task_id") or "").strip()
    body = str(args.get("body") or "").strip()
    if not task_id or not body:
        return json.dumps({"error": "task_id and body are required"})
    if _CTX is None:
        return json.dumps({"error": "plugin host unavailable"})
    try:
        result = _CTX.dispatch_tool("kanban_comment", {"task_id": task_id, "body": body})
    except Exception as exc:
        return json.dumps({"error": f"kanban_comment failed: {exc}"})
    try:
        return json.dumps({"task_id": task_id, "result": result}, ensure_ascii=False)
    except TypeError:
        return json.dumps({"task_id": task_id, "result": str(result)}, ensure_ascii=False)


def register(ctx) -> None:
    global _CTX
    _CTX = ctx
    ctx.register_cli_command(
        "stage",
        "Launch Hermes Stage (multi-profile Ink room over the canonical gateway)",
        _setup,
        _handler,
        description="Hermes Stage: multi-profile room over the canonical gateway.",
    )
    ctx.register_tool(
        name="read_room",
        toolset="hermes-stage",
        schema=_READ_ROOM_SCHEMA,
        handler=_handle_read_room,
        description=_READ_ROOM_SCHEMA["description"],
        emoji="📖",
    )
    ctx.register_tool(
        name="search_room",
        toolset="hermes-stage",
        schema=_SEARCH_ROOM_SCHEMA,
        handler=_handle_search_room,
        description=_SEARCH_ROOM_SCHEMA["description"],
        emoji="🔎",
    )
    ctx.register_tool(
        name="room_state",
        toolset="hermes-stage",
        schema=_ROOM_STATE_SCHEMA,
        handler=_handle_room_state,
        description=_ROOM_STATE_SCHEMA["description"],
        emoji="🗂",
    )
    ctx.register_tool(
        name="list_members",
        toolset="hermes-stage",
        schema=_LIST_MEMBERS_SCHEMA,
        handler=_handle_list_members,
        description=_LIST_MEMBERS_SCHEMA["description"],
        emoji="👥",
    )
    ctx.register_tool(
        name="stage_rooms",
        toolset="hermes-stage",
        schema=_STAGE_ROOMS_SCHEMA,
        handler=_handle_stage_rooms,
        description=_STAGE_ROOMS_SCHEMA["description"],
        emoji="🏠",
    )
    ctx.register_tool(
        name="board_state",
        toolset="hermes-stage",
        schema=_BOARD_STATE_SCHEMA,
        handler=_handle_board_state,
        description=_BOARD_STATE_SCHEMA["description"],
        emoji="🗂",
    )
    ctx.register_tool(
        name="stage_comment",
        toolset="hermes-stage",
        schema=_STAGE_COMMENT_SCHEMA,
        handler=_handle_stage_comment,
        description=_STAGE_COMMENT_SCHEMA["description"],
        emoji="💬",
    )
    try:
        ctx.register_skill(
            name="stage-protocol",
            path=PLUGIN_ROOT / "skills" / "stage-protocol" / "SKILL.md",
            description="Hermes Stage room protocol: send, silent, coordinate, cards.",
        )
    except Exception:
        pass
    ctx.register_command(
        "stage-fold",
        handler=_handle_stage_fold,
        description="Fold a Hermes Stage room summary request through ctx.llm.complete_structured.",
        args_hint="<request-path>",
    )
    ctx.register_hook("pre_tool_call", block_dispatched_default)
