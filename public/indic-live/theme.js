// Applies the site's saved colour theme before first paint, and wires the
// header's theme button. Same "site-theme" key as the rest of abhishekrai.dev.
(function () {
  var root = document.documentElement;
  try {
    var saved = localStorage.getItem("site-theme");
    if (saved === "light" || saved === "dark") root.setAttribute("data-theme", saved);
  } catch (e) { /* storage blocked: follow the system setting */ }

  function isDark() {
    var t = root.getAttribute("data-theme");
    return t ? t === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  document.addEventListener("DOMContentLoaded", function () {
    var btn = document.getElementById("theme-btn");
    if (!btn) return;
    var paint = function () {
      btn.textContent = isDark() ? "Light" : "Dark";
      btn.setAttribute("aria-label", isDark() ? "Switch to light theme" : "Switch to dark theme");
    };
    paint();
    btn.addEventListener("click", function () {
      var next = isDark() ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem("site-theme", next); } catch (e) { /* ignore */ }
      paint();
    });
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);
  });
})();
