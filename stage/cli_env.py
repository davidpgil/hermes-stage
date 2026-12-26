"""Shared CLI environment for the Stage helper scripts."""
from __future__ import annotations

import os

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
