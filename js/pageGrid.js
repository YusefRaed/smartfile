// Click-only page pickers (no typing, no syntax): "select" mode picks pages, "split" mode picks where to cut.
import { h } from "./util.js";
import { renderPage } from "./processing.js";
import { rangesFromCuts, planFromRanges } from "./pdfLogic.js";

const COLORS = ["#2f6fed", "#0d9488", "#7c3aed", "#d97706", "#db2777", "#059669", "#dc2626", "#0891b2"];

// A number with - and + buttons, so nobody has to type.
export function stepper({ value = 1, min = 1, max = 9999, label = "Number", onChange } = {}) {
  const input = h("input", { type: "number", value, min, max, "aria-label": label });
  const clamp = (v) => Math.max(min, Math.min(max, Math.round(Number(v)) || min));
  const set = (v) => { input.value = clamp(v); onChange?.(Number(input.value)); };
  input.addEventListener("change", () => set(input.value));
  const el = h("span", { class: "stepper" },
    h("button", { type: "button", "aria-label": `${label}: less`, onclick: () => set(Number(input.value) - 1) }, "\u2212"), input,
    h("button", { type: "button", "aria-label": `${label}: more`, onclick: () => set(Number(input.value) + 1) }, "+"));
  el.get = () => clamp(input.value);
  el.set = set;
  return el;
}

function lazyThumbs(doc, items) {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const box = e.target.querySelector(".pg-img");
      doc.getPage(Number(e.target.dataset.i) + 1).then((p) => renderPage(p, 40)).then(({ canvas }) => box.replaceChildren(canvas)).catch(() => {});
    }
  }, { rootMargin: "400px" });
  items.forEach((el) => io.observe(el));
}

const label = (a, b) => (a === b ? `page ${a}` : `pages ${a}\u2013${b}`);

// mode "select": initial "all" | "none". mode "split": starts with no cuts.
export function pageGrid({ doc, mode = "select", initial = "all" }) {
  const n = doc.numPages, grid = h("div", { class: `pg-grid ${mode}` }), summary = h("div", { class: mode === "split" ? "pg-parts" : "pg-count", "aria-live": "polite" });
  const selected = new Set(initial === "all" ? Array.from({ length: n }, (_, i) => i) : []), cuts = new Set();
  let last = null;
  const cells = [], cutBtns = [];

  const refresh = () => {
    if (mode === "select") {
      cells.forEach((c, i) => { const on = selected.has(i); c.classList.toggle("on", on); c.setAttribute("aria-pressed", String(on)); });
      summary.textContent = selected.size ? `${selected.size} of ${n} page${n === 1 ? "" : "s"} selected` : "No pages selected yet. Click the pages you want.";
      return;
    }
    const ranges = rangesFromCuts([...cuts], n);
    const part = (i) => ranges.findIndex((r) => i + 1 >= r.from && i + 1 <= r.to);
    cells.forEach((c, i) => c.style.setProperty("--part", COLORS[part(i) % COLORS.length]));
    cutBtns.forEach((b, i) => { const on = cuts.has(i); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); b.title = on ? "Click to join these pages again" : "Click to split here"; });
    const chips = ranges.map((r, k) => h("span", { class: "pg-part", style: `--part:${COLORS[k % COLORS.length]}` }, `File ${k + 1}: ${label(r.from, r.to)}`));
    if (ranges.length === 1) chips.push(h("span", { class: "muted small" }, "Click a scissors between two pages to cut there."));
    summary.replaceChildren(...chips);
  };

  for (let i = 0; i < n; i++) {
    const cell = h("button", { type: "button", class: "pg-cell", "data-i": i, "aria-label": `Page ${i + 1}` },
      h("span", { class: "pg-img" }), h("span", { class: "pg-num" }, i + 1), mode === "select" ? h("span", { class: "pg-check", "aria-hidden": "true" }, "\u2713") : null);
    cells.push(cell);
    if (mode === "select") {
      cell.addEventListener("click", (e) => {
        if (e.shiftKey && last !== null) { const [a, b] = [Math.min(last, i), Math.max(last, i)], on = !selected.has(i); for (let k = a; k <= b; k++) on ? selected.add(k) : selected.delete(k); }
        else selected.has(i) ? selected.delete(i) : selected.add(i);
        last = i; refresh();
      });
      grid.append(cell);
    } else {
      const item = h("div", { class: "pg-item" }, cell);
      if (i < n - 1) {
        const b = h("button", { type: "button", class: "pg-cut", "aria-label": `Split after page ${i + 1}`, onclick: () => { cuts.has(i) ? cuts.delete(i) : cuts.add(i); refresh(); } }, h("span", { "aria-hidden": "true" }, "\u2702"));
        cutBtns.push(b); item.append(b);
      }
      grid.append(item);
    }
  }
  lazyThumbs(doc, cells);

  const btn = (text, fn, cls = "sec") => h("button", { type: "button", class: `${cls} pg-tool`, onclick: () => { fn(); refresh(); } }, text);
  let bar;
  if (mode === "select") {
    const from = stepper({ value: 1, min: 1, max: n, label: "From page" }), to = stepper({ value: n, min: 1, max: n, label: "To page" });
    bar = h("div", { class: "pg-bar" },
      btn("All", () => { for (let i = 0; i < n; i++) selected.add(i); }), btn("None", () => selected.clear()),
      btn("Odd pages", () => { selected.clear(); for (let i = 0; i < n; i += 2) selected.add(i); }), btn("Even pages", () => { selected.clear(); for (let i = 1; i < n; i += 2) selected.add(i); }),
      btn("Invert", () => { for (let i = 0; i < n; i++) selected.has(i) ? selected.delete(i) : selected.add(i); }),
      h("span", { class: "pg-range" }, "Add pages from", from, "to", to, btn("Select", () => { const a = Math.min(from.get(), to.get()), b = Math.max(from.get(), to.get()); for (let i = a - 1; i < b; i++) selected.add(i); }, "")));
  } else {
    const every = stepper({ value: Math.min(5, n), min: 1, max: n, label: "Pages per file" });
    bar = h("div", { class: "pg-bar" },
      h("span", { class: "pg-range" }, "Cut every", every, "pages", btn("Apply", () => { cuts.clear(); for (let i = every.get() - 1; i < n - 1; i += every.get()) cuts.add(i); }, "")),
      btn("Each page on its own", () => { for (let i = 0; i < n - 1; i++) cuts.add(i); }), btn("Clear cuts", () => cuts.clear()));
  }
  refresh();
  const el = h("div", { class: "pg-wrap" }, bar, summary, grid);
  return {
    el,
    selected: () => [...selected].sort((a, b) => a - b),
    plan: () => planFromRanges(rangesFromCuts([...cuts], n)),
  };
}
