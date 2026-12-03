#!/usr/bin/env python3
"""
MemProg bridge - lets any browser (Firefox, Safari, mobile on the LAN ...) use the
programmer: serves the webapp over HTTP and relays a WebSocket to a serial port.

    pip install pyserial websockets
    python3 memprog_bridge.py                 # http://localhost:8080 , ws://localhost:8765
    python3 memprog_bridge.py --open          # also opens the browser
    python3 memprog_bridge.py --lan           # listen on all interfaces (use from a phone/tablet)
    python3 memprog_bridge.py --sim ../firmware/sim/memprog_sim   # adds a "SIM" port: the real
                                              # firmware core running on this PC, no hardware

In the webapp choose connection "Python bridge", pick the port, Connect.

WebSocket protocol: text frames are JSON control messages
    -> {"op":"list"}                     <- {"ev":"ports","ports":[{"device","description"}]}
    -> {"op":"open","port":..,"baud":..} <- {"ev":"opened"} | {"ev":"error","msg":..}
    -> {"op":"close"}                    <- {"ev":"closed"}
binary frames are raw bytes to/from the serial port.
"""
import argparse, asyncio, functools, http.server, json, os, subprocess, sys, threading, webbrowser

try:
    import serial
    from serial.tools import list_ports
except ImportError:
    sys.exit("pyserial missing:  pip install pyserial websockets")
try:
    import websockets
except ImportError:
    sys.exit("websockets missing:  pip install pyserial websockets")

HERE = os.path.dirname(os.path.abspath(__file__))
WEBAPP = os.path.normpath(os.path.join(HERE, "..", "webapp"))


class Link:
    """A serial port or the simulator process, with a reader thread."""

    def __init__(self, port, baud, sim_path, on_data, on_lost):
        self.on_data, self.on_lost, self.alive = on_data, on_lost, True
        if port == "SIM":
            if not sim_path:
                raise RuntimeError("bridge was started without --sim")
            self.proc = subprocess.Popen([sim_path], stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
            self.ser = None
        else:
            self.proc = None
            self.ser = serial.Serial(port, baud, timeout=0.02, write_timeout=5)
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        try:
            while self.alive:
                if self.ser:
                    d = self.ser.read(self.ser.in_waiting or 1)
                else:
                    d = os.read(self.proc.stdout.fileno(), 65536)
                    if not d:
                        raise EOFError("simulator exited")
                if d:
                    self.on_data(d)
        except Exception as e:  # unplugged, permission lost ...
            if self.alive:
                self.on_lost(str(e))

    def write(self, b):
        if self.ser:
            self.ser.write(b)
        else:
            self.proc.stdin.write(b)
            self.proc.stdin.flush()

    def close(self):
        self.alive = False
        try:
            if self.ser:
                self.ser.close()
            else:
                self.proc.stdin.close()
                self.proc.terminate()
        except Exception:
            pass


def ports(sim):
    out = [{"device": p.device, "description": p.description or "", "vid": p.vid, "pid": p.pid} for p in list_ports.comports()]
    # likely programmers first: STM32 VCP, CH340, FTDI, Arduino
    pri = {0x0483: 0, 0x1A86: 1, 0x2341: 1, 0x0403: 2, 0x10C4: 2}
    out.sort(key=lambda p: (pri.get(p["vid"], 9), p["device"]))
    if sim:
        out.insert(0, {"device": "SIM", "description": "firmware core simulator (no hardware)"})
    return out


async def handler(ws, *_, sim=None, verbose=False):
    loop = asyncio.get_running_loop()
    link = None
    peer = getattr(ws, "remote_address", "?")
    print(f"[bridge] client {peer} connected")

    def from_dev(d):
        asyncio.run_coroutine_threadsafe(ws.send(d), loop)

    def lost(msg):
        asyncio.run_coroutine_threadsafe(ws.send(json.dumps({"ev": "error", "msg": "port lost: " + msg})), loop)

    try:
        async for msg in ws:
            if isinstance(msg, (bytes, bytearray)):
                if link:
                    await loop.run_in_executor(None, link.write, bytes(msg))
                continue
            m = json.loads(msg)
            op = m.get("op")
            try:
                if op == "list":
                    await ws.send(json.dumps({"ev": "ports", "ports": ports(sim)}))
                elif op == "open":
                    if link:
                        link.close()
                    link = Link(m["port"], int(m.get("baud", 1000000)), sim, from_dev, lost)
                    print(f"[bridge] opened {m['port']} @ {m.get('baud')}")
                    await ws.send(json.dumps({"ev": "opened", "port": m["port"]}))
                elif op == "close":
                    if link:
                        link.close()
                        link = None
                    await ws.send(json.dumps({"ev": "closed"}))
            except Exception as e:
                await ws.send(json.dumps({"ev": "error", "msg": str(e)}))
    except websockets.ConnectionClosed:
        pass
    finally:
        if link:
            link.close()
        print(f"[bridge] client {peer} gone")


def serve_http(host, port):
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=WEBAPP)
    h.log_message = lambda *a: None
    httpd = http.server.ThreadingHTTPServer((host, port), h)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()


async def main_async(a):
    host = "0.0.0.0" if a.lan else "127.0.0.1"
    serve_http(host, a.http_port)
    h = functools.partial(handler, sim=a.sim, verbose=a.verbose)

    async def h1(ws, *rest):          # works with old (ws, path) and new (ws) websockets APIs
        return await h(ws)

    async with websockets.serve(h1, host, a.port, max_size=2 ** 22):
        url = f"http://localhost:{a.http_port}/index.html"
        print(f"MemProg bridge\n  webapp   : {url}\n  websocket: ws://{'<this-pc-ip>' if a.lan else 'localhost'}:{a.port}")
        print("  serial   : " + (", ".join(p["device"] for p in ports(a.sim)) or "no ports found"))
        if a.open:
            webbrowser.open(url)
        await asyncio.Future()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8765, help="WebSocket port (default 8765)")
    ap.add_argument("--http-port", type=int, default=8080, help="HTTP port for the webapp (default 8080)")
    ap.add_argument("--lan", action="store_true", help="listen on all network interfaces")
    ap.add_argument("--open", action="store_true", help="open the webapp in the default browser")
    ap.add_argument("--sim", help="path to firmware/sim/memprog_sim to offer a SIM port")
    ap.add_argument("--list", action="store_true", help="list serial ports and exit")
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args()
    if a.list:
        for p in ports(a.sim):
            print(f"{p['device']:20s} {p['description']}")
        return
    try:
        asyncio.run(main_async(a))
    except KeyboardInterrupt:
        print("bye")


if __name__ == "__main__":
    main()
