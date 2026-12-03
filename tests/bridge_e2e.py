#!/usr/bin/env python3
"""Browser -> WebSocket bridge -> real C firmware core (host simulator).
   make -C firmware/sim && python3 tests/bridge_e2e.py"""
import os, subprocess, sys, time
from playwright.sync_api import sync_playwright
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SIM = os.path.join(ROOT, "firmware", "sim", "memprog_sim")
br_proc = subprocess.Popen([sys.executable, os.path.join(ROOT, "bridge", "memprog_bridge.py"), "--sim", SIM, "--port", "18765", "--http-port", "18080"],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
time.sleep(1.5)
ok = fail = 0
def check(c, w):
    global ok, fail
    print(("  ok   " if c else "  FAIL ") + w); ok += bool(c); fail += (not c)
errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto("http://127.0.0.1:18080/index.html"); pg.wait_for_selector("#chipList .ci")
        pg.select_option("#connType", "bridge"); pg.fill("#bridgeUrl", "ws://127.0.0.1:18765"); pg.dispatch_event("#bridgeUrl", "change")
        pg.evaluate("refreshBridgePorts()"); pg.wait_for_timeout(800)
        pg.select_option("#bridgePort", "SIM"); pg.click("#btnConnect"); pg.wait_for_selector("#devBadge.on", timeout=8000)
        check("Host simulator" in pg.inner_text("#devBadge"), "connected through bridge: " + pg.inner_text("#devBadge"))
        pg.evaluate("S.settings.confirm=false")
        idle = lambda t=120000: pg.wait_for_function("() => !document.querySelector('#devBadge').classList.contains('busy')", timeout=t)
        def pick(n):
            pg.fill("#chipSearch", n); pg.wait_for_timeout(100); pg.locator("#chipList .ci", has_text=n).first.click(); pg.wait_for_timeout(300)
        for chip in ["24C256", "25LC256", "93C66 (x16)", "62256", "AT28C64B", "SST39SF010A", "W25Q16", "27C256"]:
            pick(chip)
            pg.evaluate("const n=S.buf.length; for(let i=0;i<Math.min(n,8192);i++) S.buf[i]=(i*37+11)&255; hv.setData(S.buf)")
            if chip == "27C256":   # EPROM: data must be programmable over the (blank) simulated chip
                pass
            pg.evaluate("$('#optWhole').checked=false; $('#optWhole').onchange(); $('#optStart').value='0'; $('#optLen').value='0x' + Math.min(S.buf.length, 8192).toString(16)")
            pg.click("#opWrite"); idle()
            good = "verify OK" in pg.inner_text("#logOut").split("chip: " + chip)[-1]
            check(good, f"{chip}: write + verify 8 KB through the real firmware core")
            pg.evaluate("$('#optWhole').checked=true; $('#optWhole').onchange()")
            pg.click("[data-tab=health]"); pg.check("input[name=hmode][value=standard]"); pg.click("#btnHealthRun")
            if pg.locator(".modal-foot button.primary").count(): pg.click(".modal-foot button.primary")
            idle(); v = pg.evaluate("S.lastHealth.verdict")
            check(v == "pass" or (chip == "27C256" and v in ("pass","warn")), f"{chip}: standard health = {v}" + ("" if v == "pass" else " " + pg.evaluate("S.lastHealth.tests.filter(t=>t.status!=='pass').map(t=>t.name+': '+t.detail).join(' | ')")[:300]))
            pg.click("[data-tab=hex]")
        check(not errors, "no page errors " + " | ".join(errors[:3]))
        b.close()
finally:
    br_proc.terminate()
print(f"\n{ok} passed, {fail} failed"); sys.exit(1 if fail else 0)
