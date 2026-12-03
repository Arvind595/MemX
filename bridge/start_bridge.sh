#!/bin/sh
# MemProg bridge for Linux / macOS
cd "$(dirname "$0")"
python3 -m pip install --quiet --user pyserial websockets 2>/dev/null || true
exec python3 memprog_bridge.py --open "$@"
