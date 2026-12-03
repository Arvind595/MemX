#!/usr/bin/env python3
"""
End-to-end tests of the firmware core (C) running in the host simulator,
driven through the same Python client the CLI uses.

    make -C firmware/sim && python3 tests/test_sim.py
"""
import os, random, struct, sys, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "tools"))
from memprog_cli import Client, ProcTransport, MPError, load_db, find_chip, CMD, crc16  # noqa: E402

SIM = os.path.join(HERE, "..", "firmware", "sim", "memprog_sim")
DB = load_db()
rnd = random.Random(1234)
passed = failed = 0


def check(cond, what):
    global passed, failed
    if cond:
        passed += 1
        print(f"  ok   {what}")
    else:
        failed += 1
        print(f"  FAIL {what}")


def expect_err(fn, status, what):
    try:
        fn()
        check(False, what + " (no error raised)")
    except MPError as e:
        check(e.status == status, f"{what} -> {e}")


def rbytes(n, ff_ratio=0.0):
    return bytes(0xFF if rnd.random() < ff_ratio else rnd.randrange(256) for _ in range(n))


def session(env=None):
    e = dict(os.environ)
    if env:
        e.update(env)
    cl = Client(ProcTransport([SIM], env=e))
    cl.connect()
    return cl


def use(cl, name):
    c = find_chip(DB, name)
    cl.configure(c, DB)
    return c


def roundtrip(cl, addr, data, what):
    us = cl.write(addr, data)
    back = cl.read(addr, len(data))
    check(back == data, f"{what}: write+read {len(data)} B @0x{addr:X} (device time {us} us)")


