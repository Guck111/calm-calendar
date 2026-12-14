(function (root) {
  var theme, palette;
  try { theme = localStorage.getItem("theme"); palette = localStorage.getItem("palette"); } catch (e) {}
  root.className = "js " + (theme === "light" ? "t-light" : "t-dark") + " p-" + (palette === "scarlet" || palette === "violet" ? palette : "yellow");
})(document.documentElement);
