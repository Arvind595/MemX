@echo off
REM MemProg bridge for Windows: installs the two Python packages once, then starts.
python -m pip install --quiet pyserial websockets
python "%~dp0memprog_bridge.py" --open %*
pause
