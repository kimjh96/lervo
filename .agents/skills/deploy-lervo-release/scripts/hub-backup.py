"""Online SQLite backup of the Hub database, then an integrity check, then retention.

Usage: python3 -I hub-backup.py <label>   (writes ~/.local/state/lervo/hub-backup-before-<label>/hub.sqlite)

After a backup that passes its integrity check, the backups this script made
(`hub-backup-before-*`) keep only the newest KEEP by modification time, and any whose name
contains "retire" stays. Backups made another way, such as `hub-backup-after-stop-*`, are never
touched. A failed check removes nothing. Once the new backup is good, retention only warns
about what it cannot list or remove, and the run still succeeds.
"""
import os
import shutil
import sqlite3
import sys

KEEP = 3
PREFIX = "hub-backup-before-"


def retained(state_dir, current):
    """The script's own backups to remove: all but the newest KEEP and any retire backup."""
    own = []
    for name in os.listdir(state_dir):
        path = os.path.join(state_dir, name)
        if not name.startswith(PREFIX) or os.path.islink(path) or not os.path.isdir(path):
            continue
        try:
            own.append((os.path.getmtime(path), name))
        except OSError:
            # Gone or unreadable since the listing, such as removed by another run: skip it.
            continue
    own.sort(reverse=True)
    newest = {name for _, name in own[:KEEP]} | {current}
    return [name for _, name in own if name not in newest and "retire" not in name]


label = sys.argv[1]
if not label or "/" in label or label.startswith("."):
    sys.exit("invalid label")
home = os.path.expanduser("~")
state_dir = f"{home}/.local/state/lervo"
source_path = f"{state_dir}/hub/hub.sqlite"
target_name = f"{PREFIX}{label}"
target_dir = f"{state_dir}/{target_name}"
os.makedirs(target_dir, mode=0o700, exist_ok=True)
target_path = f"{target_dir}/hub.sqlite"
source = sqlite3.connect(f"file:{source_path}?mode=ro", uri=True)
target = sqlite3.connect(target_path)
source.backup(target)
target.close()
source.close()
os.chmod(target_path, 0o600)
check = sqlite3.connect(target_path).execute("pragma integrity_check").fetchone()[0]
print("backup", target_path, os.path.getsize(target_path), check)
if check != "ok":
    sys.exit(1)
# The new backup is good, so retention never fails the run: what it cannot do is warned about,
# the deploy goes on, and the next run tries again.
try:
    old = retained(state_dir, target_name)
except OSError as error:
    old = []
    print("retention skipped: could not list", state_dir, f"({error.strerror})", file=sys.stderr)
for name in old:
    try:
        shutil.rmtree(os.path.join(state_dir, name))
        print("removed", name)
    except OSError as error:
        # rmtree does not put back what it already removed, so the backup may be incomplete.
        print(
            "partly removed", name, f"({error.strerror}); the next run removes the rest",
            file=sys.stderr,
        )
