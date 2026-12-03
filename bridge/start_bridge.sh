#!/bin/sh
# MemX bridge for Linux / macOS
cd "$(dirname "$0")"
python3 -m pip install --quiet --user pyserial websockets 2>/dev/null || true
exec python3 memx_bridge.py --open "$@"
