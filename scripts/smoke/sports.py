"""sports.py - the smoke test's Picks-Sports launcher (run with Picks-Sports\.venv\Scripts\python.exe).

    env SPORTS_OFFSET=<port offset> SPORTS_ONLY=<sport,sport,...> sports.py

Starts only the named sports, each on its old port + offset, through the real Runner. NOT serve.py: no control app (so the live
control-token file is never written), no heartbeat watcher (so no restart push), no season sleep. The schedulers are off (the caller sets
<SPORT>_NO_SCHEDULER / HOOPS_NO_SCHEDULER). A sport keeps its data folder inside its own folder, so a sport reads its LIVE data read-only here; the caller
compares the folder listing before and after. Prints READY once every sport listens, then waits until it is killed.
"""
import os
import sys
import threading

os.environ.setdefault("HUB_PUSH", "off")
os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "Picks-Sports"))

from picks_sports.registry import SPORTS  # noqa: E402
from picks_sports.runner import Runner  # noqa: E402


def main() -> int:
    offset = int(os.environ["SPORTS_OFFSET"])
    keys = [k for k in os.environ["SPORTS_ONLY"].split(",") if k]
    bad = [k for k in keys if k not in SPORTS]
    if bad:
        print("unknown sport: " + ",".join(bad), flush=True)
        return 2
    runner = Runner({k: SPORTS[k] for k in keys}, port_offset=offset)
    for k in keys:
        runner.start(k)
    print("READY " + " ".join(f"{k}={runner.port(k)}" for k in keys), flush=True)
    try:
        threading.Event().wait()        # the caller kills this process when the checks are done
    finally:
        runner.stop_all()
    return 0


if __name__ == "__main__":
    sys.exit(main())
