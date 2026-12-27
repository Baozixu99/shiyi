# -*- coding: utf-8 -*-
"""本地启动器：沿用 python tools/proxy.py [port]，复用同一 Node 服务和接口。"""
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent


def main():
    env = os.environ.copy()
    env["PORT"] = str(int(sys.argv[1])) if len(sys.argv) > 1 else "8743"
    env["SHIYI_HOST"] = "127.0.0.1"
    env["SHIYI_STATIC_DIR"] = str(ROOT / "app")
    config = ROOT / "secrets.local.json"
    if config.exists():
        secrets = json.loads(config.read_text(encoding="utf-8-sig"))
        for field, key in (("apiKey", "SHIYI_API_KEY"), ("model", "SHIYI_MODEL"), ("baseUrl", "SHIYI_BASE_URL")):
            if secrets.get(field):
                env.setdefault(key, secrets[field])
    return subprocess.call(["node", str(ROOT / "server" / "server.js")], cwd=ROOT, env=env)


if __name__ == "__main__":
    sys.exit(main())
