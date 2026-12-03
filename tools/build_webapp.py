#!/usr/bin/env python3
"""Inlines webapp/src/* into webapp/index.html (chipdb.js stays a separate file)."""
import os
HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "webapp", "src")
ORDER = ["util.js", "proto.js", "transports.js", "vdev.js", "hexview.js", "finder.js", "exporters.js", "health.js",
         "app_core.js", "app_view.js", "app_tabs.js"]

def build(inline_db=False):
    html = open(os.path.join(SRC, "index.src.html"), encoding="utf-8").read()
    css = open(os.path.join(SRC, "style.css"), encoding="utf-8").read()
    js = "\n".join(f"/* ---- {n} ---- */\n" + open(os.path.join(SRC, n), encoding="utf-8").read() for n in ORDER)
    html = html.replace("/*@@CSS@@*/", css).replace("/*@@JS@@*/", js.replace("</script", "<\\/script"))
    if inline_db:
        db = open(os.path.join(SRC, "..", "chipdb.js"), encoding="utf-8").read()
        html = html.replace('<script src="chipdb.js"></script>', "<script>" + db + "</script>")
    return html

if __name__ == "__main__":
    import sys
    out = os.path.join(SRC, "..", "index.html")
    open(out, "w", encoding="utf-8").write(build())
    print("webapp/index.html", os.path.getsize(out), "bytes")
    if "--standalone" in sys.argv:
        p = os.path.join(SRC, "..", "MemProg_Studio_standalone.html")
        open(p, "w", encoding="utf-8").write(build(True))
        print("standalone", os.path.getsize(p), "bytes")
