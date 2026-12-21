""""Update ready", the one tiny file every Still app leaves for Still Manager
(plans/APP-STRUCTURE.md, Built in, the same way in every app):

    $XDG_STATE_HOME/still/updates/<app id>.json   (~/.local/state when unset)
    { "id": "still-notes", "version": "0.2.0", "ready": "0.3.0" or null, "checkedAt": ISO time or null }

version is the build running now, ready the newer one the app's updater has
found (or downloaded), null when there is none. Written whole (a temp file
beside it, then rename), by the app's updater after every check and by the
app at start. The twin of state.mjs.
"""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re

APP_ID = re.compile(r'still(-[a-z0-9]+)*')
VERSION = re.compile(r'\d+\.\d+\.\d+(\+\d+)?')
_KEEP = object()


def updates_dir(env=None):
    env = os.environ if env is None else env
    base = env.get('XDG_STATE_HOME') or ''
    if not os.path.isabs(base):
        base = os.path.join(env.get('HOME') or str(Path.home()), '.local', 'state')
    return Path(base) / 'still' / 'updates'


def update_file(app_id, env=None):
    return updates_dir(env) / f'{app_id}.json'


def compare_versions(a, b):
    """-1, 0 or 1; the build after + counts last."""
    def parts(v):
        return [int(x) if x.isdigit() else 0 for x in re.split(r'[.+]', str(v or ''))]
    x, y = parts(a), parts(b)
    n = max(len(x), len(y))
    x, y = x + [0] * (n - len(x)), y + [0] * (n - len(y))
    return (x > y) - (x < y)


def _version(v):
    return isinstance(v, str) and VERSION.fullmatch(v) is not None


def parse(text, app_id):
    try:
        v = json.loads(text) if isinstance(text, (str, bytes)) else text
    except ValueError:
        return None
    if not isinstance(v, dict) or v.get('id') != app_id or not APP_ID.fullmatch(app_id) or not _version(v.get('version')):
        return None
    ready = v.get('ready') if _version(v.get('ready')) and compare_versions(v['ready'], v['version']) > 0 else None
    checked = v.get('checkedAt')
    if isinstance(checked, str):
        try:
            datetime.fromisoformat(checked.replace('Z', '+00:00'))
        except ValueError:
            checked = None
    else:
        checked = None
    return {'id': app_id, 'version': v['version'], 'ready': ready, 'checkedAt': checked}


def read(app_id, env=None):
    try:
        return parse(update_file(app_id, env).read_text(encoding='utf-8'), app_id)
    except OSError:
        return None


def write(app_id, version, ready=None, checked_at=None, env=None):
    """Writes the file whole; ValueError on a bad id or version."""
    if not isinstance(app_id, str) or not APP_ID.fullmatch(app_id):
        raise ValueError('bad app id')
    if not _version(version):
        raise ValueError('bad version')
    state = {'id': app_id, 'version': version,
             'ready': ready if _version(ready) and compare_versions(ready, version) > 0 else None,
             'checkedAt': checked_at or None}
    target = update_file(app_id, env)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(f'.{target.name}.{os.getpid()}.{os.urandom(4).hex()}.tmp')
    try:
        with open(temp, 'w', encoding='utf-8') as f:
            f.write(json.dumps(state, indent=1) + '\n')
        os.chmod(temp, 0o644)
        os.replace(temp, target)
    finally:
        if temp.exists():
            temp.unlink()
    return state


def note_running(app_id, version, env=None):
    """At start: the version running now; a ready update found earlier stays while it is still newer."""
    was = read(app_id, env) or {}
    return write(app_id, version, was.get('ready'), was.get('checkedAt'), env)


def note_check(app_id, version, ready=_KEEP, env=None, now=None):
    """After a check: ready is the newer version found, None when up to date.
    Left out (the source did not answer), the last answer stays."""
    if ready is _KEEP:
        return note_running(app_id, version, env)
    when = (now or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    return write(app_id, version, ready, when, env)
