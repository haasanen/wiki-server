"""Syntax-coverage test for views.py: render a page containing the full markdown
surface and assert each construct becomes correct HTML."""
import re, sys
sys.path.insert(0, "/opt/data/wiki-server")
import views

MD = """---
title: Syntax Kitchen Sink
type: query
---
# H1
## H2 **bold** ##
Setext H1
=
Setext H2
-

para one line1
line2 same para

hard break here  
next line after break

***bold italic***, **bold**, __also bold__, *em*, _also em_, ~~gone~~.

link: [docs](https://example.com/a_b) with title [t](https://e.com "Tip") and autolink <https://auto.example> and bare https://bare.example/x, end.

image: ![alt text](https://e.com/i.png "cap")

`code` and ``a ` b`` span. escape: \\*not em\\*.

- tight ul item1
- item2 **b** with `code`
  - nested child
    - grandchild
- [ ] open task
- [x] done task

1. first
2. second
   1. ordered nested

second ol:

4. start-at-four ol
5. five

> quote line1
> quote line2
>
> > nested quote

loose list:

- first loose item

- second loose item

| Left | Center | Right |
|:-----|:------:|------:|
| a | b | c |
| **d** | `e` | [f](https://x.y) |

```python
def hi():
    return "<code> & raw"
```

***

--- text after thematic breaks

<details><summary>folded</summary>
hidden content
</details>

wikilinks: [[strata]] and [[missing-page|custom label]].
"""

LM = {"strata": "/view?path=entities/strata.md", "entities/strata.md": "/view?path=entities/strata.md"}
html = views.md_to_html(MD, LM)
compact = re.sub(r"\s+", " ", html) if False else " ".join(html.split())

EXPECTED = [
    ("ATX h1 -> h2 (one h1 per page: chrome owns it)", "<h2>H1</h2>"),
    ("ATX h2 + bold + trailing hashes", "<h2>H2 <strong>bold</strong></h2>"),
    ("setext h1 -> h2 (same rule)", "<h2>Setext H1</h2>"),
    ("setext h2", "<h2>Setext H2</h2>"),
    ("soft break joins para", "<p>para one line1 line2 same para</p>"),
    ("hard break", "here<br>next line after break"),
    ("bold italic", "<strong><em>bold italic</em></strong>"),
    ("bold", "<strong>bold</strong>"),
    ("__bold__", "<strong>also bold</strong>"),
    ("*em*", "<em>em</em>"),
    ("_em_", "<em>also em</em>"),
    ("strikethrough", "<del>gone</del>"),
    ("md link", '<a href="https://example.com/a_b">docs</a>'),
    ("md link title", 'title="Tip"'),
    ("autolink", '<a href="https://auto.example">https://auto.example</a>'),
    ("bare url, comma stays outside", '<a href="https://bare.example/x">https://bare.example/x</a>,'),
    ("image", '<img src="https://e.com/i.png" alt="alt text" title="cap" loading="lazy">'),
    ("code span", "<code>code</code>"),
    ("double-backtick span", "<code>a ` b</code>"),
    ("escape", "*not em*"),
    ("tight ul", '<ul class="task-list"><li>tight ul item1</li>'),
    ("nested list", "<ul><li>nested child<ul><li>grandchild</li></ul></li></ul>"),
    ("task open", '<li class="task"><span class="box"></span> open task</li>'),
    ("task done", '<li class="task"><span class="box done"></span> done task</li>'),
    ("ordered list", "<ol><li>first</li>"),
    ("ordered nested", "<ol>"),
    ("start attr", '<ol start="4">'),
    ("blockquote", "<blockquote><p>quote line1 quote line2</p>"),
    ("nested quote", "<blockquote><p>nested quote</p></blockquote></blockquote>"),
    ("loose list paras", "<li><p>first loose item</p></li>"),
    ("table align", 'class="align-center"'),
    ("table right", 'class="align-right"'),
    ("table content", "<strong>d</strong>"),
    ("fenced lang", '<pre><code class="lang-python">'),
    ("fenced raw", "&lt;code&gt; &amp; raw"),
    ("thematic breaks", "<hr>"),
    ("details passthrough", "<details><summary>folded</summary>"),
    ("wikilink resolved", '<a href="/view?path=entities/strata.md">strata</a>'),
    ("wikilink alias+dead", '<a href="/view?q=missing-page" class="dead">custom label</a>'),
]

fails = 0
for name, needle in EXPECTED:
    ok = needle in html or needle in compact
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "  :: " + repr(needle)))
    if not ok:
        fails += 1
        frag = needle.split("<")[0].strip() or needle[:12]
        j = html.find(frag)
        print("      near: " + repr(html[max(0, j - 60):j + 160] if j >= 0 else "<fragment absent>"))

