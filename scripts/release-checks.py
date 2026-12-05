#!/usr/bin/env python3
"""Run the release checks and record which clean Git revision they validated."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import time

CHECKS = (
    ("typecheck", ("bun", "run", "typecheck")),
    ("codex-contract", ("bun", "run", "test:codex-contract")),
    ("tests", ("bun", "run", "test")),
    ("build", ("bun", "run", "build")),
)


def git(root, *args):
    return subprocess.check_output(("git", *args), cwd=root, text=True).strip()


def clean(root):
    return not git(root, "status", "--porcelain", "--untracked-files=normal")


def now():
    return datetime.now(timezone.utc).isoformat()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="directory outside the worktree")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    output = args.output.resolve()
    if output.is_relative_to(root) or not clean(root):
        parser.error("Use a clean checkout and an output directory outside the worktree.")
    output.mkdir(parents=True, exist_ok=False)
    revision = git(root, "rev-parse", "HEAD")
    receipt = {"schema": 1, "revision": revision, "startedAt": now(), "checks": []}

    for name, command in CHECKS:
        started = time.monotonic()
        logs = f"{name}.log"
        print(f"Running {name} on {revision[:12]}", flush=True)
        with (output / logs).open("wb") as file:
            try:
                with subprocess.Popen(command, cwd=root / "web", stdout=subprocess.PIPE,
                                      stderr=subprocess.STDOUT) as process:
                    for line in process.stdout:
                        file.write(line)
                        sys.stdout.buffer.write(line)
                    code = process.wait()
            except OSError as error:
                message = f"{name}: {error}\n"
                file.write(message.encode())
                print(message, file=sys.stderr, end="")
                code = 127
        receipt["checks"].append({
            "name": name, "command": command, "exitCode": code,
            "seconds": round(time.monotonic() - started, 2), "log": logs,
        })
        if code:
            break

    receipt["finishedAt"] = now()
    receipt["unchanged"] = git(root, "rev-parse", "HEAD") == revision and clean(root)
    receipt["passed"] = (receipt["unchanged"] and len(receipt["checks"]) == len(CHECKS)
                         and all(check["exitCode"] == 0 for check in receipt["checks"]))
    (output / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    return 0 if receipt["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
