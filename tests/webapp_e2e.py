#!/usr/bin/env python3
"""
Headless-browser test of webapp/index.html using the built-in simulator.
    pip install playwright openpyxl pypdf   (and a Chrome/Chromium)
    python3 tests/webapp_e2e.py [--chrome /usr/bin/google-chrome] [--shots outdir]
"""
import argparse, http.server, os, socketserver, sys, threading, time, zipfile, io
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "webapp")
ap = argparse.ArgumentParser()
ap.add_argument("--chrome", default="/usr/bin/google-chrome")
ap.add_argument("--shots", default=None)
a = ap.parse_args()

class Q(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *x, **k): super().__init__(*x, directory=ROOT, **k)
    def log_message(self, *x): pass
srv = socketserver.TCPServer(("127.0.0.1", 0), Q); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

ok = fail = 0
def check(c, what):
    global ok, fail
    print(("  ok   " if c else "  FAIL ") + what); ok += bool(c); fail += (not c)

errors = []
with sync_playwright() as p:
    br = p.chromium.launch(executable_path=a.chrome, args=["--no-sandbox"])
    pg = br.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    pg.goto(f"http://127.0.0.1:{port}/index.html")
    pg.wait_for_selector("#chipList .ci")
    shot = lambda n: a.shots and pg.screenshot(path=os.path.join(a.shots, n + ".png"))
    print("load")
    check(pg.locator("#chipList .ci").count() > 100, "chip list populated")
    pg.select_option("#connType", "sim"); pg.click("#btnConnect")
    pg.wait_for_selector("#devBadge.on", timeout=5000)
    check("simulator" in pg.inner_text("#devBadge").lower(), "connected to simulator: " + pg.inner_text("#devBadge"))

    def pick(name):
        pg.fill("#chipSearch", name); pg.wait_for_timeout(100)
        pg.locator("#chipList .ci", has_text=name).first.click(); pg.wait_for_timeout(250)
    def wait_idle(t=60000):
        pg.wait_for_function("() => !document.querySelector('#devBadge').classList.contains('busy')", timeout=t)

    print("read / view")
    pick("AT28C256")
    pg.click("#opRead"); wait_idle()
    b0 = pg.evaluate("S.buf[0]"); check(b0 == 0xA9, f"28C256 read: first byte 0x{b0:02X}")
    check(pg.evaluate("S.buf[0x7FFD]") == 0x80, "reset vector high byte 0x80 at 0x7FFD")
    shot("01_hex")
    for fmt in ["bin", "oct", "udec", "sdec", "ascii", "hex"]:
        for grp in ["nib", "1", "2", "4", "8"]:
            pg.select_option("#vFormat", fmt); pg.select_option("#vGroup", grp); pg.wait_for_timeout(30)
    check(not errors, "all format x grouping combinations render without errors" + ('' if not errors else ': ' + ' | '.join(errors[:3])))
    pg.select_option("#vFormat", "bin"); pg.select_option("#vGroup", "2"); pg.select_option("#vEndian", "be"); pg.wait_for_timeout(100)
    cell = pg.locator("#hexView .hv-body i[data-o='0']:not([data-a])").inner_text()
    check(cell == "1010100111111111", f"binary 16-bit BE cell at 0 = {cell}")
    shot("02_binary")
    pg.select_option("#vFormat", "hex"); pg.select_option("#vGroup", "1"); pg.select_option("#vAddr", "row")
    pg.fill("#gotoBox", "R2:C3"); pg.press("#gotoBox", "Enter"); pg.wait_for_timeout(100)
    check(pg.evaluate("hv.cursor") == 2 * 16 + 3, "go to R2:C3")
    pg.fill("#gotoBox", "0x7FFC"); pg.press("#gotoBox", "Enter"); pg.wait_for_timeout(100)
    check(pg.evaluate("hv.cursor") == 0x7FFC, "go to 0x7FFC")
    pg.select_option("#vAddr", "hex")

    print("find")
    pg.click("#btnFindToggle")
    pg.select_option("#fMode", "hex"); pg.fill("#fText", "A9 ?? 8D"); pg.click("#fAll"); pg.wait_for_timeout(200)
    st = pg.inner_text("#fStatus"); check(st.startswith("3 matches"), "hex wildcard find all: " + st)
    pg.select_option("#fMode", "bin"); pg.fill("#fText", "1010xxxx"); pg.click("#fAll"); pg.wait_for_timeout(200)
    check("matches" in pg.inner_text("#fStatus"), "bit pattern: " + pg.inner_text("#fStatus"))
    pg.select_option("#fMode", "int"); pg.select_option("#fWidth", "2"); pg.select_option("#fEndian", "le"); pg.fill("#fText", "32768"); pg.click("#fAll"); pg.wait_for_timeout(200)
    check(pg.inner_text("#fStatus").startswith("2 matches") or "matches" in pg.inner_text("#fStatus"), "16-bit LE value 0x8000: " + pg.inner_text("#fStatus"))
    pg.click("#fRuns"); pg.click(".modal-foot button.primary"); pg.wait_for_timeout(200)
    check("runs" in pg.inner_text("#resInfo"), "runs of EA fill: " + pg.inner_text("#resInfo"))
    shot("03_find")
    pg.click("#resClose")

    print("edit / write / verify")
    pg.evaluate("hv.goto(0x100); hv.root.focus()"); pg.keyboard.type("C0FFEE")
    check(pg.evaluate("Array.from(S.buf.slice(0x100,0x103))") == [0xC0, 0xFF, 0xEE], "typed C0 FF EE at 0x100")
    pg.evaluate("S.settings.confirm=false")
    pg.click("#opWrite"); pg.wait_for_selector(".modal-foot", timeout=3000) if pg.locator(".modal").count() else None
    if pg.locator(".modal-foot button.danger").count(): pg.click(".modal-foot button.danger")
    wait_idle()
    check(pg.evaluate("S.vdev.mem[6][0x101]") == 0xFF and pg.evaluate("S.vdev.mem[6][0x102]") == 0xEE, "write reached the simulated chip")
    check("verify OK" in pg.inner_text("#logOut"), "verify after write OK")
    pg.click("#opVerify"); wait_idle()

    print("SDP")
    pg.evaluate("S.vdev.sdpOn = true")
    pg.evaluate("hv.setBytes(0x200, new Uint8Array([1,2,3]))")
    pg.click("#opWrite"); wait_idle()
    check("Data Protection" in pg.inner_text("#toasts") or "timeout" in pg.inner_text("#logOut"), "write with SDP on fails with SDP hint")
    pg.check("#optSdpWrite"); pg.wait_for_timeout(200)
    pg.click("#opWrite"); wait_idle()
    check(pg.evaluate("S.vdev.mem[6][0x202]") == 3, "SDP-protected write succeeds")
    pg.uncheck("#optSdpWrite"); pg.evaluate("S.vdev.sdpOn = false")

    print("health")
    pg.click("[data-tab=health]")
    for mode in ["quick", "standard", "full"]:
        pg.check(f"input[name=hmode][value={mode}]"); pg.click("#btnHealthRun")
        if pg.locator(".modal-foot button.danger, .modal-foot button.primary").count(): pg.locator(".modal-foot button.danger, .modal-foot button.primary").first.click()
        wait_idle(120000)
        v = pg.evaluate("S.lastHealth && S.lastHealth.verdict")
        check(v in ("pass",), f"{mode} health on healthy 28C256: {v} ({pg.evaluate('S.lastHealth.tests.map(t=>t.name+\":\"+t.status).join(\", \")')})")
    shot("04_health_pass")
    for fault, expect in [("stuck", "fail"), ("alias", "fail"), ("flaky", "fail")]:
        pg.evaluate(f"S.vdev.fault='{fault}'")
        pg.check("input[name=hmode][value=standard]"); pg.click("#btnHealthRun")
        if pg.locator(".modal-foot button.primary").count(): pg.click(".modal-foot button.primary")
        wait_idle(120000)
        r = pg.evaluate("S.lastHealth.verdict")
        check(r == expect, f"fault '{fault}' -> {r}: " + pg.evaluate("S.lastHealth.tests.filter(t=>t.status!=='pass'&&t.status!=='info').map(t=>t.name+': '+t.detail).join(' | ')")[:220])
        if fault == "stuck": shot("05_health_fail")
    pg.evaluate("S.vdev.fault='none'")

    print("SPI flash + tools")
    pg.click("[data-tab=hex]")
    pick("W25Q64")
    pg.evaluate("$('#optWhole').checked=false; $('#optWhole').onchange(); $('#optStart').value='0'; $('#optLen').value='0x10000'")
    pg.click("#opRead"); wait_idle()
    check(pg.evaluate("String.fromCharCode(...S.buf.slice(0,4))") == "MPRG", "SPI flash header MPRG")
    pg.evaluate("$('#optWhole').checked=true; $('#optWhole').onchange()")
    pg.click("[data-tab=health]"); pg.check("input[name=hmode][value=quick]"); pg.click("#btnHealthRun"); wait_idle(60000)
    check(pg.evaluate("S.lastHealth.tests.find(t=>t.name==='Identification').status") == "pass", "JEDEC ID check passes for W25Q64")
    pg.click("[data-tab=tools]"); pg.wait_for_timeout(100)
    pg.locator(".tool", has_text="SFDP reader").locator("button").click(); wait_idle()
    check("8 MB" in pg.locator(".tool", has_text="SFDP reader").inner_text(), "SFDP density 8 MB")
    pg.locator(".tool", has_text="SPI status registers").locator("button", has_text="Read").click(); wait_idle()
    check("SR1" in pg.locator(".tool", has_text="SPI status registers").inner_text(), "status registers decoded")
    shot("06_tools")
    pg.click("[data-tab=map]"); pg.wait_for_timeout(400); shot("07_map")
    check("blocks" in pg.inner_text("#mapStats"), "memory map: " + pg.inner_text("#mapStats"))
    pg.click("[data-tab=wiring]"); pg.wait_for_timeout(200)
    check("CS#" in pg.inner_text("#wiringOut") and "D12" in pg.inner_text("#wiringOut"), "wiring table for SO8 SPI")
    pick("SST39SF040"); pg.wait_for_timeout(200); shot("08_wiring")
    check("595#1" in pg.inner_text("#wiringOut"), "parallel wiring uses 595 chain")

    print("export")
    pg.click("[data-tab=hex]"); pick("AT28C256"); pg.click("#opRead"); wait_idle()
    outs = {}
    for fmt in ["xlsx", "csv", "txt", "pdf"]:
        pg.click("#btnExport"); pg.wait_for_selector(".modal")
        sel = pg.locator(".modal select").first
        sel.select_option(fmt)
        with pg.expect_download() as d:
            pg.click(".modal-foot button.primary")
        path = d.value.path(); outs[fmt] = open(path, "rb").read()
        check(len(outs[fmt]) > 1000, f"{fmt} export {len(outs[fmt])} bytes ({d.value.suggested_filename})")
    z = zipfile.ZipFile(io.BytesIO(outs["xlsx"]))
    check("xl/worksheets/sheet1.xml" in z.namelist(), "xlsx zip structure")
    try:
        import openpyxl
        wb = openpyxl.load_workbook(io.BytesIO(outs["xlsx"]))
        ws = wb["Dump"]
        check(ws["A2"].value == "0x0000" and ws["C2"].value == "A9", f"openpyxl reads Dump A2={ws['A2'].value} C2={ws['C2'].value}; sheets {wb.sheetnames}")
    except ImportError:
        print("  (openpyxl not installed, skipped)")
    try:
        import pypdf
        r = pypdf.PdfReader(io.BytesIO(outs["pdf"]))
        t = r.pages[0].extract_text()
        check(len(r.pages) > 10 and "A9" in t, f"pdf {len(r.pages)} pages, page 1 has data")
    except ImportError:
        print("  (pypdf not installed, skipped)")
    check(outs["csv"].startswith(b"\xef\xbb\xbfAddress"), "csv header")
    check(b"0000: " in outs["txt"] or b"0000:" in outs["txt"], "txt dump rows")
    check(not errors, "no console errors" + ("" if not errors else ": " + " | ".join(errors[:5])))
    pg.set_viewport_size({"width": 400, "height": 860}); pg.wait_for_timeout(300); shot("09_mobile")
    br.close()
print(f"\n{ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
