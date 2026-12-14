"""Still Search on the phone: the computer's SearXNG, run inside the app.

LocalSearch.kt calls run() on a thread of its own when the app opens. It
serves on 127.0.0.1 only, on the same port as the computer's, so the shared
results page (firefox/extension/newtab.js) needs no changes. The settings are
the computer's own (still_search_settings.py is generated from them).
"""

import os
import re
import secrets
import tempfile
from pathlib import Path


def run(home: str, port: int, token: str) -> None:
    base = Path(home)
    tmp = base / "tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    # SearXNG keeps its caches in the temp folder; on Android that is the app's.
    os.environ["TMPDIR"] = str(tmp)
    tempfile.tempdir = str(tmp)

    settings = base / "settings.yml"
    secret = ""
    try:
        found = re.search(r'secret_key:\s*"([a-f0-9]{64})"', settings.read_text("utf-8"))
        secret = found.group(1) if found else ""
    except OSError:
        pass
    secret = secret or secrets.token_hex(32)

    from still_search_settings import TEMPLATE

    written = settings.with_suffix(".tmp")
    written.write_text(TEMPLATE.replace("${secret}", secret), "utf-8")
    os.replace(written, settings)

    os.environ.update({
        "SEARXNG_SETTINGS_PATH": str(settings),
        "SEARXNG_BIND_ADDRESS": "127.0.0.1",
        "SEARXNG_PORT": str(port),
        "SEARXNG_BASE_URL": f"http://127.0.0.1:{port}/",
        "SEARXNG_LIMITER": "false",
        "SEARXNG_IMAGE_PROXY": "true",
        "STILL_SEARXNG_PORT": str(port),
        "STILL_SEARXNG_HEALTH_TOKEN": token,
    })

    import searxng_launcher

    searxng_launcher.main()