# Inline constructs may cross a soft line break inside one paragraph.
multiline = views.md_to_html(
    "**bold\ncontinued** and ~~strike\nthrough~~ and [[strata|multi\nline]] "
    "and [docs\ncontinued](https://example.com).", LM)
for name, needle in [
        ("multiline bold", "<strong>bold continued</strong>"),
        ("multiline strike", "<del>strike through</del>"),
        ("multiline wikilink label", '<a href="/view?path=entities/strata.md">multi line</a>'),
        ("multiline markdown link label", '<a href="https://example.com">docs continued</a>')]:
    ok = needle in multiline
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        fails += 1
for lit in ("**", "~~", "[[", "]]"):
    hit = lit in multiline
    print(("ok   no multiline leftover " if not hit else "FAIL multiline leftover ") + lit)
    if hit:
        fails += 1

# Generated links must remain linkable inside other inline spans.  The stash
# has to restore nested tokens, and bare-URL punctuation must stay outside the
# link so the surrounding emphasis delimiters remain visible to their rule.
nested = views.inline(
    "**bold https://example.com** and ~~strike https://example.org~~ and "
    "*italic https://example.net* and **bold [label](https://example.com)** "
    "and **bold [[strata]]**", LM)
for name, needle in [
        ("bold bare URL", '<strong>bold <a href="https://example.com">https://example.com</a></strong>'),
        ("strike bare URL", '<del>strike <a href="https://example.org">https://example.org</a></del>'),
        ("emphasis bare URL", '<em>italic <a href="https://example.net">https://example.net</a></em>'),
        ("bold markdown link", '<strong>bold <a href="https://example.com">label</a></strong>'),
        ("bold wikilink", '<strong>bold <a href="/view?path=entities/strata.md">strata</a></strong>')]:
    ok = needle in nested
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        fails += 1
for lit in ("**", "~~", "[[", "]]", "\x00"):
    hit = lit in nested
    print(("ok   no nested leftover " if not hit else "FAIL nested leftover ") + repr(lit))
    if hit:
        fails += 1

# Delimiter trimming is contextual: a real URL may legitimately end in these
# characters when no emphasis opener precedes it.
literal_urls = views.inline("https://example.com/* and https://example.org/~~", {})
for name, needle in [
        ("asterisk URL", '<a href="https://example.com/*">https://example.com/*</a>'),
        ("tilde URL", '<a href="https://example.org/~~">https://example.org/~~</a>')]:
    ok = needle in literal_urls
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        fails += 1

# A delimiter can also be the whole inline span around a bare URL.  The
# opener's following character is in the URL, not in the preceding prefix.
for sample, name, needle in [
        ("**https://example.com**", "strong bare URL",
         '<strong><a href="https://example.com">https://example.com</a></strong>'),
        ("~~https://example.org~~", "strike bare URL",
         '<del><a href="https://example.org">https://example.org</a></del>'),
        ("*https://example.net*", "emphasis bare URL",
         '<em><a href="https://example.net">https://example.net</a></em>'),
        ("***https://example.edu***", "bold italic bare URL",
         '<strong><em><a href="https://example.edu">https://example.edu</a></em></strong>')]:
    rendered_url = views.inline(sample, {})
    ok = needle in rendered_url
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        fails += 1
        print("     ", rendered_url)

# Security and collection regressions that are easy to miss in the sink page.
xss = views.md_to_html("<details><script>alert(1)</script></details>\n\n<img src=x onerror=alert(2)>")
for name, needle in [("raw script removed", "<script"), ("event handler removed", "onerror"),
                     ("script payload removed", "alert(1)")]:
    ok = needle not in xss
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        fails += 1
chips = views._frontmatter_chips({"tags": "[one, two]"})
for name, needle in [("whole first tag chip", '<span class="chip">#one</span>'),
                     ("whole second tag chip", '<span class="chip">#two</span>')]:
    ok = needle in chips
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        fails += 1
ok = "style=" not in html
print(("ok   " if ok else "FAIL ") + "no inline style attributes in renderer output")
if not ok:
    fails += 1

import re
body_wo_code = re.sub(r"(?s)<pre>.*?</pre>", "", html)
body_wo_code = re.sub(r"(?s)<code>.*?</code>", "", body_wo_code)
for name, lit in [("leftover **", "**"), ("leftover ~~", "~~"), ("leftover [[", "[["),
                  ("leftover ```", "```"), ("leftover |header|", "|Left |")]:
    hit = lit in body_wo_code
    print(("ok   no " if not hit else "FAIL ") + name)
    if hit:
        fails += 1

open("/opt/data/cache/scratch/sink.html", "w").write(html)
print("\n%d failures" % fails)
sys.exit(1 if fails else 0)
