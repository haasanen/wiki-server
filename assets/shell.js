/* wiki-server chrome: the one shared page script (hotkeys). Loaded defer on every
   page via <script defer src="/static/shell.js?v=VERSION"> — immutable cache, one
   download shared across pages (Simo 2026-11-08: "JS should not be inlined...
   files shared across pages"). */
document.addEventListener("keydown", function (e) {
  if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
    e.preventDefault();
    var s = document.getElementById("sq");
    if (s) s.focus();
  }
});
