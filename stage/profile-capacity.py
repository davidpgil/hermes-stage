#!/usr/bin/env python3
"""Profile-scoped capacity probe for Hermes Stage.

The Stage UI never reads a profile's config, `.env`, or credential. It calls this
helper with one profile home. The helper resolves that profile's own endpoint and
key inside its own process, probes only that profile's endpoint, and prints only
JSON numbers plus display metadata. The key is never printed, cached, or returned.

Usage: profile-capacity.py <profile-home>
"""
from __future__ import annotations

import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

MODEL_FIELDS = {"default", "provider", "base_url", "context_length", "api_mode", "key_env"}
EMPTY = {"available": False, "slots": 1, "ctx": 0, "model": "", "base_url": "", "error": ""}


def read_model_block(path: Path) -> dict[str, str]:
    """Read only the top-level `model:` block, stopping at the next top-level key.

    A whole-file read would put provider `api_key` values in this process's memory;
    this bounded reader only touches the model section.
    """
    out: dict[str, str] = {}
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            in_model = False
            for line in fh:
                if not in_model:
                    if re.match(r"^model:\s*$", line):
                        in_model = True
                    continue
                if re.match(r"^\S", line):
                    break
                m = re.match(r"^\s+([A-Za-z_]+):\s*(.*)$", line)
                if m and m.group(1) in MODEL_FIELDS:
                    out[m.group(1)] = m.group(2).strip().strip("'\"")
    except OSError:
        return {}
    return out


def read_dotenv(path: Path, name: str) -> str:
    """Read one key from the profile's own .env, streaming only until it matches."""
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                key, sep, value = line.partition("=")
                if not sep or key.strip() != name:
                    continue
                value = value.strip()
                if value[:1] in ("'", '"') and value[-1:] == value[:1]:
                    value = value[1:-1]
                else:
                    value = re.split(r"\s+#", value, maxsplit=1)[0].strip()
                return value
    except OSError:
        return ""
    return ""


def normalize_endpoint(endpoint: str) -> str:
    base = endpoint.strip().rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3].rstrip("/")
    return base


def is_local_host(host: str) -> bool:
    host = (host or "").lower().strip("[]")
    if host in {"localhost", "localhost.localdomain", "127.0.0.1", "::1"}:
        return True
    if re.match(r"^10\.", host) or re.match(r"^192\.168\.", host):
        return True
    return bool(re.match(r"^172\.(1[6-9]|2[0-9]|3[01])\.", host))


def probe(base: str, key: str) -> dict:
    headers = {"Accept": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    local = is_local_host(urlsplit(base).hostname or "")
    if not key and not local:
        return {"available": False, "error": "remote endpoint requires a profile credential"}
    try:
        req = urllib.request.Request(f"{base}/props", headers=headers)
        with urllib.request.urlopen(req, timeout=4) as resp:
            data = json.load(resp)
        slots = int(data.get("total_slots") or 1)
        ctx = 0
        settings = data.get("default_generation_settings") or {}
        if isinstance(settings, dict):
            ctx = int(settings.get("n_ctx") or 0)
        if not ctx:
            ctx = int(data.get("n_ctx") or data.get("context_length") or 0)
        return {"available": True, "slots": max(1, slots), "ctx": max(0, ctx)}
    except urllib.error.HTTPError as exc:
        return {"available": False, "error": f"HTTP {exc.code}"}
    except Exception:
        return {"available": False, "error": "probe failed"}


def main() -> int:
    if len(sys.argv) != 2:
        print(json.dumps(EMPTY))
        return 2
    home = Path(sys.argv[1]).expanduser().resolve()
    model = read_model_block(home / "config.yaml")
    base = normalize_endpoint(model.get("base_url", ""))
    result = dict(EMPTY)
    result["model"] = model.get("default", "")
    result["base_url"] = base
    if not base:
        result["error"] = "no model endpoint"
        print(json.dumps(result))
        return 0
    key = ""
    key_env = model.get("key_env", "")
    if key_env:
        key = read_dotenv(home / ".env", key_env)
    result.update(probe(base, key))
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
