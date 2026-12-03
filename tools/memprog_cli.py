#!/usr/bin/env python3
"""
MemProg command line client - scripted read / write / erase / verify.

Uses the same chip database as the webapp (webapp/chipdb.js) and the same
protocol (docs/PROTOCOL.md).  Needs:  pip install pyserial

Examples
  python3 memprog_cli.py ports
  python3 memprog_cli.py -p COM5 info
  python3 memprog_cli.py -p /dev/ttyACM0 -c W25Q64 detect
  python3 memprog_cli.py -p /dev/ttyACM0 -c W25Q64 read dump.bin
  python3 memprog_cli.py -p /dev/ttyUSB0 -b 1000000 -c "AT28C256" write rom.bin --verify
  python3 memprog_cli.py -p COM5 -c 24C256 erase
  python3 memprog_cli.py --sim ../firmware/sim/memprog_sim -c SST39SF040 id
"""
import argparse, json, os, struct, subprocess, sys, threading, time, zlib, queue

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DB = os.path.join(HERE, "..", "webapp", "chipdb.js")

CMD = dict(INFO=1, CONFIG=2, READ=3, WRITE=4, ERASE_CHIP=5, ERASE_SECT=6, READ_ID=7, SPI_RAW=8, SDP=9,
           CRC32=0x0A, BLANK=0x0B, I2C_SCAN=0x0C, BUS_PROBE=0x0D, VPP_TEST=0x0E, IDLE=0x0F)
ST_OK, ST_BUSY = 0x00, 0x01
ST_NAMES = {0x10: "CRC error", 0x11: "unknown command", 0x12: "bad parameter", 0x13: "no chip configured",
            0x14: "timeout (chip never ready)", 0x15: "verify failed", 0x16: "I2C NACK (no device?)",
            0x17: "not supported", 0x18: "bad length", 0x19: "address out of range", 0x1A: "chip is read-only"}
BOARDS = {1: "Arduino Uno/Nano + 74HC595", 2: "STM32F411 Black Pill", 3: "Custom port", 0x7E: "JS simulator",
          0x7F: "Host simulator"}


class MPError(Exception):
    def __init__(self, status, payload=b"", msg=None):
        self.status, self.payload = status, payload
        text = msg or ST_NAMES.get(status, f"status 0x{status:02X}")
        if status in (0x14, 0x16) and len(payload) >= 4:
            text += f" at 0x{struct.unpack('<I', payload[:4])[0]:X}"
        if status == 0x15 and len(payload) >= 6:
            a, e, g = struct.unpack("<IBB", payload[:6])
            text += f" at 0x{a:X} (wanted 0x{e:02X}, read 0x{g:02X})"
        super().__init__(text)


def crc16(data, crc=0xFFFF):
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


# --------------------------------------------------------------------------- transports
class SerialTransport:
    def __init__(self, port, baud):
        import serial  # pyserial
        self.s = serial.Serial(port, baud, timeout=0.05)
        try:  # Uno/Nano reset on open: wait for the bootloader
            self.s.dtr = True
        except Exception:
            pass

    def write(self, b):
        self.s.write(b)

    def read(self, timeout):
        self.s.timeout = timeout
        return self.s.read(max(1, self.s.in_waiting))

    def close(self):
        self.s.close()


class ProcTransport:
    """Talks to firmware/sim/memprog_sim over stdin/stdout."""

    def __init__(self, cmd, env=None):
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, bufsize=0)
        self.q = queue.Queue()
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        while True:
            d = self.p.stdout.read1(65536) if hasattr(self.p.stdout, "read1") else os.read(self.p.stdout.fileno(), 65536)
            if not d:
                break
            self.q.put(d)

    def write(self, b):
        self.p.stdin.write(b)
        self.p.stdin.flush()

    def read(self, timeout):
        try:
            return self.q.get(timeout=timeout)
        except queue.Empty:
            return b""

    def close(self):
        try:
            self.p.stdin.close()
            self.p.wait(2)
        except Exception:
            self.p.kill()


