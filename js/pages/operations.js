import { h, $, fmtBytes, saveBlob } from "../util.js";
import { OCR_LANGS, OPS } from "../config.js";
import { initPage } from "../layout.js";
import { me } from "../auth.js";
import { createJob, downloadJob } from "../jobs.js";
import { alertBox, select } from "../ui.js";

const user = await initPage({ access: "user" });
const { limits } = await me(user);
const exts = (op) => OPS[op].inputs.map((x) => "." + x);
const visibleOps = Object.entries(OPS).filter(([, v]) => !v.hidden);
const DESCRIPTIONS = { compress: "Shrink PDF, Word or Excel files", word_to_pdf: "Turn .docx into a PDF", excel_to_pdf: "Turn .xlsx sheets into a PDF", jpg_to_pdf: "Turn a .jpg photo into a PDF", pdf_to_word: "Get editable Word text from a PDF", ocr: "Make scanned PDFs searchable" };

const opSelect = select("op", Object.fromEntries(visibleOps.map(([k, v]) => [k, v.label])), "compress", sync);
opSelect.hidden = true;
opSelect.setAttribute("aria-hidden", "true");
const tiles = h("div", { class: "op-tiles", role: "radiogroup", "aria-label": "Operation" }, visibleOps.map(([k, v]) =>
  h("button", { type: "button", class: "op-tile", "data-op": k, role: "radio", onclick: () => { opSelect.value = k; sync(); } }, h("strong", null, v.label.replace(/ \(.*\)/, "")), h("span", null, DESCRIPTIONS[k]))));
const levelSelect = h("select", { id: "level", value: "medium" },
  h("option", { value: "low" }, "Low (best quality)"), h("option", { value: "medium" }, "Medium"), h("option", { value: "high" }, "High (smallest file)"));
const langSelect = select("lang", OCR_LANGS, "eng");
const levelBox = h("div", null, h("label", { for: "level" }, "Compression level"), levelSelect);
const langBox = h("div", null, h("label", { for: "lang" }, "Document language"), langSelect,
  h("p", { class: "muted small" }, `Adds a searchable text layer to scanned PDFs. Max ${limits.ocr_pages} pages.`));
const fileLabel = h("label", { for: "file" });
const fileInput = h("input", { id: "file", type: "file", class: "visually-hidden" });
const dropTitle = h("strong", null, "Drop your file here");
const dropHint = h("span", { class: "muted small" }, "or click to browse");
const dropzone = h("label", { class: "dropzone", for: "file" }, h("span", { class: "drop-icon", "aria-hidden": "true" }, "\u2191"), dropTitle, dropHint);
const showPicked = () => {
  const f = fileInput.files[0];
  dropTitle.textContent = f ? f.name : "Drop your file here";
  dropHint.textContent = f ? `${fmtBytes(f.size)} - click to choose another` : "or click to browse";
  dropzone.classList.toggle("has-file", !!f);
};
fileInput.addEventListener("change", showPicked);
["dragenter", "dragover"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.remove("over"); }));
dropzone.addEventListener("drop", (e) => {
  if (e.dataTransfer?.files?.length) { fileInput.files = e.dataTransfer.files; showPicked(); }
});
const errorBox = h("div");
const resultBox = h("div");
const bar = h("progress", { max: 1, value: 0 });
const barLabel = h("p", { class: "muted small" });
const progressBox = h("div", { hidden: true }, bar, barLabel);
const button = h("button", { type: "submit" }, "Start");

function sync() {
  const op = opSelect.value;
  levelBox.hidden = op !== "compress";
  langBox.hidden = op !== "ocr" && op !== "pdf_to_word";
  fileLabel.textContent = `Accepted files: ${exts(op).join(", ")}`;
  tiles.querySelectorAll(".op-tile").forEach((t) => t.setAttribute("aria-checked", String(t.dataset.op === op)));
  fileInput.accept = exts(op).join(",");
}

function setBusy(busy) {
  button.disabled = busy;
  button.textContent = busy ? "Processing... please wait" : "Start";
  progressBox.hidden = !busy;
  bar.value = 0;
  barLabel.textContent = "";
}

function showResult({ job, message }) {
  resultBox.replaceChildren(h("div", { class: "card" },
    h("h3", null, "Result"),
    h("p", null, `${job.file_name}: ${fmtBytes(job.input_size)}`, job.output_size !== null ? ` \u2192 ${fmtBytes(job.output_size)}` : ""),
    job.status === "completed" ? [
      alertBox("success", message),
      h("button", { type: "button", onclick: () => downloadJob(user, job.id).then(({ blob, name }) => saveBlob(blob, name)).catch((e) => errorBox.replaceChildren(alertBox("error", e.message))) }, "Download"),
      " ", h("a", { href: "history.html" }, "View history"),
    ] : null));
}

async function submit(e) {
  e.preventDefault();
  const file = fileInput.files[0];
  errorBox.replaceChildren();
  resultBox.replaceChildren();
  if (!file) return errorBox.append(alertBox("error", "Choose a file first."));
  setBusy(true);
  let outcome = null, error = "";
  try {
    outcome = await createJob(user, file, opSelect.value, { level: levelSelect.value, lang: langSelect.value }, ({ label, fraction }) => {
      bar.value = fraction;
      barLabel.textContent = label;
    });
    error = outcome.error || "";
  } catch (err) {
    error = err.message;
  }
  setBusy(false);
  errorBox.replaceChildren(alertBox("error", error));
  if (outcome) showResult(outcome);
  if (outcome && !outcome.error) { fileInput.value = ""; showPicked(); }
}

$("#app").replaceChildren(h("div", { class: "card wide" },
  h("h2", null, "Operations"),
  h("p", { class: "muted" }, "Choose what you want to do, then drop your file. Processing happens in your browser."),
  h("form", { onsubmit: submit },
    tiles, opSelect,
    levelBox, langBox,
    fileLabel, dropzone, fileInput,
    h("p", { class: "muted small" }, `Max ${limits.max_mb} MB.`),
    errorBox, progressBox,
    h("p", null, button)),
  resultBox));
sync();
