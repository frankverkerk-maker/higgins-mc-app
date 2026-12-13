#!/usr/bin/env python3
"""Effect-free inspection of the declared existing runner; never install or skip."""
import importlib.metadata
import json
from pathlib import Path
import platform
import re
import subprocess
import sys


def check_prerequisites():
    expected = json.loads(Path(__file__).with_name("browser-runner-versions.json").read_text())
    errors = []
    actual = {"python": platform.python_version()}
    try:
        actual["playwright"] = importlib.metadata.version("playwright")
    except importlib.metadata.PackageNotFoundError:
        actual["playwright"] = "missing"
    # Only --version, not launch; no Playwright/browser download or provider request.
    executable = Path(expected["chromium_executable"])
    if not executable.is_file():
        actual["chromium"] = "missing"
    else:
        try:
            output = subprocess.run([str(executable), "--version"], check=True,
                                    text=True, capture_output=True, timeout=5).stdout
            match = re.search(r"Chromium\s+(\d+\.\d+\.\d+\.\d+)", output)
            actual["chromium"] = match.group(1) if match else "unrecognized"
        except (OSError, subprocess.SubprocessError):
            actual["chromium"] = "unavailable"
    for name in ("python", "playwright", "chromium"):
        if actual[name] != expected[name]:
            errors.append(f"{name}: required {expected[name]}, installed {actual[name]}")
    if errors:
        print("BROWSER_RUNNER_PREREQUISITES_FAILED: " + "; ".join(errors), file=sys.stderr)
        return 1
    print(json.dumps({"status": "PASS", "versions": actual,
                      "chromium_executable": str(executable), "browser_launches": 0,
                      "downloads": 0, "external_requests": 0}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(check_prerequisites())