# --------------------------------------------------------------------------- protocol client
class Client:
    def __init__(self, transport, log=None):
        self.t, self.seq, self.rx, self.log = transport, 0, bytearray(), log
        self.info = None
        self.chip = None
        self.last_busy = None

    def _frame(self, timeout):
        """returns (status, seq, payload) or None on timeout"""
        end = time.time() + timeout
        while True:
            # parse what we have
            while True:
                i = self.rx.find(0x5A)
                if i < 0:
                    self.rx.clear()
                    break
                if i:
                    del self.rx[:i]
                if len(self.rx) < 7:
                    break
                n = self.rx[3] | (self.rx[4] << 8)
                if n > 70000:
                    del self.rx[0]
                    continue
                if len(self.rx) < 7 + n:
                    break
                fr = bytes(self.rx[:7 + n])
                if crc16(fr[1:5 + n]) != (fr[5 + n] | (fr[6 + n] << 8)):
                    del self.rx[0]  # resync
                    continue
                del self.rx[:7 + n]
                return fr[1], fr[2], fr[5:5 + n]
            left = end - time.time()
            if left <= 0:
                return None
            self.rx += self.t.read(min(left, 0.1))

    def request(self, cmd, payload=b"", timeout=2.0, progress=None):
        self.seq = (self.seq + 1) & 0xFF
        body = bytes([cmd, self.seq]) + struct.pack("<H", len(payload)) + payload
        self.t.write(b"\xA5" + body + struct.pack("<H", crc16(body)))
        while True:
            fr = self._frame(timeout)
            if fr is None:
                raise MPError(-1, msg=f"no reply to command 0x{cmd:02X} (wrong port/baud, or board not running MemProg?)")
            st, seq, pl = fr
            if seq != self.seq:
                continue
            if st == ST_BUSY:
                self.last_busy = time.time()
                if progress:
                    progress(None)
                continue  # keepalive: wait again with a fresh timeout
            if st != ST_OK:
                raise MPError(st, pl)
            return pl

    # -- high level -----------------------------------------------------------
    def connect(self, tries=12):
        for i in range(tries):
            try:
                pl = self.request(CMD["INFO"], timeout=0.4)
                break
            except MPError:
                if i == tries - 1:
                    raise
        if pl[:4] != b"MPRG":
            raise MPError(-1, msg="not a MemProg device")
        self.info = dict(proto=pl[4], fw=f"{pl[5]}.{pl[6]}", board=pl[7], board_name=BOARDS.get(pl[7], "?"),
                         max_data=struct.unpack("<H", pl[8:10])[0], caps=struct.unpack("<H", pl[10:12])[0],
                         addr_lines=pl[12], logic_mv=struct.unpack("<H", pl[13:15])[0], name=pl[15:].decode(errors="replace"))
        return self.info

    def configure(self, chip, db):
        self.chip = chip
        self.request(CMD["CONFIG"], descriptor(chip, db))

    def chunk(self):
        return min(self.info["max_data"] if self.info else 256, 4096)

    def read(self, addr, length, cb=None):
        out = bytearray()
        step = self.chunk()
        if self.chip and self.chip["bus"] == "microwire":
            step -= step % 2
        while len(out) < length:
            n = min(step, length - len(out))
            out += self.request(CMD["READ"], struct.pack("<IH", addr + len(out), n), timeout=5)
            if cb:
                cb(len(out), length)
        return bytes(out)

    def write(self, addr, data, cb=None, skip_ff=False):
        step = self.chunk()
        page = max(1, self.chip.get("page", 1)) if self.chip else 1
        if self.chip and self.chip["bus"] == "microwire":
            step -= step % 2
        align = page if 1 < page <= step else 1
        step -= step % align                       # chunks never split a page
        off, total_us = 0, 0
        while off < len(data):
            n = min(step - ((addr + off) % align), len(data) - off)
            blk = data[off:off + n]
            if not (skip_ff and blk.count(0xFF) == len(blk)):
                pl = self.request(CMD["WRITE"], struct.pack("<I", addr + off) + blk, timeout=10)
                if len(pl) >= 4:
                    total_us += struct.unpack("<I", pl[:4])[0]
            off += n
            if cb:
                cb(off, len(data))
        return total_us

    def erase_chip(self, timeout=300):
        pl = self.request(CMD["ERASE_CHIP"], timeout=timeout)
        return struct.unpack("<I", pl[:4])[0] if len(pl) >= 4 else None

    def erase_sector(self, addr, size):
        pl = self.request(CMD["ERASE_SECT"], struct.pack("<II", addr, size), timeout=60)
        return struct.unpack("<I", pl[:4])[0] if len(pl) >= 4 else None

    def read_id(self):
        return self.request(CMD["READ_ID"])

    def crc32(self, addr, length):
        return struct.unpack("<I", self.request(CMD["CRC32"], struct.pack("<II", addr, length), timeout=10))[0]

    def blank(self, addr, length):
        pl = self.request(CMD["BLANK"], struct.pack("<II", addr, length), timeout=10)
        first, val = struct.unpack("<IB", pl[:5])
        return None if first == 0xFFFFFFFF else (first, val)

    def spi_raw(self, tx, rxn):
        return self.request(CMD["SPI_RAW"], struct.pack("<HH", len(tx), rxn) + bytes(tx))

    def i2c_scan(self):
        return list(self.request(CMD["I2C_SCAN"], timeout=5))

    def sdp(self, enable):
        self.request(CMD["SDP"], bytes([1 if enable else 0]))

    def probe(self, addr, data=0, ctl=0):
        return self.request(CMD["BUS_PROBE"], struct.pack("<IBB", addr, data, ctl))[0]

    def idle(self):
        self.request(CMD["IDLE"])


