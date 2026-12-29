"""Human-facing HTML views for wiki-server (stdlib only).

The API (JSON) stays the default for agents; browsers get these by sending
`Accept: text/html` or `?html=1`. Routes:

  GET /                      home: index + search box
  GET /view?path=...         render one page: frontmatter chips, wikilinks,
                             out/in links with click-through
  GET /search?q=...          results with snippets
  GET /graph                 SVG map: nodes clickable, broken edges dashed red
"""
import html as H
import json
from html.parser import HTMLParser
from urllib.parse import quote as urlquote, urlparse
import math
import re
from pathlib import Path

WIKILINK = re.compile(r"\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]+))?\]\]")


def esc(s):
    return H.escape(str(s), quote=True)


class _RawHTMLSanitizer(HTMLParser):
    """Allow only the small raw-HTML surface the Markdown renderer supports.

    In particular, never pass through script-capable elements or event-handler
    attributes.  Text in an unknown element is escaped as text; dangerous
    containers are dropped with their contents.
    """

    allowed = {
        "details": {"open"},
        "summary": set(),
        "img": {"src", "alt", "title", "loading", "width", "height"},
    }
    dangerous = {"script", "style", "iframe", "object", "embed", "svg", "math", "template"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.suppress_tag = None
        self.suppress_depth = 0

    @staticmethod
    def _safe_url(value):
        if value is None:
            return False
        compact = re.sub(r"[\x00-\x20]+", "", value)
        try:
            scheme = urlparse(compact).scheme.lower()
        except ValueError:
            return False
        if scheme in ("http", "https"):
            return True
        if not scheme:
            return True                         # relative URL or protocol-relative URL
        return scheme == "data" and bool(re.match(
            r"^data:image/(?:png|gif|jpe?g|webp);base64,", compact, re.I))

    def _attrs(self, tag, attrs):
        out = []
        for key, value in attrs:
            key = key.lower()
            if key not in self.allowed[tag] or key.startswith("on"):
                continue
            if key == "src" and not self._safe_url(value):
                continue
            if key in ("width", "height") and (value is None or not re.fullmatch(r"\d+", value)):
                continue
            if key == "loading" and value not in ("lazy", "eager"):
                continue
            if key == "open":
                out.append(" open")
            elif value is None:
                out.append(f' {key}=""')
            else:
                out.append(f' {key}="{esc(value)}"')
        return "".join(out)

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if self.suppress_tag:
            if tag == self.suppress_tag:
                self.suppress_depth += 1
            return
        if tag in self.dangerous:
            self.suppress_tag, self.suppress_depth = tag, 1
            return
        if tag not in self.allowed:
            return
        self.out.append(f"<{tag}{self._attrs(tag, attrs)}>")

    def handle_startendtag(self, tag, attrs):
        tag = tag.lower()
        if self.suppress_tag or tag in self.dangerous or tag not in self.allowed:
            return
        self.out.append(f"<{tag}{self._attrs(tag, attrs)}>")
        if tag != "img":
            self.out.append(f"</{tag}>")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if self.suppress_tag:
            if tag == self.suppress_tag:
                self.suppress_depth -= 1
                if self.suppress_depth <= 0:
                    self.suppress_tag = None
            return
        if tag in self.allowed and tag != "img":
            self.out.append(f"</{tag}>")

    def handle_data(self, data):
        if not self.suppress_tag:
            self.out.append(esc(data))


def sanitize_html(s: str) -> str:
    """Sanitize a raw HTML fragment instead of trusting writer-supplied markup."""
    parser = _RawHTMLSanitizer()
    try:
        parser.feed(s)
        parser.close()
    except Exception:
        return esc(s)                           # fail closed on parser weirdness
    return "".join(parser.out)


# ---------- markdown -> html (complete coverage: CommonMark subset + wikilinks) ----
# Supported: ATX + setext headings, ordered/unordered/nested lists (loose+tight,
# start=), fenced code with language, tables with alignment, blockquotes (nested),
# thematic breaks (--- *** ___), images (lazy-load), markdown links (with title),
# wikilinks (resolved against the live page map; dead ones red), autolinks <url>,
# bare-URL linking, ***bold-italic***, **bold**, __bold__, *em*, _em_, ~~strike~~,
# task checkboxes, inline code (multi-backtick), hard breaks (two-space),
# backslash escapes, <details>/<summary>/<img> passthrough.

ATX = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
HR = re.compile(r"^([-*_])( *\1){2,} *$")
LISTITEM = re.compile(r"^(\s*)([-*+]|\d+[.)])(\s+)(.*)$")


def md_to_html(text: str, link_map=None) -> str:
    text = re.sub(r"(?s)\A---.*?---\s*", "", text)      # strip frontmatter
    return _blocks(text.splitlines(), link_map)


def _blocks(lines, lm):
    out, i, para = [], 0, []

    def flush():
        nonlocal para
        if para:
            # Parse the whole paragraph as one inline context.  Soft breaks
            # become spaces and hard breaks keep their sentinel, so bold,
            # links, wikilinks and other inline spans can cross a line break.
            joined = []
            for index, seg in enumerate(para):
                joined.append(seg)
                if index + 1 < len(para) and not seg.endswith("\x01"):
                    joined.append(" ")
            out.append("<p>" + inline("".join(joined), lm) + "</p>")
            para = []

    n = len(lines)
    while i < n:
        ln = lines[i]
        s = ln.strip()
        # fenced code (``` or ~~~), optional language, unclosed runs to EOF
        if s.startswith("```") or s.startswith("~~~"):
            flush()
            fence = s[:3]
            lang = s[3:].strip()
            buf = []
            i += 1
            while i < n and not lines[i].strip().startswith(fence):
                buf.append(esc(lines[i]) + "\n")
                i += 1
            i += 1
            cls = ' class="lang-' + esc(lang) + '"' if lang else ""
            out.append("<pre><code%s>%s</code></pre>" % (cls, "".join(buf)))
            continue
        # setext heading: previous paragraph + ==== / ---- underline
        if para and re.match(r"^=+ *$", s):
            txt = " ".join(para); para = []
            out.append("<h2>" + inline(txt, lm) + "</h2>"); i += 1; continue
        if para and set(s) == {"-"}:      # any run of dashes under a para = setext h2
            txt = " ".join(para); para = []
            out.append("<h2>" + inline(txt, lm) + "</h2>"); i += 1; continue
        m = ATX.match(s)
        if m:
            flush()
            lvl = len(m.group(1))
            # design: one h1 per page (the chrome title); markdown # renders as h2
            lvl = 2 if lvl == 1 else lvl
            out.append("<h%d>%s</h%d>" % (lvl, inline(m.group(2), lm), lvl))
            i += 1
            continue
        if HR.match(s):
            flush(); out.append("<hr>"); i += 1; continue
        if s.startswith(">"):
            flush()
            buf = []
            while i < n and lines[i].strip().startswith(">"):
                buf.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            out.append("<blockquote>" + _blocks(buf, lm) + "</blockquote>")
            continue
        # table: header row + |---| separator (with optional :align:), body rows
        if s.startswith("|") and s.count("|") >= 2 and i + 1 < n and "-" in lines[i + 1] \
                and re.match(r"^\s*\|?[\s:|-]+\|?\s*$", lines[i + 1]):
            flush()
            header = [c.strip() for c in s.strip().strip("|").split("|")]
            aligns = [c.strip() for c in lines[i + 1].strip().strip("|").split("|")]

            def a(col, aligns=aligns):
                c2 = aligns[col] if col < len(aligns) else ""
                if c2.startswith(":") and c2.endswith(":"):
                    return ' class="align-center"'
                if c2.endswith(":"):
                    return ' class="align-right"'
                return ""
            i += 2
            rows = []
            while i < n and lines[i].strip().startswith("|") and lines[i].count("|") >= 2:
                rows.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                i += 1
            th = "".join("<th%s>%s</th>" % (a(c), inline(c2, lm)) for c, c2 in enumerate(header))
            tb = "".join("<tr>" + "".join("<td%s>%s</td>" % (a(ci), inline(c2, lm)) for ci, c2 in enumerate(r)) + "</tr>" for r in rows)
            out.append('<div class="tscroll"><table><thead><tr>' + th + "</tr></thead><tbody>" + tb + "</tbody></table></div>")
            continue
        # list block: gather contiguous items + their continuation lines
        if LISTITEM.match(ln):
            flush()
            fam0 = "num" if re.match(r"^\s*\d", ln) else "bullet"

            def fam(l):
                return "num" if re.match(r"^\s*\d", l) else "bullet"
            block = []
            while i < n:
                mm = LISTITEM.match(lines[i])
                if mm:
                    if block and not lines[i].startswith("  ") and fam(lines[i]) != fam0:
                        break                              # list family change = new list
                    block.append(lines[i]); i += 1
                elif lines[i].strip() == "" and i + 1 < n and (
                        (LISTITEM.match(lines[i + 1]) and fam(lines[i + 1]) == fam0)
                        or lines[i + 1].startswith("  ")):
                    block.append(""); i += 1          # loose item / nested follows
                elif lines[i].startswith("  ") and block:
                    block.append(lines[i]); i += 1    # continuation (wrap or child)
                else:
                    break
            out.append(_render_list(block, lm))
            continue
        if s.startswith("<details") or s.startswith("</details") or s.startswith("<summary") \
                or s.startswith("</summary") or s.startswith("<img"):
            flush()
            clean = sanitize_html(s)
            if clean:
                out.append(clean)
            i += 1
            continue
        if not s:
            flush(); i += 1; continue
        # paragraph line; trailing two spaces = hard break marker
        para.append(s + ("\x01" if ln.endswith("  ") else ""))
        i += 1
    flush()
    return "\n".join(out)


def _dedent_child(lines):
    """strip common leading indent so nested child lines re-parse."""
    widths = [len(l) - len(l.lstrip()) for l in lines if l.strip()]
    d = min(widths) if widths else 0
    return [l[d:] if len(l) >= d else l for l in lines]


def _render_list(block_lines, lm):
    # parse into items: (indent, marker, [content lines incl. raw child lines])
    items = []
    cur = None
    loose = False
    for ln in block_lines:
        mm = LISTITEM.match(ln)
        if mm:
            if cur:
                items.append(cur)
            cur = {"ind": len(mm.group(1)), "marker": mm.group(2), "lines": [mm.group(4)]}
        elif cur is not None:
            if ln.strip() == "":
                loose = True
                cur["lines"].append("")
            else:
                cur["lines"].append(ln)
    if cur:
        items.append(cur)
    if not items:
        return ""
    base = min(it["ind"] for it in items)
    block_loose = any(l.strip() == "" for l in block_lines)
    grouped = []          # [(item, [child block lines])]
    for it in items:
        if it["ind"] == base:
            grouped.append([it, []])
        elif grouped:
            grouped[-1][1].append(" " * (it["ind"] - base) + it["marker"] + " " + " ".join(l for l in it["lines"] if l.strip()))
    ordered = bool(re.match(r"\d", str(grouped[0][0]["marker"])))
    TASKHEAD = re.compile(r"^\[[ xX]\]\s")
    def is_task(it):
        first = next((l.strip() for l in it["lines"] if l.strip()), "")
        return bool(TASKHEAD.match(first))
    has_task = any(is_task(it) for it, _ in grouped)
    html_items = []
    for it, kid_lines in grouped:
        own = []
        # child *continuation* lines (indented, not new sibling markers) belong to this item
        for l in it["lines"]:
            if l.strip() and (len(l) - len(l.lstrip())) >= it["ind"] + 2:
                # could be child list or wrap; if it looks like a list marker, it's a child
                if LISTITEM.match(l.strip()):
                    kid_lines.append(l.strip())
                else:
                    own.append(l.strip())
            elif l.strip() == "":
                own.append("")
            else:
                own.append(l.strip())
        joined = "\n".join(own).strip()
        segs = [sg for sg in re.split(r"\n\s*\n", joined) if sg.strip()]
        inner = ""
        for sg in segs:
            first = sg.splitlines()[0].strip()
            if first.startswith(">"):
                inner += _blocks([re.sub(r"^\s*>?\s?", ">", x.strip()) if not x.strip().startswith(">") else x for x in sg.splitlines()], lm)
            elif LISTITEM.match(first) or ATX.match(first):
                inner += _blocks(sg.splitlines(), lm)
            elif len(segs) > 1 or block_loose:
                inner += "<p>" + inline(sg.replace("\n", " "), lm) + "</p>"
            else:
                inner += inline(sg.replace("\n", " "), lm)
        if kid_lines:
            inner += _render_list(_dedent_child(kid_lines), lm)
        cls = ' class="task"' if is_task(it) else ""
        html_items.append("<li%s>%s</li>" % (cls, inner))
    name = "ol" if ordered else "ul"
    attrs = ' class="task-list"' if has_task else ""
    start = ""
    if ordered:
        fm = re.match(r"(\d+)", str(grouped[0][0]["marker"]))
        if fm and fm.group(1) != "1":
            start = ' start="%s"' % fm.group(1)
    return "<%s%s%s>%s</%s>" % (name, attrs, start, "".join(html_items), name)


def _has_inline_opener(prefix, delimiter, suffix=""):
    """Whether prefix has an unpaired opener for a closing URL delimiter.

    Delimiter runs are paired left-to-right.  ``suffix`` supplies the first
    character after a run at the end of the prefix (normally the URL itself),
    which matters for ``**https://example.com**``.
    """
    pattern = r"~+" if delimiter == "~~" else r"\*+"
    stack = []
    for match in re.finditer(pattern, prefix):
        if len(match.group(0)) != len(delimiter):
            continue
        before = prefix[match.start() - 1] if match.start() else ""
        after = prefix[match.end()] if match.end() < len(prefix) else suffix[:1]
        can_open = bool(after) and not after.isspace()
        can_close = bool(before) and not before.isspace()
        if can_close and stack:
            stack.pop()
        elif can_open:
            stack.append(match.start())
    return bool(stack)


def _bare(url, keep, prefix="", suffix=""):
    """bare-URL hit: link it, moving trailing punctuation out of the href/text."""
    core = url.rstrip(".,;:!?)")
    tail = url[len(core):]
    # Bare URLs are recognized before emphasis.  If the URL matcher swallowed
    # a closing delimiter with a matching opener, put it back outside the
    # stashed anchor so the surrounding inline rule can still see its pair.
    # Without an opener, asterisks/tildes are legitimate URL characters.
    while True:
        for delimiter in ("***", "**", "~~", "*"):
            if core.endswith(delimiter) and _has_inline_opener(prefix, delimiter, suffix):
                core = core[:-len(delimiter)]
                tail = delimiter + tail
                break
        else:
            break
    # Keep the anchor and its trailing punctuation as separate inline pieces;
    # punctuation inside the token would hide closing emphasis delimiters.
    return keep('<a href="%s">%s</a>' % (core, core)) + tail


def inline(s: str, link_map=None) -> str:
    """Inline pass with a stash so generated HTML is never re-matched by later rules."""
    toks = []

    def keep(fragment):
        toks.append(fragment)
        return "\x00%d\x00" % (len(toks) - 1)

    s = esc(s)                                   # escape once, first; rules emit raw HTML
    s = re.sub(r"\\\x60|\\" + r"[`*_{}\[\]()<>#+.!~|\-]", lambda m: keep(m.group(0)[1]), s)
    s = re.sub(r"(`+)(.+?)\1", lambda m: keep("<code>" + m.group(2).strip() + "</code>"), s)

    def wl(m):
        target, label = m.group(1).strip(), m.group(3)
        label = label or target.rsplit("/", 1)[-1]
        href = link_map.get(target) if link_map else None
        cls = ' class="dead"' if href is None and link_map is not None else ""
        href = href or "/view?q=" + urlquote(target)
        return keep('<a href="%s"%s>%s</a>' % (H.escape(href, quote=True), cls, label))
    s = WIKILINK.sub(wl, s)

    s = re.sub(r'!\[([^\]]*)\]\((\S+?)(?:\s+&quot;([^&]*)&quot;)?\)',
               lambda m: keep('<img src="%s" alt="%s"%s loading="lazy">' %
                              (m.group(2), m.group(1), (' title="%s"' % m.group(3)) if m.group(3) else "")), s)

    def lnk(m):
        t, url, title = m.group(1), m.group(2), m.group(3)
        return keep('<a href="%s"%s>%s</a>' % (url, (' title="%s"' % title) if title else "", t))
    s = re.sub(r'\[([^\]]+)\]\((https?://[^\)\s]+|/view[^\)\s]*)(?:\s+&quot;([^&]*)&quot;)?\)', lnk, s)

    s = re.sub(r"&lt;((?:https?|mailto):[^&\s]+?)&gt;",
               lambda m: keep('<a href="%s">%s</a>' % (m.group(1), m.group(1))), s)
    # bare URLs not already inside a generated tag: link them, trim trailing punctuation
    s = re.sub(r"https?://[^\s<>\x00]+", lambda m: _bare(
        m.group(0), keep, m.string[:m.start()], m.string[m.start():]), s)
    s = re.sub(r"\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*(?!\*)", lambda m: keep("<strong><em>" + m.group(1) + "</em></strong>"), s)
    s = re.sub(r"\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)", lambda m: keep("<strong>" + m.group(1) + "</strong>"), s)
    s = re.sub(r"__(?=\S)(.+?)(?<=\S)__(?!_)", lambda m: keep("<strong>" + m.group(1) + "</strong>"), s)
    s = re.sub(r"(?<![\w*])\*(?=\S)(.+?)(?<=\S)\*(?![\w*])", lambda m: keep("<em>" + m.group(1) + "</em>"), s)
    s = re.sub(r"(?<![\w_])_(?=\S)(.+?)(?<=\S)_(?![\w_])", lambda m: keep("<em>" + m.group(1) + "</em>"), s)
    s = re.sub(r"~~(?=\S)(.+?)(?<=\S)~~", lambda m: keep("<del>" + m.group(1) + "</del>"), s)
    s = re.sub(r"\[([ xX])\]", lambda m: keep('<span class="box%s"></span>' %
               (" done" if m.group(1) != " " else "")), s)
    s = s.replace("\x01", "<br>")
    # Later rules can wrap an earlier stashed fragment (for example a link
    # inside bold).  Restore repeatedly so those nested tokens are resolved too.
    for _ in range(len(toks) + 1):
        restored = re.sub(r"\x00(\d+)\x00", lambda m: toks[int(m.group(1))], s)
        if restored == s:
            break
        s = restored
    return s


class _TitleText(HTMLParser):
    """Collect only the visible text of an inline-rendered title."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def _title_text(title, lm):
    parser = _TitleText()
    parser.feed(inline(str(title), lm))
    parser.close()
    return "".join(parser.parts)


# ---------- chrome ----------------------------------------------------------
# v0.5.0 (Simo, "Stop inlining!"): NO page ships inline <style>, <script> or JSON
# data. The chrome stylesheet, the hotkey script and the graph engine are three
# files shared across every page (/static/wiki.css|shell.js|graph.js), served from
# the server.py allowlist with an immutable version-hashed URL — one download,
# cached forever, identical everywhere. The graph itself is laid out and drawn
# CLIENT-SIDE by graph.js from the existing GET /graph payload (ruling 2026-11-08:
# single user, JS always on; tests assert properties, never coordinates; nodes
# stay non-draggable). Page HTML = containers + data-* attributes only.
VERSION_TAG = "dev"


def shell(title: str, body: str, q: str = "") -> str:
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)} — wiki</title>
<link rel="stylesheet" href="/static/wiki.css?v={VERSION_TAG}">
<script defer src="/static/shell.js?v={VERSION_TAG}"></script>
<script defer src="/static/graph.js?v={VERSION_TAG}"></script></head><body>
<header><b><a href="/">wiki</a></b>
<a href="/schema">schema</a><a href="/log">log</a><a href="/graph">graph</a><a href="/lint">lint</a><a href="/help">api</a>
<form action="/search" method="get"><input id="sq" name="q" placeholder="search…" title="press / to focus" value="{esc(q)}" autofocus></form>
</header><main>{body}</main></body></html>"""


# ---------- views -----------------------------------------------------------

def page_home(core):
    idx = ""
    try:
        idx = core.read_text(core.WIKI / "index.md")
    except OSError:
        pass
    lm = _link_map(core)
    n = len(core.ok_pages())
    body = (f'<p class="muted">{n} pages · shared knowledge store · <a href="/help">machine API</a></p>'
            + _fix_links(idx, lm))
    return shell("home", body)


def _link_map(core):
    """short name -> /view?path= for every existing page (mirrors server resolution)."""
    lm = {}
    for p in core.ok_pages():
        rel = core.rel_of(p)                    # e.g. entities/strata.md
        href = f"/view?path={rel}"
        lm[Path(rel).stem] = href
        lm[rel] = href
        lm[rel[:-3]] = href
    return lm


def _wl_html(m, lm):
    target, _a, label = m.group(1).strip(), m.group(2), m.group(3)
    label = esc(label or target.rsplit("/", 1)[-1])
    href = lm.get(target)
    if href:
        return f'<a href="{href}">{label}</a>'
    return f'<a class="dead" href="/search?q={Path(target).name}">{label}</a>'


def _fix_links(md_text, lm):
    body = re.sub(r"(?s)\A---.*?---\s*", "", md_text)
    return md_to_html(body, lm)


def _frontmatter_chips(fm, core=None):
    if not fm:
        return ""
    bits = []
    for k in ("type", "updated", "confidence"):
        v = fm.get(k)
        if v:
            bits.append(f'<span class="chip">{esc(k)}: {esc(v)}</span>')
    raw_tags = fm.get("tags") or []
    if core is not None and hasattr(core, "parse_tags"):
        tags = core.parse_tags(raw_tags)
    elif isinstance(raw_tags, str):
        # Standalone renderer use still gets collection semantics, not characters.
        s = raw_tags.strip()
        if s.startswith("[") and s.endswith("]"):
            s = s[1:-1]
        tags = []
        for part in re.split(r"[,\[\]]|\s+-\s+", s):
            tag = part.strip().strip("\"'").strip()
            if tag and tag not in tags:
                tags.append(tag)
    elif isinstance(raw_tags, (list, tuple, set)):
        tags = raw_tags
    else:
        tags = []
    for t in tags:
        bits.append(f'<span class="chip">#{esc(t)}</span>')
    return '<div class="chips">' + "".join(bits) + "</div>"


def page_view(core, q, *, return_status=False):
    lm = _link_map(core)
    rel = q.get("path", [""])[0]
    target = rel or q.get("q", [""])[0]
    p = core.resolve(target)
    if p is None or not p.is_file():
        # short-name fallback: strata -> entities/strata.md (first hit)
        for cand in ("entities", "concepts", "comparisons", "queries"):
            f = core.WIKI / cand / (Path(str(target)).name + ".md")
            if f.is_file():
                p, rel = f, core.rel_of(f)
                break
    if p is None or not p.is_file():
        body = shell("not found", f'<h1>no page</h1><p class="muted">{esc(target)!r} not found. '
                     f'Try <a href="/search?q={urlquote(Path(str(target)).name)}">search</a>.</p>')
        return (404, body) if return_status else body
    rel = rel or core.rel_of(p)
    text = core.read_text(p)
    fm = core.frontmatter(text) if hasattr(core, "frontmatter") else {}
    nb = core.neighbors(rel)
    title = (fm or {}).get("title") or Path(rel).stem
    title_html = inline(str(title), lm)
    title_text = _title_text(title, lm)
    out_h = "".join(f'<a href="/view?path={H.escape(x)}">{esc(Path(x).name)}</a>' for x in nb["out"])
    in_h = "".join(f'<a href="/view?path={H.escape(x)}">{esc(Path(x).name)}</a>' for x in nb["in"])
    for x in nb["out"]:
        if x not in lm and "/" in x:
            in_h = in_h  # broken out edges already dead-classed in body
    # placement revision (Simo asked whether top-of-page was ideal — it is not): the
    # prose is the page's primary content, so the neighbourhood graph goes BELOW it,
    # merged into the connections section where the out-links/backlinks lists already
    # live. A ~500px canvas above the fold buried the actual content; serious
    # knowledge tools keep link context under the prose or in a side rail.
    ego = ego_block(core, rel)
    links = (f'<h3>out links</h3><div>{out_h or "<span class=muted>none</span>"}</div>'
             f'<h3>backlinks</h3><div>{in_h or "<span class=muted>none</span>"}</div>')
    if ego:
        # layout revision 2 (Simo: "who said it has to be a single column?"): pages
        # WITH a neighbourhood graph use a two-column grid — prose left, connections
        # (graph + link lists) sticky in a right rail; under 900px it stacks and the
        # connections fall below the prose, as before.
        side = f'<aside class="pagerail"><div class="side"><h3>connections</h3>{ego}{links}</div></aside>'
        body = (f"<h1>{title_html}</h1>"
                + f'<div class="pagewrap"><div class="prose">' + _frontmatter_chips(fm, core)
                + f'<p class="muted">{esc(rel)} · <a href="/page?path={urlquote(rel)}">raw</a></p>'
                + _fix_links(text, lm) + "</div>" + side + "</div>")
    else:
        body = (f"<h1>{title_html}</h1>" + _frontmatter_chips(fm, core)
                + f'<p class="muted">{esc(rel)} · <a href="/page?path={urlquote(rel)}">raw</a></p>'
                + _fix_links(text, lm)
                + f'<div class="side">{links}</div>')
    html = shell(title_text, body)
    return (200, html) if return_status else html


def page_search(core, q):
    terms = q.get("q", [""])[0]
    if not terms:
        return shell("search", '<h1>search</h1><p class="muted">type a query above.</p>', terms)
    res = core.search(terms, limit=50)
    lm = _link_map(core)
    items = []
    for h in res:
        snips = "".join(f'<p class="snip">{esc(s[:220])}</p>' for s in h.get("hits", [])[:3])
        href = lm.get(h["path"], f'/view?path={h["path"]}')
        items.append(f'<div class="res"><a href="{href}"><b>{esc(h.get("title") or h["path"])}</b></a> '
                     f'<span class="path">{esc(h["path"])}</span>{snips}</div>')
    body = (f"<h1>{len(res)} result{'s' if len(res) != 1 else ''} for {esc(terms)!r}</h1>"
            + ("".join(items) or '<p class="muted">nothing matched — the knowledge you want may not be filed yet.</p>'))
    return shell(f'search: {terms}', body, terms)


# ---------- graph -----------------------------------------------------------
# v0.5.0: the server ships containers, not coordinates. page_graph and ego_block
# below are the entire server-side graph code; layout + svg + legend + pan/zoom/
# pinch/fit + mobile re-frame all live in the one shared /static/graph.js (see the
# chrome note above). graph.js removes an ego container itself when the page is an
# orphan (a graph of one dot says nothing — the old server-side skip, kept where
# it can actually see the live graph).

def page_graph(core, g):
    return shell("graph", '<h1>graph</h1><div class="gwrap full" data-graph></div>')


def ego_block(core, rel: str) -> str:
    """v0.4.6 (Simo: "when I open up one of the wiki pages, I want to see linked
    neighbours, in the same graph style and tooling as the whole graph, but from
    the page's perspective"): 1-hop neighbourhood container; v0.5.0 renders it
    client-side from the shared payload."""
    node_path = rel.rsplit(".", 1)[0]
    return ('<div class="egowrap"><div class="gwrap" data-ego="' + esc(node_path) + '"></div>'
            + '<p class="muted ego-hint">neighbourhood view &middot; '
            + 'click a node to open its page &middot; <a href="/graph">whole graph</a></p></div>')


def page_md(core, text: str, title: str) -> str:
    lm = _link_map(core)
    title_html = inline(str(title), lm)
    return shell(_title_text(title, lm), f"<h1>{title_html}</h1>" + _fix_links(text, lm))


def page_lint(core, d: dict) -> str:
    def lst(items, note=""):
        return ("<ul>" + "".join(f"<li>{esc(i)}</li>" for i in items) + "</ul>") if items else f'<p class="muted">none{note}</p>'
    fm = d.get("frontmatter_warnings") or {}
    fml = "<ul>" + "".join(f"<li><code>{esc(k)}</code>: {esc('; '.join(v) if isinstance(v, list) else v)}</li>" for k, v in fm.items()) + "</ul>" if fm else '<p class="muted">none</p>'
    body = (f'<h1>lint</h1><p class="muted">{d["pages"]} pages</p>'
            + f"<h2>orphans</h2>{lst(d['orphans'])}<h2>thin outlinks</h2>{lst(d['thin_outlinks'])}"
            + f"<h2>broken edges</h2>{lst(d['broken_edges'])}<h2>missing from index</h2>{lst(d['missing_from_index'])}"
            + f"<h2>frontmatter warnings</h2>{fml}")
    return shell("lint", body)
