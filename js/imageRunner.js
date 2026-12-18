// PDF to JPG / PNG, as a panel of the Convert page: drop a PDF, click the pages you want, press Convert.
import { h, fmtBytes, saveBlob } from "./util.js";
import { alertBox, select } from "./ui.js";
import { validateFile, openPdf } from "./processing.js";
import { pdfToImages, makeZip } from "./pdfExtra.js";
import { pageGrid } from "./pageGrid.js";
import { cleanStem } from "./pdfLogic.js";
import { recordResult } from "./jobs.js";
import { historySummary } from "./historyRules.js";

export function createImageRunner({ user, limits, limitBytes }) {
  let fmt = "jpg", file = null, grid = null, busy = false, dpi = 150, quality = 0.9;
  const input = h("input", { id: "img-pdf", type: "file", accept: ".pdf", class: "visually-hidden" });
  const dropTitle = h("strong", null, "Drop your PDF here"), dropHint = h("span", { class: "muted small" }, "or click to browse");
  const drop = h("label", { class: "dropzone", for: "img-pdf" }, h("span", { class: "drop-icon", "aria-hidden": "true" }, "\u2191"), dropTitle, dropHint);
  const help = h("p", { class: "tool-help" });
  const gridHost = h("div"), options = h("div", { class: "tool-options card", hidden: true });
  const errorBox = h("div"), resultBox = h("div"), progress = h("p", { class: "muted small", hidden: true });
  const go = h("button", { type: "button", class: "run-btn", disabled: true }, "Convert");
  const dpiSel = select("img-dpi", { 72: "Small (72 dpi, for screens)", 110: "Medium (110 dpi)", 150: "Good (150 dpi)", 200: "High (200 dpi)", 300: "Print (300 dpi)" }, "150", () => { dpi = Number(dpiSel.value); });
  const qSel = select("img-q", { 0.6: "Smaller file (60%)", 0.8: "Balanced (80%)", 0.9: "High (90%)", 1: "Best (100%)" }, "0.9", () => { quality = Number(qSel.value); });
  const field = (label, control) => h("div", { class: "tool-field" }, h("label", null, label, control));
  const qField = field("JPG quality", qSel);
  options.append(help, gridHost, field("Picture size", dpiSel), qField);

  const say = (kind, text) => errorBox.replaceChildren(alertBox(kind, text));
  async function pick(f) {
    errorBox.replaceChildren(); resultBox.replaceChildren();
    try {
      if (!/\.pdf$/i.test(f.name)) throw new Error("Please choose a PDF file.");
      await validateFile(f, "pdf", limitBytes);
      const doc = await openPdf(f);
      file = f; dropTitle.textContent = f.name; dropHint.textContent = `${fmtBytes(f.size)} \u00b7 ${doc.numPages} page${doc.numPages === 1 ? "" : "s"}`; drop.classList.add("has-file");
      grid = pageGrid({ doc, mode: "select", initial: "all" });
      gridHost.replaceChildren(grid.el); options.hidden = false; go.disabled = false;
    } catch (e) { say("error", e.message + (/too large/.test(e.message) && user.role === "user" ? " VIP allows 25 MB." : "")); }
  }
  input.addEventListener("change", () => input.files[0] && pick(input.files[0]));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); if (e.dataTransfer.files[0]) pick(e.dataTransfer.files[0]); });

  go.addEventListener("click", async () => {
    if (busy || !file) return;
    const pages = grid.selected();
    if (!pages.length) return say("error", "Click at least one page first.");
    busy = true; go.disabled = true; errorBox.replaceChildren(); resultBox.replaceChildren(); progress.hidden = false;
    try {
      const stem = cleanStem(file.name);
      const files = await pdfToImages(file, pages, { fmt, dpi, quality }, stem, (s) => { progress.textContent = `${s.label}${s.fraction != null ? ` - ${Math.round(s.fraction * 100)}%` : ""}`; });
      const single = files.length === 1, blob = single ? files[0].blob : await makeZip(files), name = single ? files[0].name : `${stem}-pages.zip`;
      saveBlob(blob, name);
      resultBox.append(alertBox("success", `Created ${files.length} ${fmt.toUpperCase()} picture${single ? "" : "s"}.`), h("button", { type: "button", class: "sec", onclick: () => saveBlob(blob, name) }, `Download again (${fmtBytes(blob.size)})`));
      try { await recordResult(user, file, "pdf_to_image", blob, { download_name: name, output_format: single ? fmt : "zip", options: { format: fmt, dpi, pages: files.length } }); resultBox.append(h("p", { class: "muted small history-note" }, historySummary(limits))); }
      catch (e) { resultBox.append(alertBox("info", e.message)); }
    } catch (e) { say("error", e.message || "Something went wrong."); }
    finally { busy = false; go.disabled = false; progress.hidden = true; }
  });

  const el = h("div", { class: "image-runner", hidden: true }, drop, input, errorBox, options, h("p", null, go), progress, resultBox);
  return {
    el, pick,
    setFormat(f) {
      fmt = f; qField.hidden = f !== "jpg";
      help.textContent = `Click the pages you want as ${f.toUpperCase()} pictures (all are selected to start). One page downloads directly, several come as a ZIP.`;
      resultBox.replaceChildren();
    },
  };
}
