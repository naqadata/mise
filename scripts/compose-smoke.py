from __future__ import annotations

import json
import re
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSET = re.compile(r"(?:src|href)=\"(/assets/[^\"]+)\"")


def read_env() -> dict[str, str]:
    values = {}
    for line in (ROOT / ".env").read_text().splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            key, value = stripped.split("=", 1)
            values[key.strip()] = value.strip().strip("\"'")
    return values


def main() -> int:
    config = read_env()
    address = config.get("MISE_BIND_ADDRESS", "127.0.0.1")
    host = f"[{address}]" if ":" in address and not address.startswith("[") else address
    port = config.get("MISE_HTTP_PORT", "8000")
    base_url = f"http://{host}:{port}"
    deadline = time.monotonic() + 30
    while True:
        try:
            with urllib.request.urlopen(base_url + "/api/health", timeout=2) as response:
                health = json.load(response)
            with urllib.request.urlopen(base_url + "/", timeout=2) as response:
                page = response.read().decode()
            assets = ASSET.findall(page)
            if health != {"status": "ok", "service": "mise-api"} or 'id="root"' not in page or not assets:
                raise SystemExit("Compose smoke response did not match the health/UI contract")
            for path in assets:
                with urllib.request.urlopen(base_url + path, timeout=2) as response:
                    if response.status != 200 or not response.read():
                        raise SystemExit(f"compiled UI asset did not load: {path}")
            print(f"Compose API and {len(assets)} compiled UI assets responded at {base_url}")
            return 0
        except (OSError, urllib.error.URLError):
            if time.monotonic() >= deadline:
                result = subprocess.run(
                    ["docker", "compose", "-f", "compose.yaml", "-f", "compose.dev.yaml", "logs", "--tail", "80", "api"],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                details = result.stdout.strip() or result.stderr.strip() or "API container logs unavailable"
                raise SystemExit(f"Compose smoke timed out waiting for health and UI. API logs:\n{details}")
            time.sleep(0.25)


if __name__ == "__main__":
    raise SystemExit(main())