def main():
    cl = session()
    print("protocol")
    i = cl.info
    check(i["board"] == 0x7F and i["max_data"] == 4096 and i["caps"] & 0xF == 0xF, f"INFO {i['name']} caps={i['caps']:04X}")
    # corrupted frame -> CRC error
    body = bytes([CMD["INFO"], 0x77, 0, 0])
    cl.t.write(b"\xA5" + body + struct.pack("<H", crc16(body) ^ 1))
    st, seq, _ = cl._frame(2)
    check(st == 0x10 and seq == 0x77, "bad CRC answered with ERR_CRC")
    expect_err(lambda: cl.request(0x55), 0x11, "unknown command")
    expect_err(lambda: cl.read(0, 4), 0x13, "READ before CONFIG")

    print("SPI NOR (W25Q64)")
    c = use(cl, "W25Q64")
    check(cl.read_id().hex().upper() == "EF4017", "JEDEC ID EF4017")
    check(cl.spi_raw(b"\x9F", 3) == bytes([0xEF, 0x40, 0x17]), "raw SPI 9F")
    ms = cl.erase_chip()
    check(cl.blank(0, c["size"]) is None, f"chip erase + blank check ({ms} ms)")
    d = rbytes(10000, 0.2)
    roundtrip(cl, 0x1000 - 37, d, "unaligned page program")
    check(cl.crc32(0x1000 - 37, len(d)) == zlib.crc32(d), "device CRC32 == zlib.crc32")
    cl.erase_sector(0x2000, 4096)
    back = cl.read(0x1000 - 37, len(d))
    exp = bytearray(d)
    for k in range(len(exp)):
        if 0x2000 <= 0x1000 - 37 + k < 0x3000:
            exp[k] = 0xFF
    check(back == bytes(exp), "4K sector erase clears only its sector")
    expect_err(lambda: cl.read(c["size"] - 2, 4), 0x19, "read past end -> RANGE")

    print("SPI EEPROM / FRAM")
    c = use(cl, "25LC256")
    roundtrip(cl, 0, rbytes(c["size"]), "25LC256 full chip")
    c = use(cl, "25LC040A")
    roundtrip(cl, 0, rbytes(512), "25LC040A (A8 in opcode)")
    c = use(cl, "25LC1024")
    roundtrip(cl, 0x1E000, rbytes(6000), "25LC1024 3-byte address")
    cl.erase_chip()
    check(cl.blank(0, c["size"]) is None, "25LC1024 chip erase (0xC7)")
    c = use(cl, "FM25V02A")
    roundtrip(cl, 5, rbytes(9000), "FM25V02A FRAM (no polling)")
    c = use(cl, "25LC640A")
    cl.erase_chip()
    check(cl.blank(0, c["size"]) is None, "25LC640A erase via 0xFF fill")

    print("I2C")
    c = use(cl, "24C256")
    check(0x50 in cl.i2c_scan(), "I2C scan finds 0x50")
    roundtrip(cl, 0, rbytes(c["size"]), "24C256 full chip")
    c = use(cl, "24C16")
    roundtrip(cl, 0, rbytes(c["size"]), "24C16 block bits in device address")
    c = use(cl, "24LC1025")
    roundtrip(cl, 0xFF80, rbytes(512), "24LC1025 across the 64K block (shift 2)")
    c = use(cl, "24C02")
    cl.erase_chip()
    check(cl.blank(0, c["size"]) is None, "24C02 erase (fill)")
    c = use(cl, "FM24V10")
    roundtrip(cl, 0xFFF0, rbytes(100), "FM24V10 FRAM 128K")

    print("Microwire")
    for name in ("93C46 (x16)", "93C66 (x8)", "93C86 (x16)"):
        c = use(cl, name)
        roundtrip(cl, 0, rbytes(c["size"]), name)
        cl.erase_chip()
        check(cl.blank(0, c["size"]) is None, name + " ERAL")
    expect_err(lambda: cl.request(CMD["READ"], struct.pack("<IH", 1, 2)), 0x12, "x16 odd address -> PARAM")

    print("Parallel SRAM")
    c = use(cl, "62256")
    roundtrip(cl, 0, rbytes(c["size"]), "62256 full chip")
    c = use(cl, "AS6C4008")
    roundtrip(cl, 0x7F000, rbytes(4096), "AS6C4008 top 4K")
    v = cl.probe(0x1234, 0, 0x02 | 0x04)
    check(isinstance(v, int), f"bus probe reads 0x{v:02X}")

    print("Parallel flash (SST39SF040)")
    c = use(cl, "SST39SF040")
    check(cl.read_id().hex().upper() == "BFB7", "software ID BF B7")
    ms = cl.erase_chip()
    check(cl.blank(0, c["size"]) is None, f"chip erase ({ms} ms)")
    d = rbytes(20000, 0.3)
    roundtrip(cl, 0x10000 - 100, d, "byte program")
    cl.erase_sector(0x10000, c["sector"])
    check(cl.read(0x10000, 4096) == b"\xFF" * 4096 and cl.read(0x10000 - 100, 100) == d[:100], "sector erase")
    cl.write(0x20000, b"\x00")
    expect_err(lambda: cl.write(0x20000, b"\x80"), 0x14, "program 1 over 0 fails (not erased)")

    print("EPROM quick-pulse")
    for name, at in (("27C256", 0x100), ("27C64", 0x1000), ("27C512", 0x2000), ("27C010", 0x4000)):
        c = use(cl, name)   # one shared EPROM image in the simulator: use fresh areas
        roundtrip(cl, at, rbytes(3000, 0.1), name)
    c = use(cl, "27C256")
    cl.write(0x5000, b"\x0F")
    expect_err(lambda: cl.write(0x5000, b"\xF0"), 0x15, "EPROM cannot program 0 -> 1 (needs UV erase)")
    c = use(cl, "2716")
    expect_err(lambda: cl.write(0, b"\x00"), 0x1A, "2716 read-only")

    print("timing payloads")
    c = use(cl, "24C64")
    us = cl.write(0, rbytes(64))
    check(us > 0, f"WRITE OK carries device time ({us} us)")
    cl.idle()
    cl.t.close()

    print("28C256 with SDP enabled (fresh simulator)")
    cl = session({"MP_SIM_SDP": "1"})
    c = use(cl, "AT28C256")
    try:
        cl.write(0, b"\x12\x34")
        check(cl.read(0, 2) != b"\x12\x34", "write ignored while SDP on")
    except MPError as e:
        check(e.status in (0x14, 0x15), f"write blocked by SDP -> {e}")
    cl.sdp(False)
    roundtrip(cl, 0, rbytes(c["size"]), "SDP disabled: full 32K page write")
    cl.sdp(True)
    try:
        cl.write(0, b"\x55\xAA")
        ok = cl.read(0, 2) != b"\x55\xAA"
    except MPError:
        ok = True
    check(ok, "SDP re-enabled blocks plain writes")
    sdpchip = dict(c, flags=["SDP_WRITE"])
    cl.configure(sdpchip, DB)
    roundtrip(cl, 0x100, rbytes(1000), "SDP-wrapped page writes work with SDP on")
    cl.t.close()

    print("empty socket")
    cl = session({"MP_SIM_NOCHIP": "1"})
    use(cl, "24C256")
    expect_err(lambda: cl.read(0, 16), 0x16, "I2C read with no chip -> NACK")
    use(cl, "AT28C64B")
    expect_err(lambda: cl.write(0, b"\x00"), 0x14, "28C64 write with no chip -> TIMEOUT")
    cl.t.close()

    print(f"\n{passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