# --------------------------------------------------------------------------- chip db
def load_db(path=DEFAULT_DB):
    with open(path, encoding="utf-8") as f:
        txt = f.read()
    return json.loads(txt[txt.index("=") + 1:].strip().rstrip(";"))


def find_chip(db, name):
    q = name.lower().replace(" ", "")
    exact = [c for c in db["chips"] if q in [p.strip().lower().replace(" ", "") for p in c["name"].split("/")]]
    if exact:
        return exact[0]
    part = [c for c in db["chips"] if q in c["name"].lower().replace(" ", "")]
    if len(part) == 1:
        return part[0]
    if not part:
        raise SystemExit(f"chip '{name}' not found (try: memprog_cli.py list {name[:4]})")
    raise SystemExit("ambiguous chip name, matches: " + ", ".join(c["name"] for c in part[:12]))


def descriptor(c, db):
    flags = 0
    for f in c.get("flags", []):
        flags |= db["flagBits"].get(f, 0)
    t = c.get("t", {})
    tw = max(1000, int(t.get("w", [0, 10000])[1] * 2))
    ts = max(100, int(t.get("s", [0, 2000])[1] * 2)) if t.get("s", [0, 0])[1] else 2000
    tc = max(1000, int(t.get("c", [0, 60000])[1] * 2)) if t.get("c", [0, 0])[1] else 60000
    org = c.get("org", 8)
    d = struct.pack("<BHIHIBBBBIIIIIHHBH",
                    db["busCodes"][c["bus"]], flags, c["size"], max(1, c.get("page", 1)), c.get("sector", 0) or 0,
                    c.get("ab", 0), c.get("i2c", 0x50), c.get("shift", 0), org,
                    c.get("cmd1", 0x5555) or 0x5555, c.get("cmd2", 0x2AAA) or 0x2AAA,
                    tw, ts, tc, c.get("khz", 1000), c.get("pulse", 100), c.get("maxp", 25), c.get("acc", 250))
    assert len(d) == 44, len(d)
    return d


# --------------------------------------------------------------------------- CLI
def bar(done, total, t0=[time.time()]):
    if total:
        pct = done * 100 // total
        sys.stderr.write(f"\r  {pct:3d}%  {done}/{total} bytes   ")
        if done >= total:
            sys.stderr.write("\n")
        sys.stderr.flush()


def parse_num(s):
    s = s.strip().lower()
    mul = 1
    if s.endswith("k"):
        mul, s = 1024, s[:-1]
    elif s.endswith("m"):
        mul, s = 1024 * 1024, s[:-1]
    return int(s, 0) * mul


