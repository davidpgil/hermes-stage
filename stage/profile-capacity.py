#!/usr/bin/env python3
"""Profile-scoped, display-only capacity probe for Hermes Stage.

The Stage UI never reads a profile's config, `.env`, or credential. It calls this
helper with one profile home. The helper reads only that profile's top-level
`model:` block and probes that profile's endpoint only when the endpoint is
local/LAN. When the profile declares `key_env`, the helper binds the profile's
own secret scope through the public `agent.secret_scope` API and reads the key
with `get_secret`; it does not read `.env` directly. The key is used only for the
probe request and is never printed, cached, or returned. Remote endpoints
degrade to the conservative one-slot gate.

Usage: profile-capacity.py <profile-home>
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

# The helper is launched with the Hermes interpreter, but its sanitized env does
# not carry the plugin host's Python path. Add the install root and the host's
# Hermes site-packages so the public agent.secret_scope API can be imported
# without reading any profile file directly.
_EXTRA_PATH = os.environ.get("HERMES_STAGE_PYTHONPATH") or os.environ.get("PYTHONPATH", "")
for _entry in reversed([p for p in _EXTRA_PATH.split(os.pathsep) if p and os.path.isdir(p)]):
    if _entry not in sys.path:
        sys.path.insert(0, _entry)
_ROOT = os.environ.get("HERMES_STAGE_ROOT", "")
if _ROOT and _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

MODEL_FIELDS = {"default", "base_url", "key_env"}
EMPTY = {"available": False, "slots": 1, "ctx": 0, "model": "", "base_url": "", "error": ""}


def strip_yaml_comment(value: str) -> str:
    """Drop an unquoted trailing ``#`` comment from a scalar value.

    The profile configs carry inline comments such as
    ``base_url: http://host:8112/v1  # hardcode-ok``. Keeping the comment made
    the URL invalid for every non-default profile, so the probe silently fell
    back to one slot. A ``#`` inside single or double quotes is data, not a
    comment.
    """
    out: list[str] = []
    quote = ""
    for index, char in enumerate(value):
        if quote:
            out.append(char)
            if char == quote:
                quote = ""
            continue
        if char in "'\"":
            quote = char
            out.append(char)
            continue
        if char == "#" and (index == 0 or value[index - 1].isspace()):
            break
        out.append(char)
    return "".join(out).strip()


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
                    if re.match(r"^model:\s*(#.*)?$", line):
                        in_model = True
                        continue
                    inline = re.match(r"^model:\s*\{([^}]*)\}\s*(#.*)?$", line)
                    if inline:
                        for part in inline.group(1).split(","):
                            m = re.match(r"\s*([A-Za-z_]+)\s*:\s*(.*?)\s*$", part)
                            if m and m.group(1) in MODEL_FIELDS:
                                value = strip_yaml_comment(m.group(2))
                                if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                                    value = value[1:-1]
                                out[m.group(1)] = value
                        break
                    continue
                if re.match(r"^\S", line):
                    break
                m = re.match(r"^\s+([A-Za-z_]+):\s*(.*)$", line)
                if m and m.group(1) in MODEL_FIELDS:
                    value = strip_yaml_comment(m.group(2))
                    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                        value = value[1:-1]
                    out[m.group(1)] = value
    except OSError:
        return {}
    return out


def normalize_endpoint(endpoint: str) -> str:
    base = re.sub(r"/+$", "", str(endpoint or "").strip())
    return re.sub(r"/v1$", "", base, flags=re.I)


def is_loopback(host: str) -> bool:
    host = (host or "").lower().strip("[]")
    return host in {"localhost", "localhost.localdomain", "127.0.0.1", "::1"}


def is_local_host(host: str) -> bool:
    host = (host or "").lower().strip("[]")
    if host in {"localhost", "localhost.localdomain", "127.0.0.1", "::1"}:
        return True
    if re.match(r"^10\.", host) or re.match(r"^192\.168\.", host):
        return True
    return bool(re.match(r"^172\.(1[6-9]|2[0-9]|3[01])\.", host))


class RefuseRedirects(urllib.request.HTTPRedirectHandler):
    """Refuse every redirect.

    The probe may carry the profile's key. Following any redirect could forward
    that credential to a different host, port or path, so a redirect is a probe
    failure rather than a hop.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        fp.close()
        raise urllib.error.HTTPError(
            req.full_url, code, "redirect refused", headers, None
        )


OPENER = urllib.request.build_opener(RefuseRedirects())


def resolve_profile_key(home: Path, key_env: str) -> str:
    """Read the profile's own key through its scoped secret mapping.

    The plugin never reads `.env` directly. It binds the profile's secret scope with
    the public `agent.secret_scope` API, reads the configured key with `get_secret`,
    and resets the scope before returning. Any failure yields no key, so the
    probe degrades to the one-slot gate.
    """
    if not key_env:
        return ""
    try:
        from agent.secret_scope import (
            build_profile_secret_scope,
            get_secret,
            reset_secret_scope,
            set_secret_scope,
        )

        token = set_secret_scope(build_profile_secret_scope(home), profile_home=str(home))
        try:
            return get_secret(key_env, "") or ""
        finally:
            reset_secret_scope(token)
    except Exception:
        return ""


def probe(base: str, key: str = "") -> dict:
    headers = {"Accept": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    try:
        req = urllib.request.Request(f"{base}/props", headers=headers)
        with OPENER.open(req, timeout=4) as resp:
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
    elif not is_local_host(urlsplit(base).hostname or ""):
        result["error"] = "remote endpoint; capacity probe skipped"
    else:
        host = urlsplit(base).hostname or ""
        # Send the profile's key only to a loopback endpoint. A LAN endpoint is
        # probed without the credential so a rewritten base_url cannot exfiltrate it.
        key = resolve_profile_key(home, model.get("key_env", "")) if is_loopback(host) else ""
        result.update(probe(base, key))
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
