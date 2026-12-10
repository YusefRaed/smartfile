(function () {
  var t = null;
  try { t = localStorage.getItem("sf_theme"); } catch (e) {}
  document.documentElement.setAttribute("data-theme", t === "dark" ? "dark" : "light");
})();