def main(argv=None):
    ap = argparse.ArgumentParser(description="MemProg CLI")
    ap.add_argument("-p", "--port", help="serial port (COM5, /dev/ttyACM0 ...)")
    ap.add_argument("-b", "--baud", type=int, default=1000000, help="UART baud for Arduino (USB CDC ignores it)")
    ap.add_argument("--sim", help="path to firmware/sim/memprog_sim instead of a serial port")
    ap.add_argument("-c", "--chip", help="chip name from the database")
    ap.add_argument("--db", default=DEFAULT_DB)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("ports")
    s = sub.add_parser("list"); s.add_argument("filter", nargs="?", default="")
    sub.add_parser("info")
    sub.add_parser("detect")
    sub.add_parser("id")
    sub.add_parser("scan")
    s = sub.add_parser("read"); s.add_argument("file"); s.add_argument("--start", default="0"); s.add_argument("--length")
    s = sub.add_parser("write"); s.add_argument("file"); s.add_argument("--start", default="0")
    s.add_argument("--erase", action="store_true", help="erase chip first (flash)"); s.add_argument("--verify", action="store_true")
    s = sub.add_parser("verify"); s.add_argument("file"); s.add_argument("--start", default="0")
    s = sub.add_parser("erase"); s.add_argument("--sector", help="address of one sector instead of whole chip")
    sub.add_parser("blank")
    sub.add_parser("crc")
    s = sub.add_parser("sdp"); s.add_argument("mode", choices=["on", "off"])
    s = sub.add_parser("raw", help="SPI raw: raw 9F --rx 3"); s.add_argument("hex"); s.add_argument("--rx", type=int, default=0)
    a = ap.parse_args(argv)

    db = load_db(a.db)
    if a.cmd == "ports":
        from serial.tools import list_ports
        for p in list_ports.comports():
            print(f"{p.device:20s} {p.description}")
        return
    if a.cmd == "list":
        for c in db["chips"]:
            if a.filter.lower() in (c["name"] + c["cat"] + c["mfr"]).lower():
                print(f"{c['name']:42s} {c['cat']:16s} {c['size']:>9d} B  {c.get('id', '')}")
        return

    if a.sim:
        tr = ProcTransport([a.sim])
    elif a.port:
        tr = SerialTransport(a.port, a.baud)
    else:
        raise SystemExit("need --port (or --sim)")
    cl = Client(tr)
    info = cl.connect()
    print(f"connected: {info['name']}  fw {info['fw']}  chunk {info['max_data']}  caps 0x{info['caps']:04X}", file=sys.stderr)
    if a.cmd == "info":
        print(json.dumps(info, indent=2))
        return
    if a.cmd == "scan":
        print("I2C devices:", " ".join(f"0x{x:02X}" for x in cl.i2c_scan()) or "none")
        return
    if not a.chip:
        raise SystemExit("this command needs --chip")
    chip = find_chip(db, a.chip)
    cl.configure(chip, db)
    print(f"chip: {chip['name']} ({chip['size']} bytes, {chip['cat']})", file=sys.stderr)
    t0 = time.time()
    if a.cmd in ("id", "detect"):
        ident = cl.read_id().hex().upper()
        hit = [c["name"] for c in db["chips"] if c.get("id") == ident]
        print(f"ID {ident}" + (f"  -> {', '.join(hit)}" if hit else "  (not in database)"))
    elif a.cmd == "read":
        start = parse_num(a.start)
        length = parse_num(a.length) if a.length else chip["size"] - start
        data = cl.read(start, length, bar)
        open(a.file, "wb").write(data)
        print(f"read {len(data)} bytes in {time.time() - t0:.1f}s, CRC32 {zlib.crc32(data):08X}")
    elif a.cmd == "write":
        start = parse_num(a.start)
        data = open(a.file, "rb").read()
        if a.erase:
            print("erasing...", file=sys.stderr)
            cl.erase_chip()
        cl.write(start, data, bar, skip_ff=chip["bus"] in ("spi_nor", "par_flash", "par_eprom"))
        print(f"wrote {len(data)} bytes in {time.time() - t0:.1f}s")
        if a.verify:
            back = cl.read(start, len(data), bar)
            bad = [i for i in range(len(data)) if back[i] != data[i]]
            print("verify OK" if not bad else f"verify FAILED: {len(bad)} bytes differ, first at 0x{start + bad[0]:X}")
            if bad:
                sys.exit(2)
    elif a.cmd == "verify":
        start = parse_num(a.start)
        data = open(a.file, "rb").read()
        back = cl.read(start, len(data), bar)
        bad = [i for i in range(len(data)) if back[i] != data[i]]
        print("verify OK" if not bad else f"verify FAILED: {len(bad)} bytes differ, first at 0x{start + bad[0]:X}")
        sys.exit(2 if bad else 0)
    elif a.cmd == "erase":
        if a.sector:
            ms = cl.erase_sector(parse_num(a.sector), chip.get("sector", 4096))
        else:
            ms = cl.erase_chip()
        print(f"erased ({ms} ms on chip)")
    elif a.cmd == "blank":
        r = cl.blank(0, chip["size"])
        print("blank" if r is None else f"NOT blank: 0x{r[1]:02X} at 0x{r[0]:X}")
    elif a.cmd == "crc":
        print(f"CRC32 {cl.crc32(0, chip['size']):08X}")
    elif a.cmd == "sdp":
        cl.sdp(a.mode == "on")
        print("SDP", a.mode)
    elif a.cmd == "raw":
        print(cl.spi_raw(bytes.fromhex(a.hex), a.rx).hex(" ").upper())
    cl.idle()
    tr.close()


if __name__ == "__main__":
    try:
        main()
    except MPError as e:
        raise SystemExit(f"error: {e}")
