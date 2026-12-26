#!/usr/bin/env python3
"""Write a group thread row in the plugin store (plugin-data/hermes-stage/data.db).

Launched by the Node room driver with HERMES_STAGE_PY (the profile-capacity.py
pattern). The Python plugin host owns the tables; this helper writes the same
SQLite store with busy_timeout so the host and the driver see each change.

Usage: group-registry.py <home> <op> <json>
  op = upsert  {id, name, members, status, updated_at}
  op = archive {id, updated_at}
  op = touch   {id, updated_at}
Prints one JSON line: {"ok": true, ...} or {"ok": false, "error": "..."}.
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys

try:
    GROUP_CAP = max(2, min(4, int(os.environ.get("HERMES_STAGE_GROUP_CAP") or 4)))
except ValueError:
    GROUP_CAP = 4


def db_path(home: str) -> str:
    return os.path.join(home, "plugin-data", "hermes-stage", "data.db")


def ensure(conn: sqlite3.Connection) -> None:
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
        try:
            conn.execute("ALTER TABLE rooms ADD COLUMN status TEXT NOT NULL DEFAULT 'active'")
        except sqlite3.OperationalError as exc:
            if "duplicate column" not in str(exc).lower():
                raise
    if "updated_at" not in cols:
        try:
            conn.execute("ALTER TABLE rooms ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0")
        except sqlite3.OperationalError as exc:
            if "duplicate column" not in str(exc).lower():
                raise


def main() -> int:
    if len(sys.argv) < 4:
        print(json.dumps({"ok": False, "error": "usage: group-registry.py <home> <op> <json>"}))
        return 1
    home, op, raw = sys.argv[1], sys.argv[2], sys.argv[3]
    try:
        args = json.loads(raw)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"bad json: {exc}"}))
        return 1
    path = db_path(home)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path, timeout=5)
    try:
        conn.execute("PRAGMA busy_timeout = 5000")
        ensure(conn)
        now = int(args.get("updated_at") or 0)
        if op == "upsert":
            room_id = str(args.get("id") or "").strip()
            if not room_id:
                print(json.dumps({"ok": False, "error": "id required"}))
                return 1
            raw_members = args.get("members")
            if isinstance(raw_members, str):
                raw_members = [raw_members]
            elif not isinstance(raw_members, list):
                raw_members = []
            members = [str(m).strip() for m in raw_members if str(m).strip()]
            members = [m for m in dict.fromkeys(members) if not m.startswith(".") and ".deleted" not in m][:GROUP_CAP]
            name = str(args.get("name") or room_id).strip()
            status = str(args.get("status") or "active").strip()
            conn.execute(
                "INSERT INTO rooms (id, name, kind, coordinator, board, status, updated_at) "
                "VALUES (?, ?, 'group', 'default', '', ?, ?) "
                "ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind='group', "
                "status=excluded.status, updated_at=excluded.updated_at",
                (room_id, name, status, now),
            )
            conn.execute("DELETE FROM room_members WHERE room_id = ?", (room_id,))
            for member in members:
                conn.execute("INSERT OR IGNORE INTO room_members (room_id, profile) VALUES (?, ?)", (room_id, member))
            conn.commit()
            print(json.dumps({"ok": True, "id": room_id, "members": members, "status": status}))
        elif op == "archive":
            room_id = str(args.get("id") or "").strip()
            cur = conn.execute("UPDATE rooms SET status = 'archived', updated_at = ? WHERE id = ?", (now, room_id))
            conn.commit()
            if cur.rowcount == 0:
                print(json.dumps({"ok": False, "error": f"room not found: {room_id}"}))
                return 1
            print(json.dumps({"ok": True, "id": room_id, "status": "archived"}))
        elif op == "touch":
            room_id = str(args.get("id") or "").strip()
            cur = conn.execute("UPDATE rooms SET updated_at = ? WHERE id = ?", (now, room_id))
            conn.commit()
            if cur.rowcount == 0:
                print(json.dumps({"ok": False, "error": f"room not found: {room_id}"}))
                return 1
            print(json.dumps({"ok": True, "id": room_id}))
        else:
            print(json.dumps({"ok": False, "error": f"unknown op: {op}"}))
            return 1
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 1
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
