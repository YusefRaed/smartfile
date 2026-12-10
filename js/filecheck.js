if (location.protocol === "file:") {
  document.addEventListener("DOMContentLoaded", () => {
    document.body.innerHTML =
      '<div style="font-family:system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:1.2rem;background:#fee2e2;color:#991b1b;border-radius:10px">' +
      "<h2>Open SmartFile with a local server</h2>" +
      "<p>Browsers block modules, workers and OCR when a page is opened by double-clicking the file.</p>" +
      "<p><b>In VS Code:</b> install the <b>Live Server</b> extension, right-click <b>index.html</b> and choose <b>Open with Live Server</b>.</p></div>";
  });
}
