"""Build the files to paste into the Google Apps Script editor.

    python deploy/build.py

Each page of the deployed app is ONE self-contained HTML file, so this takes
each host template and inlines what it references:

    templates/host-index.html + static/styles.css + static/script.js -> deploy/index.html
    templates/host-stats.html + static/stats.css  + static/stats.js  -> deploy/stats.html

Both are written next to this script. Code.gs is not generated: it is
google-apps-script.js, pasted over verbatim.

The inlining happens IN PLACE of the tag it replaces, which is what keeps the
two ordering rules intact — stats.css has to stay after Bootstrap so its rules
win the cascade, and each theme block has to stay in <head> so it runs before
the page paints. The asserts at the end of build() are those rules, plus the
two things that would break a page silently: a `../static/` reference that
survived, and a viewport meta (doGet adds that one with addMetaTag).
"""
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "deploy")


def read(*parts):
    p = os.path.join(ROOT, *parts)
    return io.open(p, encoding="utf-8", newline="").read().replace("\r\n", "\n")


def build(host, css_tag, css, js_tag, js, dst):
    h = read(*host)
    for tag in (css_tag, js_tag):
        if tag not in h:
            sys.exit("%s: could not find %s - has the template changed?" % (dst, tag))

    # A literal closing tag inside the file being inlined would end the block
    # early and take the rest of the page with it, with no error anywhere.
    for name, body, bad in ((css[-1], read(*css), "</style"), (js[-1], read(*js), "</script")):
        if bad in body:
            sys.exit("%s contains a literal %s> and cannot be inlined as is" % (name, bad))

    h = h.replace(css_tag, "<style>\n" + read(*css) + "\n    </style>", 1)
    h = h.replace(js_tag, "<script>\n" + read(*js) + "\n    </script>", 1)

    assert "../static/" not in h, dst + ": a ../static/ reference survived"
    assert "viewport" not in h, dst + ": viewport meta - doGet adds it with addMetaTag"
    if dst == "stats.html":
        assert h.index("<style>") > h.index("bootstrap@5.3.0/dist/css"), \
            "stats.css must stay after Bootstrap so its rules win the cascade"

    io.open(os.path.join(OUT, dst), "w", encoding="utf-8", newline="\n").write(h)
    print("  %-10s %7d bytes" % (dst, len(h)))


print("built into %s:" % OUT)

build(("templates", "host-index.html"),
      '<link rel="stylesheet" href="../static/styles.css">', ("static", "styles.css"),
      '<script src="../static/script.js"></script>', ("static", "script.js"),
      "index.html")

build(("templates", "host-stats.html"),
      '<link rel="stylesheet" href="../static/stats.css">', ("static", "stats.css"),
      '<script src="../static/stats.js"></script>', ("static", "stats.js"),
      "stats.html")

print("  Code.gs    not generated - paste google-apps-script.js as it is")
print("\nSee deploy/README.md for what to do with these in the GAS editor.")
