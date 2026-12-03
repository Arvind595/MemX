@echo off
REM MemX bridge for Windows: installs the two Python packages once, then starts.
python -m pip install --quiet pyserial websockets
python "%~dp0memx_bridge.py" --open %*
pause
